/**
 * Deterministic double-precision 2D planar homography estimation, stability diagnostics,
 * unit normalization, and correlated Monte Carlo uncertainty propagation.
 */

export type Matrix3x3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
];

export interface ImagePoint {
  u: number;
  v: number;
}

export interface PlanePoint {
  x: number;
  y: number;
  unit: string;
}

export interface Correspondence {
  imagePoint: ImagePoint;
  planePoint: PlanePoint;
  label: string;
}

export interface CheckpointEvaluation {
  checkpoint_count: number;
  per_point_errors: number[];
  mean_error: number | null;
  max_error: number | null;
  rmse: number | null;
  independent_accuracy_established: boolean;
}

export interface HomographySolution {
  H: Matrix3x3;
  HInv: Matrix3x3;
  method: string;
  calibrationState: string;
  unit: string;
  supportedPolygonPx: ImagePoint[];
  normalizedConditionNumber: number;
  inverseConsistencyError: number;
  roundTripCornerErrorPx: number;
  minDenominatorW: number;
  maxDenominatorW: number;
  denominatorRatio: number;
  perturbationMaxShift: number;
  checkpointEvaluation: CheckpointEvaluation;
  qualityState: "unverified" | "checkpoint_verified" | "warning";
  warnings: string[];
}

export interface UncertaintyConfig {
  n_samples: number;
  seed: number;
  distribution: "uniform" | "normal";
  click_error_px: number;
  dimension_uncertainty_m: [number, number] | null;
  warn_rejection_rate: number;
  unavailable_rejection_rate: number;
  min_valid_samples: number;
  config_version: string;
}

export interface CalibratedPointSpec {
  calibration_id: string;
  photo_id: string;
  image_width: number;
  image_height: number;
  method: string;
  plane_width_m: number;
  plane_length_m: number;
  control_correspondences: Correspondence[];
  image_point: ImagePoint;
}

export interface DistanceUncertaintyResult {
  nominal_value: number;
  simulated_median: number | null;
  lower_p2_5: number | null;
  upper_p97_5: number | null;
  total_samples: number;
  valid_samples: number;
  rejected_samples: number;
  rejection_rate: number;
  rejection_reasons: Record<string, number>;
  seed: number;
  error_model: Record<string, unknown>;
  config_version: string;
  reliability_state: "valid" | "warning" | "unavailable";
  unit: string;
  correlated_shared_calibration: boolean;
  interval_disclosure: string;
  limitations: string[];
}

export class SpatialValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "SpatialValidationError";
    this.statusCode = statusCode;
  }
}

export const CORNER_LABELS = ["TL", "TR", "BR", "BL"] as const;
export const DEFAULT_RENDER_PX_PER_UNIT = 100.0;

const MIN_POINT_SEPARATION_PX = 5.0;
const MIN_PLANE_SEPARATION = 1e-4;
const MIN_COLLINEAR_AREA_RATIO = 1e-3;
const MIN_QUAD_AREA_PX2 = 100.0;
const MAX_NORMALIZED_CONDITION = 1e6;
const WARN_NORMALIZED_CONDITION = 200.0;
const MIN_DENOMINATOR_RATIO = 1e-3;
const WARN_DENOMINATOR_RATIO = 0.05;
const WARN_PERTURBATION_SHIFT_M = 0.25;
const WARN_CHECKPOINT_RMSE_M = 0.05;
const WARN_CHECKPOINT_MAX_M = 0.1;

const UNIT_TO_METERS: Record<string, number> = {
  m: 1.0,
  meter: 1.0,
  meters: 1.0,
  cm: 0.01,
  centimeter: 0.01,
  centimeters: 0.01,
  mm: 0.001,
  millimeter: 0.001,
  millimeters: 0.001,
  ft: 0.3048,
  foot: 0.3048,
  feet: 0.3048,
  in: 0.0254,
  inch: 0.0254,
  inches: 0.0254,
};

export const UNMODELLED_ERROR_LIMITATIONS = [
  "Lens radial/tangential distortion is not explicitly corrected.",
  "Objects elevated above or recessed below the calibrated plane experience perspective parallax error.",
  "Out-of-plane surface curvature or floor slope is not modelled by a 2D planar homography.",
];

export function normalizeLengthToMeters(value: unknown, unit: unknown): number {
  if (typeof unit !== "string" || !unit.trim()) {
    throw new SpatialValidationError(
      "An explicit physical unit (e.g. 'm', 'cm', 'mm', 'ft', 'in') is required."
    );
  }
  const factor = UNIT_TO_METERS[unit.trim().toLowerCase()];
  if (factor === undefined) {
    throw new SpatialValidationError(
      `Unsupported physical unit '${unit}'. Allowed: m, cm, mm, ft, in.`
    );
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new SpatialValidationError(`Length value must be finite and > 0, got ${String(value)}.`);
  }
  return num * factor;
}

