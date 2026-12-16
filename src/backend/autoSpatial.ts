/**
 * Automatic 2D Planar Spatial Mapping Engine (Pillar 2).
 *
 * Replaces manual 4-corner floor calibration with an automated, geometrically honest
 * pipeline that converts a scene photograph + segmented evidence into a clean 2D top-down
 * architectural floorplan:
 *
 *   1. Floor & Architectural Surface Isolation:
 *      - Consumes SAM 3 surface masks (floor/carpet/rug minus wall/furniture vertical silhouettes)
 *      - Falls back deterministically to Sobel gradient + lower-hemisphere chromatic/edge
 *        floor region estimation when SAM 3 surface masks are absent or sparse.
 *   2. Perspective Geometry & Coplanar Quad Estimation:
 *      - Pure-TS Sobel edge detection + Hough line extraction to estimate dominant perspective
 *        converging lines & horizon line (v_horizon).
 *      - Extracts a strictly coplanar, convex 4-corner floor trapezoid strictly below the
 *        horizon and strictly inside validated floor support — preventing floor+wall spanning.
 *      - Validates via double-precision `estimateHomography()` (condition number, horizon check,
 *        denominator ratio).
 *   3. Physical Geometry Representation & Ground-Contact Projection:
 *      - Classifies each exhibit into `point`, `line`, `polygon`, or `footprint` based on its
 *        forensic class, aspect ratio, and mask area.
 *      - Tall/vertical objects & furniture project ONLY their bottom ground-contact band
 *        (never distorting tall vertical silhouettes onto the floor!).
 *      - Exhibits outside the validated floor plane (e.g., on walls/upper surfaces) are
 *        honestly flagged as `off_plane` with explicit limitations rather than projected falsely.
 *   4. Honest Scale Separation:
 *      - Defaults to `rectified_unscaled` (relative floor coordinates — zero invented meters).
 *      - Seamlessly upgrades to `metric_calibrated` if the investigator optionally supplies
 *        physical room/reference width & length.
 *   5. Collision-Free Architectural Label Layout (`computeNonOverlappingLabels`):
 *      - Shared between the interactive 2D SVG map and the PDF Dossier Generator.
 */

import {
  estimateHomography,
  imageToPlane,
  isPointInPolygon,
  type Correspondence,
  type HomographySolution,
  type ImagePoint,
  type Matrix3x3,
} from "./math.ts";
import type { SurfaceMaskSegment } from "./roboflow.ts";

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export type SpatialGeometryType = "point" | "line" | "polygon" | "footprint";

export type AutoSpatialConfidence =
  | "metric_calibrated"
  | "auto_perspective_verified"
  | "auto_approximate_unscaled";

export interface AutoSpatialExhibitInput {
  evidence_id: string;
  evidence_ref: string;
  label: string;
  category: string;
  bbox_xyxy: [number, number, number, number];
  anchor_uv?: [number, number] | null;
  mask?: Uint8Array | null;
}

export interface AutoMappedExhibit {
  evidence_id: string;
  evidence_ref: string;
  label: string;
  geometry_type: SpatialGeometryType;
  image_anchor_uv: [number, number];
  plane_xy: [number, number] | null;
  /** Top-down polygon/line/footprint coordinates in plane space (relative or meters). */
  plane_geometry: Array<[number, number]>;
  in_supported_region: boolean;
  placement_status: "mapped" | "off_plane" | "outside_floor_region";
  limitation_note: string | null;
}

export interface AutoArchitecturalFeature {
  feature_id: string;
  label: string;
  role: "furniture" | "opening" | "rug";
  plane_polygon: Array<[number, number]>;
  center_xy: [number, number];
}

export interface AutoSpatialMapProposal {
  calibration_state: "rectified_unscaled" | "metric_calibrated";
  confidence_level: AutoSpatialConfidence;
  unit: "relative" | "meters";
  plane_width: number;
  plane_length: number;
  corners_uv: Array<[number, number]>;
  correspondences: Correspondence[];
  homography: HomographySolution;
  horizon_v: number;
  floor_coverage_ratio: number;
  surface_source: "sam3_surfaces" | "edge_chromatic_fallback";
  observed_floor_polygon_plane: Array<[number, number]>;
  architectural_features: AutoArchitecturalFeature[];
  mapped_exhibits: AutoMappedExhibit[];
  warnings: string[];
  limitations: string[];
}

export interface LabelInput {
  id: string;
  text: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export interface PositionedLabel {
  id: string;
  text: string;
  anchorX: number;
  anchorY: number;
  labelX: number;
  labelY: number;
  width: number;
  height: number;
  needsLeader: boolean;
}

// ---------------------------------------------------------------------------
// Step 1: Lightweight Downsampled Grayscale + Sobel + Hough Line Detector
// ---------------------------------------------------------------------------

interface DetectedLine {
  rho: number;
  theta: number;
  votes: number;
  angleDeg: number; // 0..180
}

function downsampleGray(
  rgb: Uint8Array,
  width: number,
  height: number,
  maxDim = 180
): { gray: Float32Array; w: number; h: number; scale: number } {
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const w = Math.max(24, Math.round(width * scale));
  const h = Math.max(24, Math.round(height * scale));
  const gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const off = (sy * width + sx) * 3;
      gray[y * w + x] = 0.299 * rgb[off] + 0.587 * rgb[off + 1] + 0.114 * rgb[off + 2];
    }
  }
  return { gray, w, h, scale };
}

/**
 * Estimates perspective horizon line (v_horizon in full-image pixel coordinates) and dominant
 * converging edge lines via Sobel gradients + Hough transform in pure TypeScript.
 */
