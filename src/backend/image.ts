/**
 * Zero-native-addon PNG encoding, image dimension inspection, bilinear perspective
 * warping/rectification, annotated overlay rendering, exhibit cropping, and
 * realistic synthetic crime-scene plates matching Module 2/3/6 contracts.
 */

import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { matInv3, solveHomographyF64, type Matrix3x3 } from "./math.ts";

// ---------------------------------------------------------------------------
// Pure Node.js PNG Encoder (RGB & RGBA) using built-in zlib
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = data.length;
  const out = Buffer.allocUnsafe(12 + len);
  out.writeUInt32BE(len, 0);
  out.write(type, 4, 4, "ascii");
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + len));
  out.writeUInt32BE(crc, 8 + len);
  return out;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function encodePngRgb(rgb: Uint8Array, width: number, height: number): Buffer {
  const stride = width * 3;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function encodeJpegRgb(rgb: Uint8Array, width: number, height: number, quality = 88): Buffer {
  const rgba = Buffer.allocUnsafe(width * height * 4);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    rgba[j] = rgb[i];
    rgba[j + 1] = rgb[i + 1];
    rgba[j + 2] = rgb[i + 2];
    rgba[j + 3] = 255;
  }
  const encoded = jpeg.encode({ data: rgba, width, height }, quality);
  return Buffer.from(encoded.data);
}

export function encodeMaskRgbaPng(
  mask: Uint8Array,
  width: number,
  height: number,
  rgba: [number, number, number, number]
): Buffer {
  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  const [r, g, b, a] = rgba;
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    const maskRow = y * width;
    for (let x = 0; x < width; x++) {
      const off = rowStart + 1 + x * 4;
      if (mask[maskRow + x]) {
        raw[off] = r;
        raw[off + 1] = g;
        raw[off + 2] = b;
        raw[off + 3] = a;
      } else {
        raw[off] = 0;
        raw[off + 1] = 0;
        raw[off + 2] = 0;
        raw[off + 3] = 0;
      }
    }
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Inspect PNG or JPEG byte headers without native dependencies to validate uploads.
 */
export function inspectUploadedImage(bytes: Buffer): {
  mime: "image/png" | "image/jpeg";
  width: number;
  height: number;
  exifOrientation: number;
} {
  if (bytes.length < 24) {
    throw new Error("Uploaded file is too small to be a valid PNG or JPEG photograph.");
  }
  // PNG signature
  if (bytes.subarray(0, 8).equals(PNG_SIG)) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width < 16 || height < 16 || width > 12000 || height > 12000) {
      throw new Error(`Invalid PNG dimensions (${width}x${height}).`);
    }
    return { mime: "image/png", width, height, exifOrientation: 1 };
  }
  // JPEG signature
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    let width = 0;
    let height = 0;
    let exifOrientation = 1;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      offset += 2;
      if (marker === 0xd9 || marker === 0xda) break;
      if (offset + 2 > bytes.length) break;
      const segLen = bytes.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > bytes.length) break;
      // APP1 EXIF Orientation tag 0x0112
      if (marker === 0xe1 && segLen > 16 && bytes.toString("ascii", offset + 2, offset + 6) === "Exif") {
        const tiffStart = offset + 8;
        const littleEndian = bytes.toString("ascii", tiffStart, tiffStart + 2) === "II";
        const readU16 = (pos: number) => (littleEndian ? bytes.readUInt16LE(pos) : bytes.readUInt16BE(pos));
        const readU32 = (pos: number) => (littleEndian ? bytes.readUInt32LE(pos) : bytes.readUInt32BE(pos));
        if (tiffStart + 8 <= bytes.length) {
          const ifdOffset = readU32(tiffStart + 4);
          const ifdPos = tiffStart + ifdOffset;
          if (ifdPos + 2 <= bytes.length) {
            const entries = readU16(ifdPos);
            for (let i = 0; i < entries; i++) {
              const entryPos = ifdPos + 2 + i * 12;
              if (entryPos + 12 > bytes.length) break;
              if (readU16(entryPos) === 0x0112) {
                const orient = readU16(entryPos + 8);
                if (orient >= 1 && orient <= 8) exifOrientation = orient;
                break;
              }
            }
          }
        }
      }
      // SOF0..SOF2
      if ((marker >= 0xc0 && marker <= 0xc3) && segLen >= 7) {
        height = bytes.readUInt16BE(offset + 3);
        width = bytes.readUInt16BE(offset + 5);
      }
      offset += segLen;
    }
    if (width < 16 || height < 16) {
      throw new Error("Could not parse valid JPEG dimensions from uploaded file.");
    }
    return { mime: "image/jpeg", width, height, exifOrientation };
  }
  throw new Error("Unsupported image format. Only PNG and JPEG photographs are accepted.");
}