const SAFE_ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;

export function validateSafeId(raw: unknown, label = "identifier"): string {
  if (
    typeof raw !== "string" ||
    raw.includes("\0") ||
    raw.includes("..") ||
    raw.includes("/") ||
    raw.includes("\\") ||
    !SAFE_ID_RE.test(raw)
  ) {
    throw new SpatialValidationError(`Invalid ${label}.`);
  }
  return raw;
}

export function matMul3(a: Matrix3x3, b: Matrix3x3): Matrix3x3 {
  const out: Matrix3x3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
    }
  }
  return out;
}

export function matDet3(m: Matrix3x3): number {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  );
}

export function matInv3(m: Matrix3x3): Matrix3x3 {
  const det = matDet3(m);
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-15) {
    throw new SpatialValidationError(`Matrix is singular (det=${det.toExponential(3)}).`);
  }
  const invDet = 1.0 / det;
  const inv: Matrix3x3 = [
    [
      (m[1][1] * m[2][2] - m[1][2] * m[2][1]) * invDet,
      (m[0][2] * m[2][1] - m[0][1] * m[2][2]) * invDet,
      (m[0][1] * m[1][2] - m[0][2] * m[1][1]) * invDet,
    ],
    [
      (m[1][2] * m[2][0] - m[1][0] * m[2][2]) * invDet,
      (m[0][0] * m[2][2] - m[0][2] * m[2][0]) * invDet,
      (m[0][2] * m[1][0] - m[0][0] * m[1][2]) * invDet,
    ],
    [
      (m[1][0] * m[2][1] - m[1][1] * m[2][0]) * invDet,
      (m[0][1] * m[2][0] - m[0][0] * m[2][1]) * invDet,
      (m[0][0] * m[1][1] - m[0][1] * m[1][0]) * invDet,
    ],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (!Number.isFinite(inv[i][j])) {
        throw new SpatialValidationError("Inverted homography contains non-finite entries.");
      }
    }
  }
  return inv;
}

function hartleyNormalization(pts: Array<[number, number]>): Matrix3x3 {
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const [x, y] of pts) {
    mx += x;
    my += y;
  }
  mx /= n;
  my /= n;
  let sumDist = 0;
  for (const [x, y] of pts) {
    sumDist += Math.hypot(x - mx, y - my);
  }
  const meanDist = sumDist / n;
  const scale = meanDist > 1e-12 ? Math.SQRT2 / meanDist : 1.0;
  return [
    [scale, 0, -scale * mx],
    [0, scale, -scale * my],
    [0, 0, 1],
  ];
}

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(M[row][col]);
      if (val > maxVal) {
        maxVal = val;
        pivot = row;
      }
    }
    if (maxVal <= 1e-14 || !Number.isFinite(maxVal)) return null;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    for (let j = col; j <= n; j++) {
      M[col][j] /= diag;
    }
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row[n]);
}

/**
 * Solve float64 Hartley-normalized DLT homography.
 * Uses exact 8x8 linear solve for n=4 and normal equations (A^T A)h = A^T b for n>=5.
 */