export function estimatePerspectiveHorizon(
  rgb: Uint8Array,
  width: number,
  height: number,
  floorMask?: Uint8Array | null
): { horizon_v: number; oblique_lines: DetectedLine[]; dominant_slope_left: number | null; dominant_slope_right: number | null } {
  const { gray, w, h, scale } = downsampleGray(rgb, width, height, 160);
  const edges: Array<{ x: number; y: number; mag: number }> = [];

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -gray[(y - 1) * w + (x - 1)] +
        gray[(y - 1) * w + (x + 1)] -
        2 * gray[y * w + (x - 1)] +
        2 * gray[y * w + (x + 1)] -
        gray[(y + 1) * w + (x - 1)] +
        gray[(y + 1) * w + (x + 1)];
      const gy =
        -gray[(y - 1) * w + (x - 1)] -
        2 * gray[(y - 1) * w + x] -
        gray[(y - 1) * w + (x + 1)] +
        gray[(y + 1) * w + (x - 1)] +
        2 * gray[(y + 1) * w + x] +
        gray[(y + 1) * w + (x + 1)];
      const mag = Math.hypot(gx, gy);
      if (mag > 65) {
        edges.push({ x, y, mag });
      }
    }
  }

  // Standard Hough transform (2-degree theta bins, 2-px rho bins)
  const numTheta = 90;
  const maxRho = Math.ceil(Math.hypot(w, h));
  const numRho = Math.ceil((2 * maxRho) / 2) + 1;
  const acc = new Uint32Array(numTheta * numRho);
  const cosTable = new Float64Array(numTheta);
  const sinTable = new Float64Array(numTheta);
  for (let t = 0; t < numTheta; t++) {
    const rad = (t * 2 * Math.PI) / 180;
    cosTable[t] = Math.cos(rad);
    sinTable[t] = Math.sin(rad);
  }

  for (const e of edges) {
    // Focus slightly more on middle-to-lower region where floor edges & walls meet
    const weight = e.y > h * 0.15 ? 1 : 0;
    if (!weight) continue;
    for (let t = 0; t < numTheta; t++) {
      const rho = e.x * cosTable[t] + e.y * sinTable[t];
      const rIdx = Math.round((rho + maxRho) / 2);
      if (rIdx >= 0 && rIdx < numRho) {
        acc[t * numRho + rIdx] += 1;
      }
    }
  }

  // Extract top oblique perspective lines (avoiding purely vertical 0°/180° and horizontal 90°)
  const peaks: DetectedLine[] = [];
  for (let t = 0; t < numTheta; t++) {
    const deg = t * 2;
    // Normal angle `deg`: line angle is `deg + 90`. Pure vertical line has normal near 0 or 180;
    // pure horizontal line has normal near 90. Oblique converging lines have normal in [16..74] or [106..164].
    const isOblique = (deg >= 14 && deg <= 76) || (deg >= 104 && deg <= 166);
    if (!isOblique) continue;
    for (let r = 1; r < numRho - 1; r++) {
      const v = acc[t * numRho + r];
      if (v < Math.max(12, Math.round(Math.min(w, h) * 0.12))) continue;
      if (v >= acc[t * numRho + r - 1] && v >= acc[t * numRho + r + 1]) {
        peaks.push({
          rho: r * 2 - maxRho,
          theta: (deg * Math.PI) / 180,
          votes: v,
          angleDeg: deg,
        });
      }
    }
  }
  peaks.sort((a, b) => b.votes - a.votes);
  const topLines = peaks.slice(0, 14);

  // Pairwise intersections of opposing oblique lines give candidate vanishing-point Y values
  const leftLines = topLines.filter((l) => l.angleDeg >= 14 && l.angleDeg <= 76);
  const rightLines = topLines.filter((l) => l.angleDeg >= 104 && l.angleDeg <= 166);
  const vpYs: number[] = [];

  for (const l1 of leftLines.slice(0, 6)) {
    for (const l2 of rightLines.slice(0, 6)) {
      const c1 = Math.cos(l1.theta);
      const s1 = Math.sin(l1.theta);
      const c2 = Math.cos(l2.theta);
      const s2 = Math.sin(l2.theta);
      const det = c1 * s2 - s1 * c2;
      if (Math.abs(det) < 0.15) continue;
      const yInt = (c1 * l2.rho - c2 * l1.rho) / det;
      const yFull = yInt / scale;
      // Reasonable indoor camera horizon lies between -0.25*H and 0.52*H
      if (yFull >= -height * 0.25 && yFull <= height * 0.52) {
        vpYs.push(yFull);
      }
    }
  }

  let horizonV = height * 0.22;
  if (vpYs.length >= 2) {
    vpYs.sort((a, b) => a - b);
    horizonV = vpYs[Math.floor(vpYs.length / 2)];
  } else if (floorMask) {
    // Derive upper boundary of floor mask as conservative horizon ceiling
    let minFloorY = height;
    for (let y = 0; y < height; y++) {
      const off = y * width;
      for (let x = 0; x < width; x++) {
        if (floorMask[off + x]) {
          minFloorY = y;
          break;
        }
      }
      if (minFloorY < height) break;
    }
    if (minFloorY < height) {
      horizonV = Math.max(0, minFloorY - height * 0.08);
    }
  }

  const dominantSlopeLeft =
    leftLines.length > 0 ? -Math.cos(leftLines[0].theta) / Math.max(0.05, Math.sin(leftLines[0].theta)) : null;
  const dominantSlopeRight =
    rightLines.length > 0 ? -Math.cos(rightLines[0].theta) / Math.max(0.05, Math.sin(rightLines[0].theta)) : null;

  return {
    horizon_v: horizonV,
    oblique_lines: topLines,
    dominant_slope_left: dominantSlopeLeft,
    dominant_slope_right: dominantSlopeRight,
  };
}

// ---------------------------------------------------------------------------
// Step 2: Floor Surface Isolation (SAM 3 Masks + Chromatic/Edge Fallback)
// ---------------------------------------------------------------------------