/**
 * Applies EXIF orientation (1..8) to a tightly packed 3-channel RGB buffer so that
 * downstream rectification, annotated plates, crops, and pixel coordinates operate
 * strictly in canonical upright display coordinates.
 */
export function applyExifOrientationRgb(
  src: Uint8Array,
  width: number,
  height: number,
  orientation: number
): { rgb: Uint8Array; width: number; height: number } {
  if (!Number.isInteger(orientation) || orientation <= 1 || orientation > 8) {
    return { rgb: src, width, height };
  }
  const swap = orientation >= 5 && orientation <= 8;
  const dstW = swap ? height : width;
  const dstH = swap ? width : height;
  const dst = new Uint8Array(dstW * dstH * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let dx = x;
      let dy = y;
      switch (orientation) {
        case 2: // Mirror horizontal
          dx = width - 1 - x;
          dy = y;
          break;
        case 3: // Rotate 180
          dx = width - 1 - x;
          dy = height - 1 - y;
          break;
        case 4: // Mirror vertical
          dx = x;
          dy = height - 1 - y;
          break;
        case 5: // Transpose
          dx = y;
          dy = x;
          break;
        case 6: // Rotate 90 CW
          dx = height - 1 - y;
          dy = x;
          break;
        case 7: // Transverse
          dx = height - 1 - y;
          dy = width - 1 - x;
          break;
        case 8: // Rotate 90 CCW
          dx = y;
          dy = width - 1 - x;
          break;
      }
      const sOff = (y * width + x) * 3;
      const dOff = (dy * dstW + dx) * 3;
      dst[dOff] = src[sOff];
      dst[dOff + 1] = src[sOff + 1];
      dst[dOff + 2] = src[sOff + 2];
    }
  }
  return { rgb: dst, width: dstW, height: dstH };
}

/**
 * Decodes real uploaded PNG or JPEG bytes into canonical EXIF-normalized RGB pixels.
 * Enables authentic planar orthorectification, confirmed overlay plates, and exhibit crops
 * for real camera photographs without native binary addons.
 */
export function decodeImageToCanonicalRgb(
  bytes: Buffer,
  mime: "image/png" | "image/jpeg",
  exifOrientation = 1
): { rgb: Uint8Array; width: number; height: number } {
  if (bytes.length > 20 * 1024 * 1024) {
    throw new Error("Uploaded photograph exceeds the 20 MB server decode safety limit.");
  }

  let rgba: Uint8Array;
  let width: number;
  let height: number;

  if (mime === "image/png") {
    const decoded = PNG.sync.read(bytes);
    width = decoded.width;
    height = decoded.height;
    rgba = decoded.data;
  } else {
    const decoded = jpeg.decode(bytes, {
      useTArray: true,
      maxMemoryUsageInMB: 128,
      maxResolutionInMP: 25,
    });
    width = decoded.width;
    height = decoded.height;
    rgba = decoded.data;
  }

  if (width < 16 || height < 16 || width > 4096 || height > 4096) {
    throw new Error(`Decoded image dimensions (${width}x${height}) exceed supported canonical processing bounds (16–4096 px).`);
  }

  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }

  return applyExifOrientationRgb(rgb, width, height, exifOrientation);
}

// ---------------------------------------------------------------------------
// Bilinear Perspective Warp & Planar Rectification
// ---------------------------------------------------------------------------