export function solveHomographyF64(
  srcPts: Array<[number, number]>,
  dstPts: Array<[number, number]>
): { H: Matrix3x3; HInv: Matrix3x3 } {
  const n = srcPts.length;
  if (n < 4 || dstPts.length !== n) {
    throw new SpatialValidationError("At least 4 matching point pairs are required.");
  }

  const Tsrc = hartleyNormalization(srcPts);
  const Tdst = hartleyNormalization(dstPts);

  const srcH: Array<[number, number]> = srcPts.map(([u, v]) => [
    Tsrc[0][0] * u + Tsrc[0][2],
    Tsrc[1][1] * v + Tsrc[1][2],
  ]);
  const dstH: Array<[number, number]> = dstPts.map(([x, y]) => [
    Tdst[0][0] * x + Tdst[0][2],
    Tdst[1][1] * y + Tdst[1][2],
  ]);

  // Build 2n x 8 linear system with h33 = 1
  const rows: number[][] = [];
  const rhs: number[] = [];
  for (let i = 0; i < n; i++) {
    const [u, v] = srcH[i];
    const [x, y] = dstH[i];
    rows.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    rhs.push(x);
    rows.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    rhs.push(y);
  }

  let h8: number[] | null;
  if (n === 4) {
    h8 = solveLinearSystem(rows, rhs);
  } else {
    const AtA: number[][] = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const Atb: number[] = new Array(8).fill(0);
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const val = rhs[r];
      for (let i = 0; i < 8; i++) {
        Atb[i] += row[i] * val;
        for (let j = i; j < 8; j++) {
          AtA[i][j] += row[i] * row[j];
        }
      }
    }
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < i; j++) {
        AtA[i][j] = AtA[j][i];
      }
    }
    h8 = solveLinearSystem(AtA, Atb);
  }

  if (!h8 || h8.some((v) => !Number.isFinite(v))) {
    throw new SpatialValidationError("Homography linear solve failed (singular configuration).");
  }

  const HNorm: Matrix3x3 = [
    [h8[0], h8[1], h8[2]],
    [h8[3], h8[4], h8[5]],
    [h8[6], h8[7], 1.0],
  ];

  const TdstInv = matInv3(Tdst);
  let H = matMul3(matMul3(TdstInv, HNorm), Tsrc);

  const det = matDet3(H);
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) {
    throw new SpatialValidationError(`Homography is singular or near-singular (det=${det.toExponential(3)}).`);
  }
  if (Math.abs(H[2][2]) > 1e-12) {
    const s = H[2][2];
    H = [
      [H[0][0] / s, H[0][1] / s, H[0][2] / s],
      [H[1][0] / s, H[1][1] / s, H[1][2] / s],
      [H[2][0] / s, H[2][1] / s, 1.0],
    ];
  }
  const HInv = matInv3(H);
  return { H, HInv };
}

/** Exact 2-norm condition number of a 3x3 matrix via symmetric Jacobi eigenvalues of M^T M. */
function matrix3ConditionNumber(M: Matrix3x3): number {
  const G: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      G[i][j] = M[0][i] * M[0][j] + M[1][i] * M[1][j] + M[2][i] * M[2][j];
    }
  }
  // Jacobi sweeps on 3x3 symmetric matrix
  for (let iter = 0; iter < 30; iter++) {
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(G[0][1]);
    if (Math.abs(G[0][2]) > maxOff) {
      p = 0;
      q = 2;
      maxOff = Math.abs(G[0][2]);
    }
    if (Math.abs(G[1][2]) > maxOff) {
      p = 1;
      q = 2;
      maxOff = Math.abs(G[1][2]);
    }
    if (maxOff <= 1e-15) break;
    const tau = (G[q][q] - G[p][p]) / (2 * G[p][q]);
    const t = Math.sign(tau || 1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    const gpp = G[p][p];
    const gqq = G[q][q];
    const gpq = G[p][q];
    G[p][p] = c * c * gpp - 2 * s * c * gpq + s * s * gqq;
    G[q][q] = s * s * gpp + 2 * s * c * gpq + c * c * gqq;
    G[p][q] = 0;
    G[q][p] = 0;
    for (let r = 0; r < 3; r++) {
      if (r === p || r === q) continue;
      const grp = G[r][p];
      const grq = G[r][q];
      G[r][p] = c * grp - s * grq;
      G[p][r] = G[r][p];
      G[r][q] = s * grp + c * grq;
      G[q][r] = G[r][q];
    }
  }
  const evals = [Math.max(0, G[0][0]), Math.max(0, G[1][1]), Math.max(0, G[2][2])];
  const maxEv = Math.max(...evals);
  const minEv = Math.min(...evals);
  if (minEv <= 1e-24) return Infinity;
  return Math.sqrt(maxEv / minEv);
}

export function imageToPlane(H: Matrix3x3, pt: ImagePoint, unit = "meters"): PlanePoint {
  const w = H[2][0] * pt.u + H[2][1] * pt.v + H[2][2];
  if (!Number.isFinite(w) || Math.abs(w) <= 1e-9) {
    throw new SpatialValidationError("Point projects onto or across the projective horizon (w ~ 0).");
  }
  const x = (H[0][0] * pt.u + H[0][1] * pt.v + H[0][2]) / w;
  const y = (H[1][0] * pt.u + H[1][1] * pt.v + H[1][2]) / w;
  return { x, y, unit };
}

export function planeToImage(HInv: Matrix3x3, pt: { x: number; y: number }): ImagePoint {
  const w = HInv[2][0] * pt.x + HInv[2][1] * pt.y + HInv[2][2];
  if (!Number.isFinite(w) || Math.abs(w) <= 1e-9) {
    throw new SpatialValidationError("Planar point projects onto or across the inverse horizon (w ~ 0).");
  }
  const u = (HInv[0][0] * pt.x + HInv[0][1] * pt.y + HInv[0][2]) / w;
  const v = (HInv[1][0] * pt.x + HInv[1][1] * pt.y + HInv[1][2]) / w;
  return { u, v };
}