function buildDeterministicFloorMask(
  rgb: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  // Sample seed color statistics from the bottom-center foreground (most reliable floor zone)
  const seedX0 = Math.floor(width * 0.28);
  const seedX1 = Math.floor(width * 0.72);
  const seedY0 = Math.floor(height * 0.68);
  const seedY1 = Math.floor(height * 0.90);

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let n = 0;
  for (let y = seedY0; y < seedY1; y += 2) {
    for (let x = seedX0; x < seedX1; x += 2) {
      const off = (y * width + x) * 3;
      rSum += rgb[off];
      gSum += rgb[off + 1];
      bSum += rgb[off + 2];
      n++;
    }
  }
  const mr = n > 0 ? rSum / n : 160;
  const mg = n > 0 ? gSum / n : 150;
  const mb = n > 0 ? bSum / n : 140;

  let varSum = 0;
  for (let y = seedY0; y < seedY1; y += 2) {
    for (let x = seedX0; x < seedX1; x += 2) {
      const off = (y * width + x) * 3;
      const d = Math.hypot(rgb[off] - mr, rgb[off + 1] - mg, rgb[off + 2] - mb);
      varSum += d;
    }
  }
  const meanDist = n > 0 ? varSum / n : 25;
  const thresh = Math.max(46, Math.min(105, meanDist * 2.5 + 24));

  const mask = new Uint8Array(width * height);
  // Only consider pixels below top 16% (indoor scenes rarely have floor in top strip)
  const yStart = Math.floor(height * 0.16);
  for (let y = yStart; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const off = (row + x) * 3;
      const d = Math.hypot(rgb[off] - mr, rgb[off + 1] - mg, rgb[off + 2] - mb);
      if (d <= thresh) {
        mask[row + x] = 1;
      }
    }
  }

  // Row-wise horizontal hole filling so rugs/objects on the floor don't fracture the floor region
  for (let y = yStart; y < height; y++) {
    const row = y * width;
    let left = -1;
    let right = -1;
    for (let x = 0; x < width; x++) {
      if (mask[row + x]) {
        if (left < 0) left = x;
        right = x;
      }
    }
    if (left >= 0 && right - left >= width * 0.18) {
      for (let x = left; x <= right; x++) {
        mask[row + x] = 1;
      }
    }
  }

  return mask;
}

function combineSurfaceMasks(
  segments: SurfaceMaskSegment[],
  width: number,
  height: number
): { floorMask: Uint8Array | null; wallMask: Uint8Array; floorCoverage: number } {
  const total = width * height;
  const floorMask = new Uint8Array(total);
  const wallMask = new Uint8Array(total);
  let hasFloor = false;

  for (const seg of segments) {
    if (seg.mask.length !== total) continue;
    if (seg.role === "floor") {
      hasFloor = true;
      for (let i = 0; i < total; i++) {
        if (seg.mask[i]) floorMask[i] = 1;
      }
    } else if (seg.role === "wall") {
      for (let i = 0; i < total; i++) {
        if (seg.mask[i]) wallMask[i] = 1;
      }
    }
  }

  if (!hasFloor) {
    return { floorMask: null, wallMask, floorCoverage: 0 };
  }

  // Strictly subtract wall pixels from floor mask so coplanar corners NEVER creep onto walls!
  let count = 0;
  for (let i = 0; i < total; i++) {
    if (wallMask[i]) floorMask[i] = 0;
    if (floorMask[i]) count++;
  }
  const coverage = count / total;
  if (coverage < 0.05) {
    return { floorMask: null, wallMask, floorCoverage: 0 };
  }
  return { floorMask, wallMask, floorCoverage: coverage };
}

// ---------------------------------------------------------------------------
// Step 3: Coplanar 4-Corner Floor Quadrilateral Extraction
// ---------------------------------------------------------------------------

/**
 * Extracts a strictly convex, coplanar perspective trapezoid [TL, TR, BR, BL]
 * strictly inside the validated floor mask and safely below the estimated horizon.
 */