export function warpPerspectiveRgb(
  srcRgb: Uint8Array,
  srcW: number,
  srcH: number,
  H_srcToDst: Matrix3x3,
  dstW: number,
  dstH: number,
  borderRgb: [number, number, number] = [242, 240, 235]
): Uint8Array {
  const H_dstToSrc = matInv3(H_srcToDst);
  const out = new Uint8Array(dstW * dstH * 3);
  const [br, bg, bb] = borderRgb;

  const m00 = H_dstToSrc[0][0];
  const m01 = H_dstToSrc[0][1];
  const m02 = H_dstToSrc[0][2];
  const m10 = H_dstToSrc[1][0];
  const m11 = H_dstToSrc[1][1];
  const m12 = H_dstToSrc[1][2];
  const m20 = H_dstToSrc[2][0];
  const m21 = H_dstToSrc[2][1];
  const m22 = H_dstToSrc[2][2];

  for (let y = 0; y < dstH; y++) {
    const rowOff = y * dstW * 3;
    const baseU = m01 * y + m02;
    const baseV = m11 * y + m12;
    const baseW = m21 * y + m22;
    for (let x = 0; x < dstW; x++) {
      const dstIdx = rowOff + x * 3;
      const w = m20 * x + baseW;
      if (Math.abs(w) <= 1e-12) {
        out[dstIdx] = br;
        out[dstIdx + 1] = bg;
        out[dstIdx + 2] = bb;
        continue;
      }
      const su = (m00 * x + baseU) / w;
      const sv = (m10 * x + baseV) / w;
      if (su < 0 || sv < 0 || su > srcW - 1 || sv > srcH - 1) {
        out[dstIdx] = br;
        out[dstIdx + 1] = bg;
        out[dstIdx + 2] = bb;
        continue;
      }
      const x0 = Math.floor(su);
      const y0 = Math.floor(sv);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const y1 = Math.min(srcH - 1, y0 + 1);
      const fx = su - x0;
      const fy = sv - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 3;
      const i10 = (y0 * srcW + x1) * 3;
      const i01 = (y1 * srcW + x0) * 3;
      const i11 = (y1 * srcW + x1) * 3;

      out[dstIdx] = Math.round(
        srcRgb[i00] * w00 + srcRgb[i10] * w10 + srcRgb[i01] * w01 + srcRgb[i11] * w11
      );
      out[dstIdx + 1] = Math.round(
        srcRgb[i00 + 1] * w00 + srcRgb[i10 + 1] * w10 + srcRgb[i01 + 1] * w01 + srcRgb[i11 + 1] * w11
      );
      out[dstIdx + 2] = Math.round(
        srcRgb[i00 + 2] * w00 + srcRgb[i10 + 2] * w10 + srcRgb[i01 + 2] * w01 + srcRgb[i11 + 2] * w11
      );
    }
  }
  return out;
}

export interface RectificationResult {
  rgb: Uint8Array;
  pngBytes: Buffer;
  outputWidth: number;
  outputHeight: number;
  effectivePixelsPerUnit: number;
  unit: string;
}

export function rectifyPlanarImage(
  srcRgb: Uint8Array,
  srcW: number,
  srcH: number,
  H_imgToPlane: Matrix3x3,
  planeWidth: number,
  planeLength: number,
  unit = "meters",
  pixelsPerUnit = 100.0
): RectificationResult {
  const maxDim = 1600;
  let effectivePpu = Math.max(10, pixelsPerUnit);
  let outW = Math.max(16, Math.round(planeWidth * effectivePpu));
  let outH = Math.max(16, Math.round(planeLength * effectivePpu));
  if (outW > maxDim || outH > maxDim) {
    const scale = Math.min(maxDim / outW, maxDim / outH);
    effectivePpu *= scale;
    outW = Math.max(16, Math.round(planeWidth * effectivePpu));
    outH = Math.max(16, Math.round(planeLength * effectivePpu));
  }

  const H_imgToRect: Matrix3x3 = [
    [H_imgToPlane[0][0] * effectivePpu, H_imgToPlane[0][1] * effectivePpu, H_imgToPlane[0][2] * effectivePpu],
    [H_imgToPlane[1][0] * effectivePpu, H_imgToPlane[1][1] * effectivePpu, H_imgToPlane[1][2] * effectivePpu],
    [H_imgToPlane[2][0], H_imgToPlane[2][1], H_imgToPlane[2][2]],
  ];

  const rgb = warpPerspectiveRgb(srcRgb, srcW, srcH, H_imgToRect, outW, outH, [242, 240, 235]);
  const pngBytes = encodePngRgb(rgb, outW, outH);
  return {
    rgb,
    pngBytes,
    outputWidth: outW,
    outputHeight: outH,
    effectivePixelsPerUnit: effectivePpu,
    unit,
  };
}