export function isPointInPolygon(pt: ImagePoint, polygon: ImagePoint[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  // Also allow points sitting on polygon edges/vertices
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    const abx = b.u - a.u;
    const aby = b.v - a.v;
    const apx = pt.u - a.u;
    const apy = pt.v - a.v;
    const lenSq = abx * abx + aby * aby;
    if (lenSq > 0) {
      const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / lenSq));
      const dist = Math.hypot(pt.u - (a.u + t * abx), pt.v - (a.v + t * aby));
      if (dist <= 1e-6) return true;
    }
  }
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].u;
    const yi = polygon[i].v;
    const xj = polygon[j].u;
    const yj = polygon[j].v;
    const intersect =
      yi > pt.v !== yj > pt.v && pt.u < ((xj - xi) * (pt.v - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function polygonSignedArea(pts: Array<[number, number]>): number {
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area2 += x1 * y2 - x2 * y1;
  }
  return 0.5 * area2;
}

function triangleCollinearityRatio(
  a: [number, number],
  b: [number, number],
  c: [number, number]
): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const acx = c[0] - a[0];
  const acy = c[1] - a[1];
  const bcx = c[0] - b[0];
  const bcy = c[1] - b[1];
  const maxLenSq = Math.max(
    abx * abx + aby * aby,
    acx * acx + acy * acy,
    bcx * bcx + bcy * bcy
  );
  if (maxLenSq <= 1e-18) return 0;
  return Math.abs(abx * acy - aby * acx) / maxLenSq;
}

function validateQuadConvexAndNonCollinear(
  pts: Array<[number, number]>,
  spaceName: string
): void {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        const ratio = triangleCollinearityRatio(pts[i], pts[j], pts[k]);
        if (ratio < MIN_COLLINEAR_AREA_RATIO) {
          throw new SpatialValidationError(
            `Collinear or near-collinear triple in ${spaceName} space at indices (${i}, ${j}, ${k}).`
          );
        }
      }
    }
  }
  const signs: number[] = [];
  for (let i = 0; i < 4; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % 4];
    const p2 = pts[(i + 2) % 4];
    const cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
    if (Math.abs(cross) <= 1e-12) {
      throw new SpatialValidationError(`Degenerate corner in ${spaceName} 4-point quadrilateral.`);
    }
    signs.push(cross > 0 ? 1 : -1);
  }
  if (new Set(signs).size !== 1) {
    throw new SpatialValidationError(
      `4-point quadrilateral in ${spaceName} space is concave or self-intersecting (bowtie).`
    );
  }
}

export function evaluateCheckpoints(
  H: Matrix3x3,
  checkpoints: Correspondence[],
  unit = "meters"
): CheckpointEvaluation {
  if (!checkpoints.length) {
    return {
      checkpoint_count: 0,
      per_point_errors: [],
      mean_error: null,
      max_error: null,
      rmse: null,
      independent_accuracy_established: false,
    };
  }
  const errors = checkpoints.map((cp) => {
    const proj = imageToPlane(H, cp.imagePoint, unit);
    return Math.hypot(proj.x - cp.planePoint.x, proj.y - cp.planePoint.y);
  });
  const meanErr = errors.reduce((a, b) => a + b, 0) / errors.length;
  const maxErr = Math.max(...errors);
  const rmse = Math.sqrt(errors.reduce((a, b) => a + b * b, 0) / errors.length);
  return {
    checkpoint_count: checkpoints.length,
    per_point_errors: errors,
    mean_error: meanErr,
    max_error: maxErr,
    rmse,
    independent_accuracy_established: true,
  };
}