export function extractCoplanarFloorQuad(
  floorMask: Uint8Array,
  width: number,
  height: number,
  horizonV: number
): { corners_uv: Array<[number, number]>; floor_coverage_ratio: number; row_bounds: Array<{ y: number; left: number; right: number }> } {
  // Scan rows from safe margin below horizon to bottom of image
  const minValidY = Math.max(Math.floor(height * 0.14), Math.floor(horizonV + height * 0.04));
  const rowBounds: Array<{ y: number; left: number; right: number; span: number }> = [];
  let floorPx = 0;

  for (let y = minValidY; y < height; y++) {
    const row = y * width;
    let first = -1;
    let last = -1;
    let rowCount = 0;
    for (let x = 0; x < width; x++) {
      if (floorMask[row + x]) {
        if (first < 0) first = x;
        last = x;
        rowCount++;
      }
    }
    floorPx += rowCount;
    if (first >= 0 && last - first >= width * 0.16 && rowCount >= (last - first) * 0.35) {
      rowBounds.push({ y, left: first, right: last, span: last - first });
    }
  }

  const coverage = floorPx / Math.max(1, width * height);

  if (rowBounds.length < Math.max(14, Math.floor(height * 0.08))) {
    // Safe fallback trapezoid strictly inside lower half of frame
    const yTop = Math.round(Math.max(height * 0.44, Math.min(height * 0.62, horizonV + height * 0.16)));
    const yBot = Math.round(height * 0.90);
    return {
      corners_uv: [
        [Math.round(width * 0.22), yTop],
        [Math.round(width * 0.78), yTop],
        [Math.round(width * 0.90), yBot],
        [Math.round(width * 0.10), yBot],
      ],
      floor_coverage_ratio: coverage,
      row_bounds: rowBounds,
    };
  }

  // Robustly pick top band (10th percentile row) and bottom band (97th percentile row)
  // so foreground floor items remain cleanly inside the coplanar floor quad
  const topIdx = Math.min(rowBounds.length - 1, Math.floor(rowBounds.length * 0.10));
  const botIdx = Math.min(rowBounds.length - 1, Math.max(topIdx + 5, Math.floor(rowBounds.length * 0.97)));
  const yTop = rowBounds[topIdx].y;
  const yBot = rowBounds[botIdx].y;

  // Compute median left/right edges over small bands near yTop and yBot
  const bandWindow = Math.max(3, Math.floor(rowBounds.length * 0.05));
  const medianVal = (arr: number[]) => {
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };

  const topSlice = rowBounds.slice(Math.max(0, topIdx - bandWindow), Math.min(rowBounds.length, topIdx + bandWindow + 1));
  const lowerThird = rowBounds.slice(Math.floor(rowBounds.length * 0.65));
  const percentileVal = (arr: number[], q: number) => {
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.floor(s.length * q)))];
  };

  let tlX = medianVal(topSlice.map((r) => r.left));
  let trX = medianVal(topSlice.map((r) => r.right));
  // Use outer 15th/85th percentile across the lower third so a single dark foreground object never pinches a floor corner inward
  let blX = percentileVal(lowerThird.map((r) => r.left), 0.15);
  let brX = percentileVal(lowerThird.map((r) => r.right), 0.85);

  // Enforce true perspective geometry: foreground bottom edge cannot narrow inward relative to background top edge
  if (blX > tlX) blX = Math.max(4, tlX - width * 0.04);
  if (brX < trX) brX = Math.min(width - 4, trX + width * 0.04);

  // Inset corners slightly (2.5%) so the quad stays reliably inside the flat floor surface
  const topSpan = trX - tlX;
  const botSpan = brX - blX;
  tlX = Math.max(4, Math.min(width - 20, tlX + topSpan * 0.025));
  trX = Math.max(tlX + width * 0.15, Math.min(width - 4, trX - topSpan * 0.025));
  blX = Math.max(4, Math.min(width - 20, blX + botSpan * 0.025));
  brX = Math.max(blX + width * 0.20, Math.min(width - 4, brX - botSpan * 0.025));

  // Enforce perspective consistency: floor narrows slightly or stays parallel toward the background (top)
  if (trX - tlX > (brX - blX) * 1.05) {
    const centerTop = (tlX + trX) / 2;
    const clampedHalf = ((brX - blX) * 0.92) / 2;
    tlX = Math.max(4, centerTop - clampedHalf);
    trX = Math.min(width - 4, centerTop + clampedHalf);
  }

  return {
    corners_uv: [
      [Math.round(tlX * 10) / 10, yTop],
      [Math.round(trX * 10) / 10, yTop],
      [Math.round(brX * 10) / 10, yBot],
      [Math.round(blX * 10) / 10, yBot],
    ],
    floor_coverage_ratio: coverage,
    row_bounds: rowBounds,
  };
}

// ---------------------------------------------------------------------------
// Step 4: Physical Geometry Classification & Ground-Contact Projection
// ---------------------------------------------------------------------------

const FURNITURE_RE = /\b(chair|table|desk|bed|sofa|couch|cabinet|shelf|bookshelf|stool|bench|dresser|nightstand|wardrobe|counter|furniture)\b/i;
const LINEAR_TRACE_RE = /\b(drag|trail|track|cable|cord|rope|wire|crack|fracture|skid|ruler|scale|tape|bat|pipe|bar|cane|broom|prybar)\b/i;
const REGION_STAIN_RE = /\b(blood|stain|pool|spatter|puddle|rug|mat|carpet|shattered|glass|debris|spill|cluster|footprint|shoeprint)\b/i;
const WALL_ELEVATED_RE = /\b(clock|painting|frame|mirror|window|curtain|lamp|sconce|light\s*switch|poster|wall|ceiling|thermostat)\b/i;

export function classifyExhibitGeometryType(
  label: string,
  category: string,
  bbox: [number, number, number, number],
  imageWidth: number,
  imageHeight: number
): SpatialGeometryType {
  const combined = `${label} ${category}`;
  const bw = Math.max(1, bbox[2] - bbox[0]);
  const bh = Math.max(1, bbox[3] - bbox[1]);
  const areaRatio = (bw * bh) / Math.max(1, imageWidth * imageHeight);
  const aspect = Math.max(bw / bh, bh / bw);

  if (FURNITURE_RE.test(combined)) return "footprint";
  if (LINEAR_TRACE_RE.test(combined)) return "line";
  if (REGION_STAIN_RE.test(combined)) return "polygon";
  if (aspect >= 3.2 && Math.max(bw, bh) >= Math.min(imageWidth, imageHeight) * 0.08) {
    return "line";
  }
  if (areaRatio >= 0.035) {
    // Large object: treat tall objects as footprints (bottom contact band only!), wide flat regions as polygons
    return bh / bw >= 1.15 ? "footprint" : "polygon";
  }
  return "point";
}