// ---------------------------------------------------------------------------
// Separate Annotated Reproduction & Exhibit Crop Rendering (Never Mutates Originals)
// ---------------------------------------------------------------------------

function strokeRectRgb(
  rgb: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: [number, number, number],
  thickness = 2
): void {
  fillRectRgb(rgb, w, h, x0, y0, x1, y0 + thickness, color);
  fillRectRgb(rgb, w, h, x0, y1 - thickness, x1, y1, color);
  fillRectRgb(rgb, w, h, x0, y0, x0 + thickness, y1, color);
  fillRectRgb(rgb, w, h, x1 - thickness, y0, x1, y1, color);
}

function drawCircleRgb(
  rgb: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number,
  color: [number, number, number],
  fill = true
): void {
  const x0 = Math.max(0, Math.floor(cx - r - 1));
  const x1 = Math.min(w - 1, Math.ceil(cx + r + 1));
  const y0 = Math.max(0, Math.floor(cy - r - 1));
  const y1 = Math.min(h - 1, Math.ceil(cy + r + 1));
  const r2 = r * r;
  const innerR2 = Math.max(0, (r - 1.8) * (r - 1.8));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (fill ? d2 <= r2 : d2 <= r2 && d2 >= innerR2) {
        const idx = (y * w + x) * 3;
        rgb[idx] = color[0];
        rgb[idx + 1] = color[1];
        rgb[idx + 2] = color[2];
      }
    }
  }
}

export function renderAnnotatedPlatePng(
  originalRgb: Uint8Array,
  width: number,
  height: number,
  items: Array<{
    bbox_xyxy: [number, number, number, number];
    anchor_uv: [number, number];
    disposition: "confirmed" | "unreviewed" | "dismissed";
    mask?: Uint8Array | null;
  }>,
  onlyConfirmed = true
): Buffer {
  // Always work on a clean copy — never mutate originalRgb
  const copy = new Uint8Array(originalRgb);
  const maxDim = Math.max(width, height);
  const baseStroke = Math.max(2, Math.min(3, Math.round(maxDim / 420)));

  for (const item of items) {
    if (onlyConfirmed && item.disposition !== "confirmed") continue;
    const color: [number, number, number] =
      item.disposition === "confirmed"
        ? [14, 165, 233] // High-contrast sky blue for confirmed evidence
        : item.disposition === "unreviewed"
          ? [245, 158, 11] // Clear vivid amber for pending items
          : [130, 136, 145]; // Dismissed slate gray
    const [x1, y1, x2, y2] = item.bbox_xyxy;
    const bw = Math.max(1, x2 - x1);
    const bh = Math.max(1, y2 - y1);

    // Translucent mask tint for quick visual separation
    if (item.mask && item.mask.length === width * height) {
      const alpha = item.disposition === "confirmed" ? 0.2 : 0.14;
      for (let y = Math.max(0, y1); y <= Math.min(height - 1, y2); y++) {
        for (let x = Math.max(0, x1); x <= Math.min(width - 1, x2); x++) {
          if (item.mask[y * width + x]) {
            const idx = (y * width + x) * 3;
            copy[idx] = Math.round(copy[idx] * (1 - alpha) + color[0] * alpha);
            copy[idx + 1] = Math.round(copy[idx + 1] * (1 - alpha) + color[1] * alpha);
            copy[idx + 2] = Math.round(copy[idx + 2] * (1 - alpha) + color[2] * alpha);
          }
        }
      }
    }

    // Refined box thickness matching Floor Plan source photo; keep tiny item boxes extra lean
    const strokeT = Math.min(bw, bh) < 42 ? 2 : baseStroke;
    const halo = 1;
    strokeRectRgb(
      copy,
      width,
      height,
      x1 - halo,
      y1 - halo,
      x2 + halo,
      y2 + halo,
      [255, 255, 255],
      strokeT + halo * 2
    );
    strokeRectRgb(copy, width, height, x1, y1, x2, y2, color, strokeT);

    // Small, clean anchor dot with 1px white outline so small objects remain unobstructed
    const anchorR = Math.min(bw, bh) < 42 ? 2.5 : 3.5;
    drawCircleRgb(copy, width, height, item.anchor_uv[0], item.anchor_uv[1], anchorR + 1.2, [255, 255, 255], true);
    drawCircleRgb(copy, width, height, item.anchor_uv[0], item.anchor_uv[1], anchorR, color, true);
  }
  return encodePngRgb(copy, width, height);
}