export function estimateHomography(
  correspondences: Correspondence[],
  imageWidth: number,
  imageHeight: number,
  options: {
    method?: string;
    calibrationState?: string;
    planeWidth?: number | null;
    planeLength?: number | null;
    aspectRatio?: number | null;
    checkpoints?: Correspondence[];
  } = {}
): HomographySolution {
  const method = options.method ?? "four_point";
  const calibrationState = options.calibrationState ?? "metric_calibrated";
  const checkpoints = options.checkpoints ?? [];

  if (method !== "four_point" && method !== "multipoint") {
    throw new SpatialValidationError(`Unsupported calibration method: ${method}`);
  }
  if (calibrationState !== "metric_calibrated" && calibrationState !== "rectified_unscaled") {
    throw new SpatialValidationError(
      `calibration_state must be 'rectified_unscaled' or 'metric_calibrated', got '${calibrationState}'.`
    );
  }
  if (imageWidth <= 0 || imageHeight <= 0) {
    throw new SpatialValidationError(`Image dimensions must be positive.`);
  }
  const n = correspondences.length;
  if (method === "four_point" && n !== 4) {
    throw new SpatialValidationError(`four_point method requires exactly 4 correspondences, got ${n}.`);
  }
  if (method === "multipoint" && n < 5) {
    throw new SpatialValidationError(`multipoint method requires at least 5 correspondences, got ${n}.`);
  }

  const unit = calibrationState === "metric_calibrated" ? "meters" : "relative";
  const imgPts: Array<[number, number]> = [];
  const plnPts: Array<[number, number]> = [];

  for (let i = 0; i < n; i++) {
    const c = correspondences[i];
    const { u, v } = c.imagePoint;
    if (
      !Number.isFinite(u) ||
      !Number.isFinite(v) ||
      u < 0 ||
      u > imageWidth ||
      v < 0 ||
      v > imageHeight
    ) {
      throw new SpatialValidationError(
        `Correspondence ${i} image point (${u}, ${v}) is outside [0, ${imageWidth}] x [0, ${imageHeight}].`
      );
    }
    imgPts.push([u, v]);
    plnPts.push([c.planePoint.x, c.planePoint.y]);
  }

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (Math.hypot(imgPts[i][0] - imgPts[j][0], imgPts[i][1] - imgPts[j][1]) < MIN_POINT_SEPARATION_PX) {
        throw new SpatialValidationError(`Duplicate or too-close image points at indices ${i} and ${j}.`);
      }
      if (Math.hypot(plnPts[i][0] - plnPts[j][0], plnPts[i][1] - plnPts[j][1]) < MIN_PLANE_SEPARATION) {
        throw new SpatialValidationError(`Duplicate or too-close plane points at indices ${i} and ${j}.`);
      }
    }
  }

  if (method === "four_point") {
    validateQuadConvexAndNonCollinear(imgPts, "image");
    validateQuadConvexAndNonCollinear(plnPts, "plane");
    const area = Math.abs(polygonSignedArea(imgPts));
    if (area < MIN_QUAD_AREA_PX2) {
      throw new SpatialValidationError(`Image quadrilateral area (${area.toFixed(2)} px^2) is too small.`);
    }
  }

  const { H, HInv } = solveHomographyF64(imgPts, plnPts);

  const Tsrc = hartleyNormalization(imgPts);
  const Tdst = hartleyNormalization(plnPts);
  const HNorm = matMul3(matMul3(Tdst, H), matInv3(Tsrc));
  const normCond = matrix3ConditionNumber(HNorm);
  if (!Number.isFinite(normCond) || normCond > MAX_NORMALIZED_CONDITION) {
    throw new SpatialValidationError(
      `Scale-normalized homography condition number ${normCond.toExponential(2)} exceeds safety limit.`
    );
  }

  const prod = matMul3(H, HInv);
  let invErr = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      invErr = Math.max(invErr, Math.abs(prod[i][j] - (i === j ? 1 : 0)));
    }
  }

  const supportedPolygonPx = correspondences.map((c) => c.imagePoint);
  let rtErrPx = 0;
  for (const pt of supportedPolygonPx) {
    const pln = imageToPlane(H, pt, unit);
    const back = planeToImage(HInv, pln);
    rtErrPx = Math.max(rtErrPx, Math.hypot(back.u - pt.u, back.v - pt.v));
  }

  const wVals = supportedPolygonPx.map((pt) => H[2][0] * pt.u + H[2][1] * pt.v + H[2][2]);
  if (wVals.some((w) => !Number.isFinite(w) || Math.abs(w) <= 1e-9)) {
    throw new SpatialValidationError("Projective horizon touches supported image region (w ~ 0).");
  }
  const wSigns = new Set(wVals.map((w) => (w > 0 ? 1 : -1)));
  if (wSigns.size > 1) {
    throw new SpatialValidationError("Projective horizon crosses through the supported image region.");
  }
  const absW = wVals.map(Math.abs);
  const minW = Math.min(...absW);
  const maxW = Math.max(...absW);
  const denomRatio = maxW > 1e-12 ? minW / maxW : 0;
  if (denomRatio < MIN_DENOMINATOR_RATIO) {
    throw new SpatialValidationError(
      `Projective denominator ratio ${denomRatio.toExponential(2)} is below safety floor.`
    );
  }

  let maxShift = 0;
  for (const pt of supportedPolygonPx) {
    const base = imageToPlane(H, pt, unit);
    const deltas: Array<[number, number]> = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (const [du, dv] of deltas) {
      const pu = Math.min(imageWidth, Math.max(0, pt.u + du));
      const pv = Math.min(imageHeight, Math.max(0, pt.v + dv));
      const pert = imageToPlane(H, { u: pu, v: pv }, unit);
      maxShift = Math.max(maxShift, Math.hypot(pert.x - base.x, pert.y - base.y));
    }
  }

  const ckptEval = evaluateCheckpoints(H, checkpoints, unit);
  const warnings: string[] = [];
  if (normCond > WARN_NORMALIZED_CONDITION) {
    warnings.push(`High normalized homography condition number (${normCond.toFixed(1)}).`);
  }
  if (denomRatio < WARN_DENOMINATOR_RATIO) {
    warnings.push(`Strong perspective foreshortening near horizon (denominator_ratio=${denomRatio.toFixed(4)}).`);
  }
  if (unit === "meters" && maxShift > WARN_PERTURBATION_SHIFT_M) {
    warnings.push(`High +/-1 px sensitivity (${maxShift.toFixed(3)} m).`);
  }
  if (
    unit === "meters" &&
    ckptEval.independent_accuracy_established &&
    ckptEval.rmse !== null &&
    ckptEval.max_error !== null &&
    (ckptEval.rmse > WARN_CHECKPOINT_RMSE_M || ckptEval.max_error > WARN_CHECKPOINT_MAX_M)
  ) {
    warnings.push(
      `Checkpoint error exceeds warning threshold (rmse=${ckptEval.rmse.toFixed(3)} m, max=${ckptEval.max_error.toFixed(3)} m).`
    );
  }

  const qualityState: HomographySolution["qualityState"] =
    warnings.length > 0
      ? "warning"
      : ckptEval.independent_accuracy_established
        ? "checkpoint_verified"
        : "unverified";

  return {
    H,
    HInv,
    method,
    calibrationState,
    unit,
    supportedPolygonPx,
    normalizedConditionNumber: normCond,
    inverseConsistencyError: invErr,
    roundTripCornerErrorPx: rtErrPx,
    minDenominatorW: minW,
    maxDenominatorW: maxW,
    denominatorRatio: denomRatio,
    perturbationMaxShift: maxShift,
    checkpointEvaluation: ckptEval,
    qualityState,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG & Correlated Monte Carlo Uncertainty Propagation
// ---------------------------------------------------------------------------

function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleNoise(rand: () => number, scale: number, dist: "uniform" | "normal"): number {
  if (dist === "uniform") {
    return (rand() * 2 - 1) * scale;
  }
  const u1 = Math.max(1e-12, rand());
  const u2 = rand();
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return z * scale;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function defaultUncertaintyConfig(partial: Partial<UncertaintyConfig> = {}): UncertaintyConfig {
  const nSamples = partial.n_samples ?? 200;
  if (!Number.isInteger(nSamples) || nSamples < 50) {
    throw new SpatialValidationError(`n_samples must be an integer >= 50, got ${nSamples}.`);
  }
  const clickErr = partial.click_error_px ?? 2.0;
  if (!Number.isFinite(clickErr) || clickErr <= 0) {
    throw new SpatialValidationError(`click_error_px must be finite > 0.`);
  }
  return {
    n_samples: nSamples,
    seed: partial.seed ?? 42,
    distribution: partial.distribution ?? "uniform",
    click_error_px: clickErr,
    dimension_uncertainty_m: partial.dimension_uncertainty_m ?? null,
    warn_rejection_rate: partial.warn_rejection_rate ?? 0.05,
    unavailable_rejection_rate: partial.unavailable_rejection_rate ?? 0.25,
    min_valid_samples: partial.min_valid_samples ?? 20,
    config_version: "1.0.0",
  };
}

function tryProjectSample(
  srcPts: Array<[number, number]>,
  dstPts: Array<[number, number]>,
  queries: ImagePoint[],
  method: string
): { points: Array<[number, number]> | null; reason: string | null } {
  try {
    if (method === "four_point") {
      validateQuadConvexAndNonCollinear(srcPts, "image");
      validateQuadConvexAndNonCollinear(dstPts, "plane");
    }
    const { H } = solveHomographyF64(srcPts, dstPts);
    const ctrlW = srcPts.map(([u, v]) => H[2][0] * u + H[2][1] * v + H[2][2]);
    const signs = ctrlW.map((w) => w > 0);
    if (!(signs.every(Boolean) || signs.every((s) => !s))) {
      return { points: null, reason: "singular_or_horizon" };
    }
    const absCtrl = ctrlW.map(Math.abs);
    const maxW = Math.max(...absCtrl);
    const minW = Math.min(...absCtrl);
    if (maxW <= 1e-12 || minW / maxW < MIN_DENOMINATOR_RATIO) {
      return { points: null, reason: "singular_or_horizon" };
    }
    const poly = srcPts.map(([u, v]) => ({ u, v }));
    const out: Array<[number, number]> = [];
    for (const q of queries) {
      if (method === "four_point" && !isPointInPolygon(q, poly)) {
        return { points: null, reason: "outside_supported_region" };
      }
      const w = H[2][0] * q.u + H[2][1] * q.v + H[2][2];
      if (!Number.isFinite(w) || Math.abs(w) <= 1e-12 || (w > 0) !== signs[0]) {
        return { points: null, reason: "singular_or_horizon" };
      }
      if (Math.abs(w) / maxW < MIN_DENOMINATOR_RATIO) {
        return { points: null, reason: "singular_or_horizon" };
      }
      const x = (H[0][0] * q.u + H[0][1] * q.v + H[0][2]) / w;
      const y = (H[1][0] * q.u + H[1][1] * q.v + H[1][2]) / w;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { points: null, reason: "non_finite" };
      }
      out.push([x, y]);
    }
    return { points: out, reason: null };
  } catch {
    return { points: null, reason: "invalid_geometry" };
  }
}

export function simulateDistanceUncertainty(
  specA: CalibratedPointSpec,
  specB: CalibratedPointSpec,
  partialCfg: Partial<UncertaintyConfig> = {}
): DistanceUncertaintyResult {
  const cfg = defaultUncertaintyConfig(partialCfg);
  const srcA: Array<[number, number]> = specA.control_correspondences.map((c) => [
    c.imagePoint.u,
    c.imagePoint.v,
  ]);
  const dstA: Array<[number, number]> = specA.control_correspondences.map((c) => [
    c.planePoint.x,
    c.planePoint.y,
  ]);
  const srcB: Array<[number, number]> = specB.control_correspondences.map((c) => [
    c.imagePoint.u,
    c.imagePoint.v,
  ]);
  const dstB: Array<[number, number]> = specB.control_correspondences.map((c) => [
    c.planePoint.x,
    c.planePoint.y,
  ]);

  const { H: Ha } = solveHomographyF64(srcA, dstA);
  const { H: Hb } = solveHomographyF64(srcB, dstB);
  const pA0 = imageToPlane(Ha, specA.image_point, "meters");
  const pB0 = imageToPlane(Hb, specB.image_point, "meters");
  const nominalDist = Math.hypot(pB0.x - pA0.x, pB0.y - pA0.y);

  const correlated = specA.calibration_id === specB.calibration_id;
  const rand = createSeededRng(cfg.seed);
  const rejectionReasons: Record<string, number> = {};
  const validDists: number[] = [];

  const reject = (reason: string) => {
    rejectionReasons[reason] = (rejectionReasons[reason] ?? 0) + 1;
  };

  for (let k = 0; k < cfg.n_samples; k++) {
    let dstAk = dstA;
    let dstBk = dstB;
    if (cfg.dimension_uncertainty_m) {
      const [dw, dl] = cfg.dimension_uncertainty_m;
      const sw = (specA.plane_width_m + sampleNoise(rand, dw, cfg.distribution)) / specA.plane_width_m;
      const sl = (specA.plane_length_m + sampleNoise(rand, dl, cfg.distribution)) / specA.plane_length_m;
      if (sw <= 0 || sl <= 0) {
        reject("invalid_dimensions");
        continue;
      }
      dstAk = dstA.map(([x, y]) => [x * sw, y * sl]);
      dstBk = dstB.map(([x, y]) => [x * sw, y * sl]);
    }

    let xa: number;
    let ya: number;
    let xb: number;
    let yb: number;

    if (correlated) {
      const srcK: Array<[number, number]> = srcA.map(([u, v]) => [
        u + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
        v + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
      ]);
      const qA: ImagePoint = {
        u: specA.image_point.u + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
        v: specA.image_point.v + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
      };
      const qB: ImagePoint = {
        u: specB.image_point.u + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
        v: specB.image_point.v + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
      };
      const res = tryProjectSample(srcK, dstAk, [qA, qB], specA.method);
      if (!res.points) {
        reject(res.reason ?? "singular_or_horizon");
        continue;
      }
      [xa, ya] = res.points[0];
      [xb, yb] = res.points[1];
    } else {
      const srcAk: Array<[number, number]> = srcA.map(([u, v]) => [
        u + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
        v + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
      ]);
      const qA: ImagePoint = {
        u: specA.image_point.u + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
        v: specA.image_point.v + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
      };
      const resA = tryProjectSample(srcAk, dstAk, [qA], specA.method);
      const srcBk: Array<[number, number]> = srcB.map(([u, v]) => [
        u + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
        v + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
      ]);
      const qB: ImagePoint = {
        u: specB.image_point.u + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
        v: specB.image_point.v + sampleNoise(rand, cfg.click_error_px, cfg.distribution),
      };
      const resB = tryProjectSample(srcBk, dstBk, [qB], specB.method);
      if (!resA.points) {
        reject(resA.reason ?? "singular_or_horizon");
        continue;
      }
      if (!resB.points) {
        reject(resB.reason ?? "singular_or_horizon");
        continue;
      }
      [xa, ya] = resA.points[0];
      [xb, yb] = resB.points[0];
    }

    const d = Math.hypot(xb - xa, yb - ya);
    if (!Number.isFinite(d)) {
      reject("non_finite");
      continue;
    }
    validDists.push(d);
  }

  const validSamples = validDists.length;
  const rejectedSamples = cfg.n_samples - validSamples;
  const rejectionRate = rejectedSamples / cfg.n_samples;
  const reliabilityState: DistanceUncertaintyResult["reliability_state"] =
    rejectionRate >= cfg.unavailable_rejection_rate || validSamples < cfg.min_valid_samples
      ? "unavailable"
      : rejectionRate >= cfg.warn_rejection_rate
        ? "warning"
        : "valid";

  let simMedian: number | null = null;
  let lower: number | null = null;
  let upper: number | null = null;
  if (reliabilityState !== "unavailable") {
    validDists.sort((a, b) => a - b);
    simMedian = percentile(validDists, 50);
    lower = percentile(validDists, 2.5);
    upper = percentile(validDists, 97.5);
  }

  const dimNote = cfg.dimension_uncertainty_m
    ? `Reference plane dimensions varied with +/-${JSON.stringify(cfg.dimension_uncertainty_m)} m (${cfg.distribution}).`
    : "Reference plane dimensions are assumed exact (no dimension uncertainty modelled).";
  const corrNote = correlated
    ? " Shared calibration control points were sampled once per draw (correlated homography)."
    : " Distinct calibrations were sampled independently (while sharing any sampled plane dimensions).";

  return {
    nominal_value: nominalDist,
    simulated_median: simMedian,
    lower_p2_5: lower,
    upper_p97_5: upper,
    total_samples: cfg.n_samples,
    valid_samples: validSamples,
    rejected_samples: rejectedSamples,
    rejection_rate: rejectionRate,
    rejection_reasons: rejectionReasons,
    seed: cfg.seed,
    error_model: {
      distribution: cfg.distribution,
      click_error_px: cfg.click_error_px,
      dimension_uncertainty_m: cfg.dimension_uncertainty_m,
      dimensions_assumed_exact: cfg.dimension_uncertainty_m === null,
      warn_rejection_rate: cfg.warn_rejection_rate,
      unavailable_rejection_rate: cfg.unavailable_rejection_rate,
      min_valid_samples: cfg.min_valid_samples,
    },
    config_version: cfg.config_version,
    reliability_state: reliabilityState,
    unit: "meters",
    correlated_shared_calibration: correlated,
    interval_disclosure: `2.5th-97.5th percentile Monte Carlo interval under ${cfg.distribution} click error (${cfg.click_error_px} px, n=${cfg.n_samples}, seed=${cfg.seed}). ${dimNote}${corrNote}`,
    limitations: [...UNMODELLED_ERROR_LIMITATIONS],
  };
}

export function axisDirectionLabel(dx: number, dy: number): string {
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const norm = ((angle % 360) + 360) % 360;
  if (norm >= 337.5 || norm < 22.5) return "+X (east)";
  if (norm < 67.5) return "+X/+Y (southeast)";
  if (norm < 112.5) return "+Y (south)";
  if (norm < 157.5) return "-X/+Y (southwest)";
  if (norm < 202.5) return "-X (west)";
  if (norm < 247.5) return "-X/-Y (northwest)";
  if (norm < 292.5) return "-Y (north)";
  return "+X/-Y (northeast)";
}