function convexHull2D(points: Array<[number, number]>): Array<[number, number]> {
  if (points.length <= 3) return points;
  const pts = [...points].sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: Array<[number, number]> = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Array<[number, number]> = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function extractMaskBoundarySamples(
  mask: Uint8Array,
  width: number,
  height: number,
  bbox: [number, number, number, number],
  bottomBandFraction?: number
): Array<[number, number]> {
  const x0 = Math.max(0, Math.floor(bbox[0]));
  const x1 = Math.min(width - 1, Math.ceil(bbox[2]));
  const yFull0 = Math.max(0, Math.floor(bbox[1]));
  const y1 = Math.min(height - 1, Math.ceil(bbox[3]));
  const y0 =
    bottomBandFraction !== undefined
      ? Math.max(yFull0, Math.floor(y1 - (y1 - yFull0) * bottomBandFraction))
      : yFull0;

  const samples: Array<[number, number]> = [];
  const step = Math.max(1, Math.floor(Math.max(x1 - x0, y1 - y0) / 36));
  for (let y = y0; y <= y1; y += step) {
    const row = y * width;
    let left = -1;
    let right = -1;
    for (let x = x0; x <= x1; x++) {
      if (mask[row + x]) {
        if (left < 0) left = x;
        right = x;
      }
    }
    if (left >= 0) {
      samples.push([left, y]);
      if (right !== left) samples.push([right, y]);
    }
  }
  return samples;
}

function projectImagePointSafe(
  H: Matrix3x3,
  pt: ImagePoint,
  unit: string,
  planeWidth: number,
  planeLength: number
): [number, number] | null {
  try {
    const p = imageToPlane(H, pt, unit);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    // Reject wild projective blowups far outside the floor plane
    if (
      p.x < -planeWidth * 0.45 ||
      p.x > planeWidth * 1.45 ||
      p.y < -planeLength * 0.45 ||
      p.y > planeLength * 1.45
    ) {
      return null;
    }
    return [Number(p.x.toFixed(4)), Number(p.y.toFixed(4))];
  } catch {
    return null;
  }
}

export function projectExhibitToFloorPlane(params: {
  exhibit: AutoSpatialExhibitInput;
  homography: HomographySolution;
  floorMask: Uint8Array;
  wallMask: Uint8Array | null;
  horizonV: number;
  imageWidth: number;
  imageHeight: number;
  planeWidth: number;
  planeLength: number;
}): AutoMappedExhibit {
  const { exhibit, homography, floorMask, wallMask, horizonV, imageWidth, imageHeight, planeWidth, planeLength } =
    params;
  const [x1, y1, x2, y2] = exhibit.bbox_xyxy;
  const geometryType = classifyExhibitGeometryType(
    exhibit.label,
    exhibit.category,
    exhibit.bbox_xyxy,
    imageWidth,
    imageHeight
  );

  // Determine ground-contact anchor pixel (bottom-center of mask or bbox — never top/centroid of tall objects)
  let anchorU = exhibit.anchor_uv ? exhibit.anchor_uv[0] : (x1 + x2) / 2;
  let anchorV = exhibit.anchor_uv ? exhibit.anchor_uv[1] : y2;

  if (!exhibit.anchor_uv && exhibit.mask && exhibit.mask.length === imageWidth * imageHeight) {
    // Use bottom-most 6% of mask pixels to find true floor contact point
    const bottomSamples = extractMaskBoundarySamples(exhibit.mask, imageWidth, imageHeight, exhibit.bbox_xyxy, 0.08);
    if (bottomSamples.length > 0) {
      anchorU = bottomSamples.reduce((s, p) => s + p[0], 0) / bottomSamples.length;
      anchorV = Math.max(...bottomSamples.map((p) => p[1]));
    }
  }

  const anchorPt: ImagePoint = {
    u: Math.max(0, Math.min(imageWidth - 1, anchorU)),
    v: Math.max(0, Math.min(imageHeight - 1, anchorV)),
  };

  // Detect genuinely off-plane items (above horizon, wall-mounted classes, or sitting strictly on wall mask)
  const isWallClass = WALL_ELEVATED_RE.test(`${exhibit.label} ${exhibit.category}`);
  const anchorIdx = Math.round(anchorPt.v) * imageWidth + Math.round(anchorPt.u);
  const onWallMask = Boolean(wallMask && wallMask[anchorIdx] && !floorMask[anchorIdx]);
  const aboveHorizon = anchorPt.v <= horizonV + imageHeight * 0.02;

  if (
    aboveHorizon ||
    (isWallClass && anchorPt.v < imageHeight * 0.65) ||
    (isWallClass && !floorMask[anchorIdx]) ||
    (onWallMask && anchorPt.v < imageHeight * 0.55)
  ) {
    return {
      evidence_id: exhibit.evidence_id,
      evidence_ref: exhibit.evidence_ref,
      label: exhibit.label,
      geometry_type: geometryType,
      image_anchor_uv: [Number(anchorPt.u.toFixed(1)), Number(anchorPt.v.toFixed(1))],
      plane_xy: null,
      plane_geometry: [],
      in_supported_region: false,
      placement_status: "off_plane",
      limitation_note:
        "Object contact point lies above the floor horizon or on a vertical wall/elevated surface; omitted from floor projection to prevent parallax distortion.",
    };
  }

  const inSupported = isPointInPolygon(anchorPt, homography.supportedPolygonPx);
  const projectedAnchor = projectImagePointSafe(
    homography.H,
    anchorPt,
    homography.unit,
    planeWidth,
    planeLength
  );

  if (!projectedAnchor) {
    return {
      evidence_id: exhibit.evidence_id,
      evidence_ref: exhibit.evidence_ref,
      label: exhibit.label,
      geometry_type: geometryType,
      image_anchor_uv: [Number(anchorPt.u.toFixed(1)), Number(anchorPt.v.toFixed(1))],
      plane_xy: null,
      plane_geometry: [],
      in_supported_region: false,
      placement_status: "outside_floor_region",
      limitation_note: "Contact point lies too close to the camera horizon for reliable 2D floor projection.",
    };
  }

  // Contact point projecting noticeably above the back floor-wall junction (y < -0.05*L) lies on a vertical wall, not the floor
  if (projectedAnchor[1] < -0.05 * planeLength) {
    return {
      evidence_id: exhibit.evidence_id,
      evidence_ref: exhibit.evidence_ref,
      label: exhibit.label,
      geometry_type: geometryType,
      image_anchor_uv: [Number(anchorPt.u.toFixed(1)), Number(anchorPt.v.toFixed(1))],
      plane_xy: null,
      plane_geometry: [],
      in_supported_region: false,
      placement_status: "off_plane",
      limitation_note:
        "Object projects above the rear floor-wall junction onto an elevated surface; omitted from 2D floor projection.",
    };
  }

  // Build physical geometry representation in plane space
  let planeGeometry: Array<[number, number]> = [projectedAnchor];

  if (geometryType === "footprint") {
    // Project ONLY the bottom 16% ground-contact strip — NEVER the tall vertical silhouette!
    const bandTopV = Math.max(horizonV + 8, y2 - Math.max(6, (y2 - y1) * 0.16));
    const contactCornersImg: Array<[number, number]> =
      exhibit.mask && exhibit.mask.length === imageWidth * imageHeight
        ? convexHull2D(extractMaskBoundarySamples(exhibit.mask, imageWidth, imageHeight, exhibit.bbox_xyxy, 0.18))
        : [
            [x1, bandTopV],
            [x2, bandTopV],
            [x2, y2],
            [x1, y2],
          ];
    const projHull = contactCornersImg
      .map(([u, v]) => projectImagePointSafe(homography.H, { u, v }, homography.unit, planeWidth, planeLength))
      .filter((p): p is [number, number] => p !== null);
    if (projHull.length >= 3) {
      planeGeometry = convexHull2D(projHull);
    }
  } else if (geometryType === "polygon") {
    const imgPts: Array<[number, number]> =
      exhibit.mask && exhibit.mask.length === imageWidth * imageHeight
        ? convexHull2D(extractMaskBoundarySamples(exhibit.mask, imageWidth, imageHeight, exhibit.bbox_xyxy))
        : [
            [x1, Math.max(horizonV + 8, y1)],
            [x2, Math.max(horizonV + 8, y1)],
            [x2, y2],
            [x1, y2],
          ];
    const projHull = imgPts
      .map(([u, v]) => projectImagePointSafe(homography.H, { u, v }, homography.unit, planeWidth, planeLength))
      .filter((p): p is [number, number] => p !== null);
    if (projHull.length >= 3) {
      planeGeometry = convexHull2D(projHull);
    }
  } else if (geometryType === "line") {
    // Project two dominant endpoints along the major axis of the object
    const bw = x2 - x1;
    const bh = y2 - y1;
    const pStartImg: ImagePoint = bw >= bh ? { u: x1, v: y2 } : { u: (x1 + x2) / 2, v: Math.max(horizonV + 8, y1) };
    const pEndImg: ImagePoint = bw >= bh ? { u: x2, v: y2 } : { u: (x1 + x2) / 2, v: y2 };
    const ps = projectImagePointSafe(homography.H, pStartImg, homography.unit, planeWidth, planeLength);
    const pe = projectImagePointSafe(homography.H, pEndImg, homography.unit, planeWidth, planeLength);
    if (ps && pe) {
      planeGeometry = [ps, pe];
    }
  }

  const withinFloorMargin =
    Boolean(floorMask[anchorIdx]) &&
    projectedAnchor[0] >= -0.08 * planeWidth &&
    projectedAnchor[0] <= 1.08 * planeWidth &&
    projectedAnchor[1] >= -0.03 * planeLength &&
    projectedAnchor[1] <= 1.12 * planeLength;
  const isMappedOnFloor = inSupported || withinFloorMargin;

  return {
    evidence_id: exhibit.evidence_id,
    evidence_ref: exhibit.evidence_ref,
    label: exhibit.label,
    geometry_type: geometryType,
    image_anchor_uv: [Number(anchorPt.u.toFixed(1)), Number(anchorPt.v.toFixed(1))],
    plane_xy: projectedAnchor,
    plane_geometry: planeGeometry,
    in_supported_region: isMappedOnFloor,
    placement_status: isMappedOnFloor ? "mapped" : "outside_floor_region",
    limitation_note: isMappedOnFloor
      ? geometryType === "footprint"
        ? "Footprint estimated from bottom ground-contact band only (vertical elevation excluded)."
        : null
      : "Contact point lies slightly outside the auto-verified core floor polygon; position is extrapolated with reduced precision.",
  };
}

// ---------------------------------------------------------------------------
// Step 5: Full One-Click Automatic Spatial Map Proposal
// ---------------------------------------------------------------------------

export function computeAutoSpatialMapProposal(params: {
  rgb: Uint8Array;
  width: number;
  height: number;
  surfaceSegments?: SurfaceMaskSegment[];
  exhibits: AutoSpatialExhibitInput[];
  knownWidthM?: number | null;
  knownLengthM?: number | null;
}): AutoSpatialMapProposal {
  const { rgb, width, height, exhibits } = params;
  const segments = params.surfaceSegments ?? [];
  const warnings: string[] = [];
  const limitations: string[] = [
    "2D planar floor projection assumes evidence contact points lie on the primary floor plane.",
    "Elevated objects (tables, walls, shelves) cannot be reconstructed in 3D from a single photograph.",
    "Physical mock-scene metric benchmark validation (Phase S10) remains pending.",
  ];

  // 1. Floor & wall mask isolation
  const combined = combineSurfaceMasks(segments, width, height);
  let floorMask = combined.floorMask;
  let surfaceSource: AutoSpatialMapProposal["surface_source"] = "sam3_surfaces";
  if (!floorMask) {
    floorMask = buildDeterministicFloorMask(rgb, width, height);
    surfaceSource = "edge_chromatic_fallback";
    warnings.push(
      "Floor region estimated from image edge and color continuity (no SAM 3 floor mask returned); review alignment if scene is heavily occluded."
    );
  }

  // 2. Perspective horizon estimation
  const persp = estimatePerspectiveHorizon(rgb, width, height, floorMask);

  // 3. Coplanar 4-corner floor quad extraction
  const quad = extractCoplanarFloorQuad(floorMask, width, height, persp.horizon_v);

  // 4. Honest scale determination (unscaled relative by default; metric only if user provided dimensions)
  const hasMetricScale =
    typeof params.knownWidthM === "number" &&
    Number.isFinite(params.knownWidthM) &&
    params.knownWidthM > 0 &&
    typeof params.knownLengthM === "number" &&
    Number.isFinite(params.knownLengthM) &&
    params.knownLengthM > 0;

  const calibrationState: "rectified_unscaled" | "metric_calibrated" = hasMetricScale
    ? "metric_calibrated"
    : "rectified_unscaled";
  const unit: "relative" | "meters" = hasMetricScale ? "meters" : "relative";

  // For unscaled maps, estimate a natural aspect ratio from the perspective trapezoid geometry
  const topWidthPx = Math.hypot(quad.corners_uv[1][0] - quad.corners_uv[0][0], quad.corners_uv[1][1] - quad.corners_uv[0][1]);
  const botWidthPx = Math.hypot(quad.corners_uv[2][0] - quad.corners_uv[3][0], quad.corners_uv[2][1] - quad.corners_uv[3][1]);
  const avgWidthPx = (topWidthPx + botWidthPx) / 2;
  const heightPx = Math.max(20, quad.corners_uv[3][1] - quad.corners_uv[0][1]);
  const foreshortening = Math.max(1.0, Math.min(2.4, botWidthPx / Math.max(20, topWidthPx)));
  const estimatedAspect = Math.max(0.65, Math.min(1.85, (avgWidthPx / (heightPx * foreshortening))));

  const planeWidth = hasMetricScale ? Number(params.knownWidthM!.toFixed(3)) : Number((estimatedAspect * 1.0).toFixed(3));
  const planeLength = hasMetricScale ? Number(params.knownLengthM!.toFixed(3)) : 1.0;

  if (!hasMetricScale) {
    limitations.unshift(
      "Map is unscaled (relative floor proportions only). Enter optional room width and length to enable metric distance measurements."
    );
  }

  const cornerLabels = ["TL", "TR", "BR", "BL"] as const;
  const planeTargets: Array<[number, number]> = [
    [0, 0],
    [planeWidth, 0],
    [planeWidth, planeLength],
    [0, planeLength],
  ];

  const correspondences: Correspondence[] = quad.corners_uv.map(([u, v], i) => ({
    imagePoint: { u, v },
    planePoint: { x: planeTargets[i][0], y: planeTargets[i][1], unit },
    label: cornerLabels[i],
  }));

  const homography = estimateHomography(correspondences, width, height, {
    method: "four_point",
    calibrationState,
    planeWidth,
    planeLength,
  });

  if (homography.warnings.length > 0) {
    warnings.push(...homography.warnings);
  }

  const confidenceLevel: AutoSpatialConfidence = hasMetricScale
    ? "metric_calibrated"
    : surfaceSource === "sam3_surfaces" && homography.warnings.length === 0
      ? "auto_perspective_verified"
      : "auto_approximate_unscaled";

  // 5. Project observed floor outline polygon (from row bounds) into plane coordinates
  const observedFloorImg: Array<[number, number]> = [];
  if (quad.row_bounds.length >= 4) {
    const sampleStep = Math.max(1, Math.floor(quad.row_bounds.length / 8));
    for (let i = 0; i < quad.row_bounds.length; i += sampleStep) {
      observedFloorImg.push([quad.row_bounds[i].left, quad.row_bounds[i].y]);
    }
    for (let i = quad.row_bounds.length - 1; i >= 0; i -= sampleStep) {
      observedFloorImg.push([quad.row_bounds[i].right, quad.row_bounds[i].y]);
    }
  }
  const clampToPlane = (p: [number, number]): [number, number] => [
    Number(Math.max(-planeWidth * 0.04, Math.min(planeWidth * 1.04, p[0])).toFixed(4)),
    Number(Math.max(-planeLength * 0.02, Math.min(planeLength * 1.04, p[1])).toFixed(4)),
  ];
  const projectedFloorPoly = observedFloorImg
    .map(([u, v]) => projectImagePointSafe(homography.H, { u, v }, unit, planeWidth, planeLength))
    .filter((p): p is [number, number] => p !== null)
    .map(clampToPlane);
  const observedFloorPolygonPlane =
    projectedFloorPoly.length >= 4
      ? convexHull2D(projectedFloorPoly)
      : planeTargets;

  // 6. Project architectural context features (furniture footprints, doorways, rugs)
  // Deduplicate overlapping detections (e.g. door + doorway, table + desk) and bound cleanly inside floor frame
  const architecturalFeatures: AutoArchitecturalFeature[] = [];
  let featSeq = 1;
  const sortedSegs = [...segments].sort((a, b) => b.confidence - a.confidence);
  for (const seg of sortedSegs) {
    if (seg.role !== "furniture" && seg.role !== "opening" && !/\b(rug|carpet|mat)\b/i.test(seg.label)) {
      continue;
    }
    const [bx1, by1, bx2, by2] = seg.bbox_xyxy;
    if (by2 <= persp.horizon_v + height * 0.03) continue;
    const isRug = /\b(rug|carpet|mat)\b/i.test(seg.label);
    const featRole: AutoArchitecturalFeature["role"] = isRug
      ? "rug"
      : seg.role === "opening"
        ? "opening"
        : "furniture";
    const bandFrac = isRug ? undefined : 0.14;
    const samples = extractMaskBoundarySamples(seg.mask, width, height, seg.bbox_xyxy, bandFrac);
    const hullImg =
      samples.length >= 3
        ? convexHull2D(samples)
        : ([
            [bx1, by2],
            [bx2, by2],
            [bx2, Math.max(by1, by2 - 8)],
            [bx1, Math.max(by1, by2 - 8)],
          ] as Array<[number, number]>);
    const proj = hullImg
      .map(([u, v]) => projectImagePointSafe(homography.H, { u, v }, unit, planeWidth, planeLength))
      .filter((p): p is [number, number] => p !== null);
    if (proj.length < 3) continue;
    const rawCx = proj.reduce((s, p) => s + p[0], 0) / proj.length;
    const rawCy = proj.reduce((s, p) => s + p[1], 0) / proj.length;
    // Drop features whose center lies noticeably outside the mapped floor boundary
    if (
      rawCx < -planeWidth * 0.05 ||
      rawCx > planeWidth * 1.05 ||
      rawCy < -planeLength * 0.05 ||
      rawCy > planeLength * 1.05
    ) {
      continue;
    }
    const planePoly = convexHull2D(proj.map(clampToPlane));
    const cx = planePoly.reduce((s, p) => s + p[0], 0) / planePoly.length;
    const cy = planePoly.reduce((s, p) => s + p[1], 0) / planePoly.length;

    // Deduplicate same-role features clustered on top of each other (e.g. door + doorway, desk + table)
    const minSep = Math.hypot(planeWidth, planeLength) * 0.14;
    const isDup = architecturalFeatures.some(
      (f) => f.role === featRole && Math.hypot(f.center_xy[0] - cx, f.center_xy[1] - cy) < minSep
    );
    if (isDup) continue;

    architecturalFeatures.push({
      feature_id: `ARCH${String(featSeq++).padStart(2, "0")}`,
      label: seg.label,
      role: featRole,
      plane_polygon: planePoly,
      center_xy: [Number(cx.toFixed(4)), Number(cy.toFixed(4))],
    });
  }

  // 7. Automatically project confirmed exhibits with physical geometry typing
  const mappedExhibits = exhibits.map((ex) =>
    projectExhibitToFloorPlane({
      exhibit: ex,
      homography,
      floorMask: floorMask!,
      wallMask: combined.wallMask,
      horizonV: persp.horizon_v,
      imageWidth: width,
      imageHeight: height,
      planeWidth,
      planeLength,
    })
  );

  return {
    calibration_state: calibrationState,
    confidence_level: confidenceLevel,
    unit,
    plane_width: planeWidth,
    plane_length: planeLength,
    corners_uv: quad.corners_uv,
    correspondences,
    homography,
    horizon_v: Number(persp.horizon_v.toFixed(1)),
    floor_coverage_ratio: Number(quad.floor_coverage_ratio.toFixed(3)),
    surface_source: surfaceSource,
    observed_floor_polygon_plane: observedFloorPolygonPlane,
    architectural_features: architecturalFeatures,
    mapped_exhibits: mappedExhibits,
    warnings,
    limitations,
  };
}

// ---------------------------------------------------------------------------
// Step 6: Deterministic Collision-Free Label Layout Engine (SVG + PDF)
// ---------------------------------------------------------------------------

/**
 * Places map annotations cleanly without overlapping each other or clipping outside bounds.
 * Evaluates 8 candidate radial offsets around each anchor, then applies bounded vertical/horizontal
 * repulsion so densely clustered exhibits remain legible with leader lines.
 */
export function computeNonOverlappingLabels(
  items: LabelInput[],
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
): PositionedLabel[] {
  const placed: PositionedLabel[] = [];
  const pad = 4;

  const overlaps = (
    ax: number,
    ay: number,
    aw: number,
    ah: number,
    bx: number,
    by: number,
    bw: number,
    bh: number
  ): boolean => {
    return (
      ax - pad < bx + bw + pad &&
      ax + aw + pad > bx - pad &&
      ay - pad < by + bh + pad &&
      ay + ah + pad > by - pad
    );
  };

  for (const item of items) {
    const w = item.width ?? Math.max(48, Math.min(155, item.text.length * 6.4 + 14));
    const h = item.height ?? 18;

    const candidates: Array<[number, number]> = [
      [item.x + 12, item.y - h / 2], // right
      [item.x - w - 12, item.y - h / 2], // left
      [item.x - w / 2, item.y - h - 12], // top
      [item.x - w / 2, item.y + 12], // bottom
      [item.x + 12, item.y - h - 10], // top-right
      [item.x - w - 12, item.y - h - 10], // top-left
      [item.x + 12, item.y + 10], // bottom-right
      [item.x - w - 12, item.y + 10], // bottom-left
      [item.x + 24, item.y - h - 22], // extended top-right
      [item.x - w - 24, item.y + 22], // extended bottom-left
      [item.x + 24, item.y + 22], // extended bottom-right
      [item.x - w - 24, item.y - h - 22], // extended top-left
    ];

    let bestX = Math.max(bounds.minX, Math.min(bounds.maxX - w, candidates[0][0]));
    let bestY = Math.max(bounds.minY, Math.min(bounds.maxY - h, candidates[0][1]));
    let bestScore = Infinity;

    for (let idx = 0; idx < candidates.length; idx++) {
      const cx = Math.max(bounds.minX, Math.min(bounds.maxX - w, candidates[idx][0]));
      const cy = Math.max(bounds.minY, Math.min(bounds.maxY - h, candidates[idx][1]));
      let collisions = 0;
      for (const p of placed) {
        if (overlaps(cx, cy, w, h, p.labelX, p.labelY, p.width, p.height)) {
          collisions += 100;
        }
      }
      // Small penalty for covering other anchors
      for (const other of items) {
        if (other.id === item.id) continue;
        if (other.x >= cx - 6 && other.x <= cx + w + 6 && other.y >= cy - 6 && other.y <= cy + h + 6) {
          collisions += 35;
        }
      }
      const distPenalty = idx * 1.5;
      const score = collisions + distPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestX = cx;
        bestY = cy;
        if (collisions === 0) break;
      }
    }

    // If still colliding in dense clusters, nudge vertically until free
    for (let step = 0; step < 8; step++) {
      const hit = placed.some((p) => overlaps(bestX, bestY, w, h, p.labelX, p.labelY, p.width, p.height));
      if (!hit) break;
      const delta = (step % 2 === 0 ? 1 : -1) * (h + 6) * Math.ceil((step + 1) / 2);
      const nextY = Math.max(bounds.minY, Math.min(bounds.maxY - h, bestY + delta));
      if (nextY !== bestY) bestY = nextY;
    }

    const centerX = bestX + w / 2;
    const centerY = bestY + h / 2;
    const leaderDist = Math.hypot(centerX - item.x, centerY - item.y);

    placed.push({
      id: item.id,
      text: item.text,
      anchorX: item.x,
      anchorY: item.y,
      labelX: Number(bestX.toFixed(1)),
      labelY: Number(bestY.toFixed(1)),
      width: Number(w.toFixed(1)),
      height: h,
      needsLeader: leaderDist > 22,
    });
  }

  return placed;
}