export function cropExhibitPng(
  originalRgb: Uint8Array,
  width: number,
  height: number,
  bbox: [number, number, number, number],
  padding = 24
): Buffer {
  const x0 = Math.max(0, Math.floor(bbox[0] - padding));
  const y0 = Math.max(0, Math.floor(bbox[1] - padding));
  const x1 = Math.min(width, Math.ceil(bbox[2] + padding));
  const y1 = Math.min(height, Math.ceil(bbox[3] + padding));
  const cw = Math.max(16, x1 - x0);
  const ch = Math.max(16, y1 - y0);
  const out = new Uint8Array(cw * ch * 3);
  for (let y = 0; y < ch; y++) {
    const sy = Math.min(height - 1, y0 + y);
    const srcOff = (sy * width + x0) * 3;
    const dstOff = y * cw * 3;
    out.set(originalRgb.subarray(srcOff, srcOff + cw * 3), dstOff);
  }
  return encodePngRgb(out, cw, ch);
}

// ---------------------------------------------------------------------------
// Architectural Synthetic Crime Scene Generator (matches Module 3 geometry)
// ---------------------------------------------------------------------------

export interface SyntheticDetection {
  det_id: string;
  evidence_ref: string;
  label: string;
  bbox_xyxy: [number, number, number, number];
  anchor_uv: [number, number];
  true_plane_xy: [number, number];
  mask: Uint8Array;
}

export interface SyntheticScene {
  scene_id: string;
  width: number;
  height: number;
  exif_orientation: number;
  rgb: Uint8Array;
  pngBytes: Buffer;
  sha256: string;
  plane_width_m: number;
  plane_length_m: number;
  corners_uv: Array<[number, number]>;
  detections: Record<string, SyntheticDetection>;
}

function fillRectRgb(
  rgb: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: [number, number, number]
): void {
  const cx0 = Math.max(0, Math.min(w - 1, Math.round(x0)));
  const cy0 = Math.max(0, Math.min(h - 1, Math.round(y0)));
  const cx1 = Math.max(0, Math.min(w, Math.round(x1)));
  const cy1 = Math.max(0, Math.min(h, Math.round(y1)));
  const [r, g, b] = color;
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      const idx = (y * w + x) * 3;
      rgb[idx] = r;
      rgb[idx + 1] = g;
      rgb[idx + 2] = b;
    }
  }
}

function blendRectRgb(
  rgb: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: [number, number, number],
  alpha: number
): void {
  const cx0 = Math.max(0, Math.min(w - 1, Math.round(x0)));
  const cy0 = Math.max(0, Math.min(h - 1, Math.round(y0)));
  const cx1 = Math.max(0, Math.min(w, Math.round(x1)));
  const cy1 = Math.max(0, Math.min(h, Math.round(y1)));
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      const idx = (y * w + x) * 3;
      rgb[idx] = Math.round(rgb[idx] * (1 - alpha) + color[0] * alpha);
      rgb[idx + 1] = Math.round(rgb[idx + 1] * (1 - alpha) + color[1] * alpha);
      rgb[idx + 2] = Math.round(rgb[idx + 2] * (1 - alpha) + color[2] * alpha);
    }
  }
}

export function buildSyntheticDemoScene(
  exifOrientation = 1,
  sceneId?: string,
  variant: "primary" | "side" = "primary"
): SyntheticScene {
  if (!Number.isInteger(exifOrientation) || exifOrientation < 1 || exifOrientation > 8) {
    throw new Error(`exif_orientation must be an integer in 1..8, got ${exifOrientation}`);
  }

  const planeW = 4.0;
  const planeL = 3.0;
  const cardW = 400;
  const cardH = 300;
  const card = new Uint8Array(cardW * cardH * 3);

  // Warm archival oak/stone floor texture with subtle directional lighting gradient
  for (let y = 0; y < cardH; y++) {
    const shade = 1 - (y / cardH) * 0.08;
    const plankBand = Math.floor(y / 25) % 2 === 0 ? 1.0 : 0.965;
    for (let x = 0; x < cardW; x++) {
      const grain = ((x * 13 + y * 7) % 11) - 5;
      const idx = (y * cardW + x) * 3;
      card[idx] = Math.min(255, Math.max(0, Math.round(212 * shade * plankBand + grain * 0.4)));
      card[idx + 1] = Math.min(255, Math.max(0, Math.round(201 * shade * plankBand + grain * 0.35)));
      card[idx + 2] = Math.min(255, Math.max(0, Math.round(184 * shade * plankBand + grain * 0.3)));
    }
  }

  // Subtle 0.5m forensic reference tile seams
  for (let gx = 0; gx < cardW; gx += 50) {
    blendRectRgb(card, cardW, cardH, gx, 0, gx + 1, cardH, [120, 112, 100], 0.35);
  }
  for (let gy = 0; gy < cardH; gy += 50) {
    blendRectRgb(card, cardW, cardH, 0, gy, cardW, gy + 1, [120, 112, 100], 0.35);
  }

  // Architectural room features on the floor plane: doorway threshold (top-left) & study rug (center-right)
  fillRectRgb(card, cardW, cardH, 16, 0, 96, 12, [92, 74, 58]); // Study doorway sill
  blendRectRgb(card, cardW, cardH, 220, 110, 385, 275, [156, 146, 132], 0.45); // Woven study rug
  strokeRectRgb(card, cardW, cardH, 224, 114, 381, 271, [125, 115, 102], 2);

  // Study desk footprint shadow along right/top edge
  blendRectRgb(card, cardW, cardH, 270, 8, 392, 68, [72, 62, 52], 0.55);

  // Crisp forensic corner calibration targets (TL, TR, BR, BL) — clean archival crosshairs
  const drawFiducial = (cx: number, cy: number, accent: [number, number, number]) => {
    fillRectRgb(card, cardW, cardH, cx - 10, cy - 10, cx + 10, cy + 10, [248, 247, 244]);
    strokeRectRgb(card, cardW, cardH, cx - 10, cy - 10, cx + 10, cy + 10, [30, 41, 59], 2);
    fillRectRgb(card, cardW, cardH, cx - 10, cy - 10, cx, cy, accent);
    fillRectRgb(card, cardW, cardH, cx, cy, cx + 10, cy + 10, accent);
  };
  drawFiducial(12, 12, [153, 27, 27]); // TL
  drawFiducial(388, 12, [30, 58, 95]); // TR
  drawFiducial(388, 288, [30, 58, 95]); // BR
  drawFiducial(12, 288, [146, 64, 14]); // BL

  // Subtle reddish stain sample near study doorway (E3 manual swab area)
  drawCircleRgb(card, cardW, cardH, 82, 46, 7, [128, 36, 36], true);
  drawCircleRgb(card, cardW, cardH, 92, 52, 3, [120, 32, 32], true);

  const cardCorners: Array<[number, number]> = [
    [0, 0],
    [400, 0],
    [400, 300],
    [0, 300],
  ];
  const imgCorners: Array<[number, number]> =
    variant === "primary"
      ? [
          [135, 95],
          [505, 115],
          [565, 415],
          [85, 385],
        ]
      : [
          [155, 110],
          [520, 90],
          [545, 395],
          [95, 410],
        ];

  const { H: H_cardToImg } = solveHomographyF64(cardCorners, imgCorners);
  // Warm slate architectural studio walls surrounding the floor quadrilateral
  const displayRgb = warpPerspectiveRgb(card, cardW, cardH, H_cardToImg, 640, 480, [52, 58, 68]);

  // Subtle upper wall gradient + baseboard molding above the plane horizon
  for (let y = 0; y < 95; y++) {
    const shade = 1 - (y / 95) * 0.14;
    for (let x = 0; x < 640; x++) {
      const idx = (y * 640 + x) * 3;
      if (displayRgb[idx] === 52 && displayRgb[idx + 1] === 58 && displayRgb[idx + 2] === 68) {
        displayRgb[idx] = Math.round(78 * shade);
        displayRgb[idx + 1] = Math.round(83 * shade);
        displayRgb[idx + 2] = Math.round(92 * shade);
      }
    }
  }

  const planeCornersM: Array<[number, number]> = [
    [0, 0],
    [planeW, 0],
    [planeW, planeL],
    [0, planeL],
  ];
  const { H: H_planeToImg } = solveHomographyF64(planeCornersM, imgCorners);

  const projMToUv = (xm: number, ym: number): [number, number] => {
    const w = H_planeToImg[2][0] * xm + H_planeToImg[2][1] * ym + H_planeToImg[2][2];
    const u = (H_planeToImg[0][0] * xm + H_planeToImg[0][1] * ym + H_planeToImg[0][2]) / w;
    const v = (H_planeToImg[1][0] * xm + H_planeToImg[1][1] * ym + H_planeToImg[1][2]) / w;
    return [u, v];
  };

  const evSpecs: Array<{
    det_id: string;
    ev_ref: string;
    label: string;
    xy: [number, number];
    kind: "knife" | "wallet";
  }> = [
    { det_id: "d1", ev_ref: "evidence.E1", label: "Folding Knife", xy: [1.2, 1.0], kind: "knife" },
    { det_id: "d2", ev_ref: "evidence.E2", label: "Leather Wallet", xy: [3.0, 2.2], kind: "wallet" },
  ];

  const detections: Record<string, SyntheticDetection> = {};
  for (const spec of evSpecs) {
    const [uc, vc] = projMToUv(spec.xy[0], spec.xy[1]);
    const x1 = Math.max(0, Math.round(uc - 18));
    const y1 = Math.max(0, Math.round(vc - 26));
    const x2 = Math.min(639, Math.round(uc + 18));
    const y2 = Math.min(479, Math.round(vc));

    // Soft contact drop shadow
    blendRectRgb(displayRgb, 640, 480, x1 + 2, y2 - 4, x2 + 4, y2 + 3, [20, 22, 26], 0.35);

    if (spec.kind === "knife") {
      // Folding knife: brushed steel blade + dark anodized handle + small yellow forensic tent card
      fillRectRgb(displayRgb, 640, 480, x1 + 2, y1 + 12, x1 + 20, y1 + 20, [52, 58, 66]); // handle
      fillRectRgb(displayRgb, 640, 480, x1 + 20, y1 + 13, x2 - 1, y1 + 18, [196, 203, 212]); // steel blade
      fillRectRgb(displayRgb, 640, 480, x1 + 20, y1 + 13, x2 - 2, y1 + 15, [230, 234, 240]); // blade highlight
      // Forensic yellow evidence tent marker beside object
      fillRectRgb(displayRgb, 640, 480, x1 + 4, y1 + 1, x1 + 15, y1 + 10, [217, 173, 44]);
      strokeRectRgb(displayRgb, 640, 480, x1 + 4, y1 + 1, x1 + 15, y1 + 10, [85, 65, 16], 1);
    } else {
      // Dark brown stitched leather wallet + yellow evidence tent marker
      fillRectRgb(displayRgb, 640, 480, x1 + 3, y1 + 9, x2 - 2, y2 - 1, [76, 48, 34]);
      strokeRectRgb(displayRgb, 640, 480, x1 + 5, y1 + 11, x2 - 4, y2 - 3, [118, 80, 56], 1);
      fillRectRgb(displayRgb, 640, 480, x2 - 14, y1 + 1, x2 - 3, y1 + 10, [217, 173, 44]);
      strokeRectRgb(displayRgb, 640, 480, x2 - 14, y1 + 1, x2 - 3, y1 + 10, [85, 65, 16], 1);
    }

    const mask = new Uint8Array(640 * 480);
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        mask[y * 640 + x] = 1;
      }
    }
    detections[spec.det_id] = {
      det_id: spec.det_id,
      evidence_ref: spec.ev_ref,
      label: spec.label,
      bbox_xyxy: [x1, y1, x2, y2],
      anchor_uv: [uc, vc],
      true_plane_xy: spec.xy,
      mask,
    };
  }

  // Subtle decoy object in lower-right foreground (for unreviewed candidate D003)
  blendRectRgb(displayRgb, 640, 480, 486, 392, 534, 416, [98, 92, 86], 0.85);
  strokeRectRgb(displayRgb, 640, 480, 486, 392, 534, 416, [66, 60, 56], 1);

  const pngBytes = encodePngRgb(displayRgb, 640, 480);
  const sha256 = createHash("sha256").update(pngBytes).digest("hex");
  const sid = sceneId ?? `demo_exif${exifOrientation}_${sha256.slice(0, 8)}`;

  return {
    scene_id: sid,
    width: 640,
    height: 480,
    exif_orientation: exifOrientation,
    rgb: displayRgb,
    pngBytes,
    sha256,
    plane_width_m: planeW,
    plane_length_m: planeL,
    corners_uv: imgCorners,
    detections,
  };
}
