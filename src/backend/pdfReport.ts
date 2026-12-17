/**
 * Archival Investigation Report PDF Renderer (pdf-lib).
 * Generates a clean, legible investigation report directly from verified case records
 * (photos, confirmed evidence, 2D floor plan & estimated distances,
 * people involved, key facts, vertical timeline, and open follow-ups).
 */

import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { computeNonOverlappingLabels } from "./autoSpatial.ts";

export interface ReportConfig {
  include_notes: boolean;
  include_photos: boolean;
  include_spatial: boolean;
  include_timeline: boolean;
  include_analysis: boolean;
  include_limitations_and_provenance: true;
}

export interface DossierPhotoInput {
  photo_id: string;
  ref: string;
  room: string;
  standpoint: string;
  width: number;
  height: number;
  exif_orientation: number;
  sha256: string;
  integrity_ok: boolean;
  originalPngBytes: Buffer;
  annotatedPngBytes: Buffer;
  confirmedCallouts: Array<{ ref: string; label: string; u: number; v: number }>;
}

export interface DossierEvidenceInput {
  ref: string;
  label: string;
  description: string;
  creation_source: "promoted_detection" | "manual";
  source_det_ref: string | null;
  photo_refs: string[];
  field_note_excerpt: string | null;
  coordinate_label: string;
  cropPngBytes: Buffer | null;
}

export interface DossierSpatialPlaneInput {
  plane_id: string;
  name: string;
  room: string;
  calibration_state: "metric_calibrated" | "rectified_unscaled";
  quality_state: string;
  width_m: number | null;
  length_m: number | null;
  aspect_ratio: number | null;
  unit: string;
  calibration_revision_id: string;
  checkpoint_count: number;
  checkpoint_rmse: number | null;
  condition_number: number | null;
  independent_accuracy_established: boolean;
  positions: Array<{
    position_revision_id: string;
    evidence_id: string;
    evidence_label: string;
    plane_x: number;
    plane_y: number;
    unit: string;
    off_plane_flag: boolean;
    off_plane_reason: string | null;
    uncertainty_radius_m: number | null;
  }>;
  measurements: Array<{
    measurement_id: string;
    label_a: string;
    label_b: string;
    ax: number;
    ay: number;
    bx: number;
    by: number;
    distance_m: number;
    axis_direction: string;
    ci_lower_m: number | null;
    ci_upper_m: number | null;
    reliability_state: string | null;
    mc_samples: number | null;
  }>;
}

export interface DossierNoteInput {
  ref: string;
  revision: number;
  note_type: string;
  author: string;
  created_at: string;
  text: string;
}

export interface DossierContextInput {
  context_id: string;
  category: string;
  content: string;
  source_ref: string;
  attribution: string;
}

export interface DossierEntityInput {
  canonical_name: string;
  aliases: string[];
  role: string;
  attributes: string[];
}

export interface DossierTimelineInput {
  ref: string;
  time_label: string;
  precision: string;
  start_minutes: number | null;
  end_minutes: number | null;
  description: string;
  source_ref: string | null;
  attribution: string | null;
  is_unresolved_window: boolean;
}

export interface DossierTierAInput {
  flag_id: string;
  rule: string;
  severity: string;
  title: string;
  summary: string;
  evidence_refs: string[];
  clarification_required: string;
}

export interface DossierAdvisoryInput {
  suggestion_id: string;
  type: string;
  severity: string;
  title: string;
  summary: string;
  evidence_refs: string[];
  alternative_explanation: string;
  human_verification_needed: string;
  review_status: string;
  review_comment: string | null;
  source_engine: string;
}

export interface DossierOpenQuestionInput {
  question_id: string;
  title: string;
  current_gap: string;
  recommended_step: string;
  resolved: boolean;
  resolved_initials: string | null;
  resolved_date: string | null;
}

export interface ReportRenderInput {
  case_id: string;
  title: string;
  subtitle: string;
  case_type: string;
  description: string;
  location: string;
  incident_window_start: string | null;
  incident_window_end: string | null;
  status: string;
  investigator: string;
  report_revision_id: string;
  generated_at: string;
  source_fingerprint_sha256: string;
  config: ReportConfig;
  photos: DossierPhotoInput[];
  evidence: DossierEvidenceInput[];
  notes: DossierNoteInput[];
  confirmed_context: DossierContextInput[];
  entities?: DossierEntityInput[];
  timeline: DossierTimelineInput[];
  overlapping_timeline_pairs: Array<[string, string]>;
  spatial_planes: DossierSpatialPlaneInput[];
  tier_a_flags: DossierTierAInput[];
  advisory_findings: DossierAdvisoryInput[];
  open_questions: DossierOpenQuestionInput[];
  analysis_snapshot_id: string | null;
  analysis_is_current: boolean;
  excluded_counts: {
    unreviewed_detections: number;
    dismissed_detections: number;
    pending_extractions: number;
    rejected_extractions: number;
  };
}

// ---------------------------------------------------------------------------
// Palette & Layout Constants
// ---------------------------------------------------------------------------

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 44;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 524 pt
const TOP_START_Y = PAGE_H - 58;
const FOOTER_GUARD_Y = 66;

const C = {
  paper: rgb(1, 1, 1),
  surface: rgb(0.972, 0.969, 0.961),
  surfaceAlt: rgb(0.95, 0.946, 0.935),
  hairline: rgb(0.86, 0.85, 0.82),
  hairlineDark: rgb(0.7, 0.69, 0.66),
  ink: rgb(0.09, 0.11, 0.14),
  inkMid: rgb(0.28, 0.31, 0.36),
  inkMuted: rgb(0.45, 0.48, 0.54),
  navy: rgb(0.118, 0.227, 0.373),
  navyTint: rgb(0.938, 0.955, 0.98),
  ochre: rgb(0.573, 0.251, 0.055),
  ochreTint: rgb(0.992, 0.974, 0.935),
  sage: rgb(0.14, 0.38, 0.29),
  crimson: rgb(0.6, 0.106, 0.106),
};

function safePdfText(input: string): string {
  return String(input ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\u2014/g, " - ")
    .replace(/\u2013/g, "-")
    .replace(/\u2264/g, "<=")
    .replace(/\u2265/g, ">=")
    .replace(/\u2192/g, "->")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const cleaned = safePdfText(text);
  if (!cleaned) return [];
  const words = cleaned.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const test = cur ? `${cur} ${word}` : word;
    if (font.widthOfTextAtSize(test, size) <= maxWidth) {
      cur = test;
    } else {
      if (cur) lines.push(cur);
      if (font.widthOfTextAtSize(word, size) > maxWidth) {
        let chunk = "";
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, size) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        cur = chunk;
      } else {
        cur = word;
      }
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function formatFriendlyDate(isoOrRaw: string): string {
  const s = String(isoOrRaw ?? "").trim();
  if (!s) return "Date not recorded";
  if (s.includes("T")) {
    return `${s.slice(0, 10)} ${s.slice(11, 16)}`;
  }
  return s;
}

function formatNoteType(noteType: string): string {
  switch (noteType) {
    case "observation":
      return "Scene Observation";
    case "witness_statement":
      return "Witness Statement";
    case "scene_log":
      return "Scene Observation";
    case "general":
      return "General Note";
    default:
      return noteType.replace(/_/g, " ");
  }
}

function formatContextCategory(cat: string): string {
  switch (cat) {
    case "witness_statement":
      return "Witness Statement";
    case "observation":
      return "Observation";
    case "temporal_information":
      return "Timing";
    case "spatial_reference":
      return "Location";
    case "physical_evidence_note":
      return "Physical Item";
    case "access_and_entry":
      return "Access / Entry";
    case "uncertainty":
      return "Open Uncertainty";
    case "procedural_action":
      return "Action Taken";
    default:
      return cat.replace(/_/g, " ");
  }
}

function formatRoleLabel(role: string): string {
  return role.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

class ReportComposer {
  readonly doc: PDFDocument;
  readonly serif: PDFFont;
  readonly serifBold: PDFFont;
  readonly serifItalic: PDFFont;
  readonly sans: PDFFont;
  readonly sansBold: PDFFont;
  readonly mono: PDFFont;
  readonly monoBold: PDFFont;
  readonly pages: PDFPage[] = [];
  page!: PDFPage;
  y = TOP_START_Y;
  private imageCache = new Map<Buffer, PDFImage>();

  constructor(
    doc: PDFDocument,
    fonts: {
      serif: PDFFont;
      serifBold: PDFFont;
      serifItalic: PDFFont;
      sans: PDFFont;
      sansBold: PDFFont;
      mono: PDFFont;
      monoBold: PDFFont;
    }
  ) {
    this.doc = doc;
    this.serif = fonts.serif;
    this.serifBold = fonts.serifBold;
    this.serifItalic = fonts.serifItalic;
    this.sans = fonts.sans;
    this.sansBold = fonts.sansBold;
    this.mono = fonts.mono;
    this.monoBold = fonts.monoBold;
    this.newPage();
  }

  newPage(): PDFPage {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.pages.push(this.page);
    this.y = this.pages.length === 1 ? PAGE_H - 44 : TOP_START_Y;
    return this.page;
  }

  ensureSpace(requiredHeight: number): void {
    if (this.y - requiredHeight < FOOTER_GUARD_Y) {
      this.newPage();
    }
  }

  async embedImage(bytes: Buffer): Promise<PDFImage | null> {
    const cached = this.imageCache.get(bytes);
    if (cached) return cached;
    try {
      const isPng = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50;
      const img = isPng ? await this.doc.embedPng(bytes) : await this.doc.embedJpg(bytes);
      this.imageCache.set(bytes, img);
      return img;
    } catch {
      return null;
    }
  }

  drawRule(yPos: number, color: RGB = C.hairline, thickness = 0.75, xStart = MARGIN_X, width = CONTENT_W): void {
    this.page.drawLine({
      start: { x: xStart, y: yPos },
      end: { x: xStart + width, y: yPos },
      thickness,
      color,
    });
  }

  drawSectionHeader(kicker: string, title: string, subtitle?: string): void {
    this.ensureSpace(58);
    this.page.drawText(safePdfText(kicker.toUpperCase()), {
      x: MARGIN_X,
      y: this.y,
      size: 7.5,
      font: this.sansBold,
      color: C.navy,
    });
    this.y -= 18;
    this.page.drawText(safePdfText(title), {
      x: MARGIN_X,
      y: this.y,
      size: 16.5,
      font: this.serifBold,
      color: C.ink,
    });
    this.y -= 7;
    this.drawRule(this.y, C.ink, 1.0);
    this.y -= 12;
    if (subtitle) {
      const lines = wrapText(subtitle, this.serifItalic, 9.2, CONTENT_W);
      for (const ln of lines) {
        this.page.drawText(ln, {
          x: MARGIN_X,
          y: this.y,
          size: 9.2,
          font: this.serifItalic,
          color: C.inkMuted,
        });
        this.y -= 12;
      }
      this.y -= 4;
    }
  }

  drawParagraph(
    text: string,
    opts?: {
      x?: number;
      width?: number;
      font?: PDFFont;
      size?: number;
      color?: RGB;
      lineHeight?: number;
      gapAfter?: number;
    }
  ): void {
    const x = opts?.x ?? MARGIN_X;
    const width = opts?.width ?? CONTENT_W;
    const font = opts?.font ?? this.sans;
    const size = opts?.size ?? 9;
    const color = opts?.color ?? C.inkMid;
    const lh = opts?.lineHeight ?? size * 1.42;
    const lines = wrapText(text, font, size, width);
    for (const ln of lines) {
      this.ensureSpace(lh + 4);
      this.page.drawText(ln, { x, y: this.y, size, font, color });
      this.y -= lh;
    }
    this.y -= opts?.gapAfter ?? 5;
  }

  drawNoteCallout(text: string): void {
    const padX = 12;
    const padY = 9;
    const bodyLines = wrapText(text, this.sans, 8.4, CONTENT_W - padX * 2);
    const boxH = padY * 2 + bodyLines.length * 11.5;
    this.ensureSpace(boxH + 10);
    this.page.drawRectangle({
      x: MARGIN_X,
      y: this.y - boxH,
      width: CONTENT_W,
      height: boxH,
      color: C.surface,
      borderColor: C.hairlineDark,
      borderWidth: 0.7,
    });
    let ty = this.y - padY - 7;
    for (const ln of bodyLines) {
      this.page.drawText(ln, { x: MARGIN_X + padX, y: ty, size: 8.4, font: this.sans, color: C.inkMid });
      ty -= 11.5;
    }
    this.y -= boxH + 10;
  }
}

function drawDashedLine(
  page: PDFPage,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: RGB,
  thickness = 0.85,
  dash = 4,
  gap = 3
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-4) return;
  const ux = dx / dist;
  const uy = dy / dist;
  let d = 0;
  while (d < dist) {
    const segEnd = Math.min(dist, d + dash);
    page.drawLine({
      start: { x: x1 + ux * d, y: y1 + uy * d },
      end: { x: x1 + ux * segEnd, y: y1 + uy * segEnd },
      thickness,
      color,
    });
    d += dash + gap;
  }
}

export async function renderForensicReportPdf(
  input: ReportRenderInput
): Promise<{ pdfBytes: Buffer; pageCount: number }> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Investigation Report - ${safePdfText(input.case_id)}`);
  doc.setAuthor(safePdfText(input.investigator));
  doc.setSubject("Official Investigation Report");

  const fonts = {
    serif: await doc.embedFont(StandardFonts.TimesRoman),
    serifBold: await doc.embedFont(StandardFonts.TimesRomanBold),
    serifItalic: await doc.embedFont(StandardFonts.TimesRomanItalic),
    sans: await doc.embedFont(StandardFonts.Helvetica),
    sansBold: await doc.embedFont(StandardFonts.HelveticaBold),
    mono: await doc.embedFont(StandardFonts.Courier),
    monoBold: await doc.embedFont(StandardFonts.CourierBold),
  };

  const c = new ReportComposer(doc, fonts);
  const entities = input.entities ?? [];

  // =========================================================================
  // PAGE 1 — COVER & CASE OVERVIEW
  // =========================================================================
  c.page.drawText("INVESTIGATION REPORT", {
    x: MARGIN_X,
    y: c.y,
    size: 8,
    font: c.sansBold,
    color: C.navy,
  });
  const topMeta = `${input.case_id}  ·  ${input.status.replace(/_/g, " ").toUpperCase()}`;
  c.page.drawText(safePdfText(topMeta), {
    x: MARGIN_X + CONTENT_W - c.sansBold.widthOfTextAtSize(safePdfText(topMeta), 7.8),
    y: c.y,
    size: 7.8,
    font: c.sansBold,
    color: C.inkMuted,
  });
  c.y -= 8;
  c.drawRule(c.y, C.ink, 1.3);
  c.y -= 24;

  // Title + Case Info Columns
  const leftW = 320;
  const rightX = MARGIN_X + leftW + 18;
  const rightW = CONTENT_W - leftW - 18;
  const headerTopY = c.y;

  const titleLines = wrapText(input.title, c.serifBold, 21, leftW);
  let ly = headerTopY;
  for (const tl of titleLines) {
    c.page.drawText(tl, { x: MARGIN_X, y: ly, size: 21, font: c.serifBold, color: C.ink });
    ly -= 24;
  }
  const subText = input.subtitle || input.location || "Case Investigation File";
  for (const sl of wrapText(subText, c.serifItalic, 10.5, leftW)) {
    c.page.drawText(sl, { x: MARGIN_X, y: ly, size: 10.5, font: c.serifItalic, color: C.inkMuted });
    ly -= 14;
  }

  const metaRows: Array<[string, string]> = [
    ["Case ID", input.case_id],
    ["Report Revision", input.report_revision_id],
    ["Prepared On", formatFriendlyDate(input.generated_at)],
    ["Investigator", input.investigator],
    ["Location", input.location || "Not recorded"],
  ];
  let ry = headerTopY + 4;
  for (const [k, v] of metaRows) {
    c.page.drawText(safePdfText(k), { x: rightX, y: ry, size: 7.4, font: c.sansBold, color: C.inkMuted });
    const valLines = wrapText(v, c.sans, 8, rightW - 72);
    const valStr = valLines[0] ?? "";
    const valW = c.sans.widthOfTextAtSize(valStr, 8);
    c.page.drawText(valStr, {
      x: rightX + rightW - Math.min(valW, rightW - 72),
      y: ry,
      size: 8,
      font: c.sans,
      color: C.ink,
    });
    ry -= 6;
    c.drawRule(ry, C.hairline, 0.5, rightX, rightW);
    ry -= 11;
  }
  c.y = Math.min(ly, ry) - 10;

  // Primary Scene Photograph
  if (input.config.include_photos && input.photos.length > 0) {
    const primaryPhoto = input.photos[0];
    const img = await c.embedImage(primaryPhoto.originalPngBytes);
    if (img) {
      const boxW = CONTENT_W;
      const boxH = 225;
      c.page.drawRectangle({
        x: MARGIN_X,
        y: c.y - boxH,
        width: boxW,
        height: boxH,
        color: C.surface,
        borderColor: C.hairline,
        borderWidth: 0.75,
      });
      const scale = Math.min((boxW - 8) / img.width, (boxH - 8) / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      c.page.drawImage(img, {
        x: MARGIN_X + (boxW - dw) / 2,
        y: c.y - boxH + (boxH - dh) / 2,
        width: dw,
        height: dh,
      });
      c.y -= boxH + 12;
      const cleanRoom = primaryPhoto.room.replace(/_/g, " ");
      const cap = `Primary Scene Photograph · ${cleanRoom} · ${primaryPhoto.standpoint}`;
      c.drawParagraph(cap, { font: c.serifItalic, size: 8.6, color: C.inkMuted, gapAfter: 10 });
    }
  } else {
    c.drawNoteCallout("No scene photographs have been added to this case yet.");
  }

  // Summary & Incident Window
  c.drawRule(c.y, C.hairline, 0.75);
  c.y -= 14;
  c.page.drawText("CASE SUMMARY", { x: MARGIN_X, y: c.y, size: 7.5, font: c.sansBold, color: C.navy });
  const timeHdr =
    input.incident_window_start && input.incident_window_end
      ? "INCIDENT TIMEFRAME"
      : "INCIDENT REPORT TIME";
  c.page.drawText(timeHdr, { x: MARGIN_X + 340, y: c.y, size: 7.5, font: c.sansBold, color: C.navy });
  c.y -= 13;

  const descLines = wrapText(input.description || "No summary recorded.", c.sans, 9, 320);
  let dyL = c.y;
  for (const dl of descLines.slice(0, 6)) {
    c.page.drawText(dl, { x: MARGIN_X, y: dyL, size: 9, font: c.sans, color: C.inkMid });
    dyL -= 12.5;
  }

  let dyR = c.y;
  const winStr =
    input.incident_window_start && input.incident_window_end
      ? `${input.incident_window_start} to ${input.incident_window_end}`
      : input.incident_window_start
        ? `${input.incident_window_start}`
        : "Not yet established";
  for (const wl of wrapText(winStr, c.sansBold, 8.6, CONTENT_W - 340)) {
    c.page.drawText(wl, { x: MARGIN_X + 340, y: dyR, size: 8.6, font: c.sansBold, color: C.ink });
    dyR -= 12;
  }
  dyR -= 3;
  const countsLine = `${input.photos.length} photo(s) · ${input.evidence.length} exhibit(s) · ${input.spatial_planes.length} floor plan(s)`;
  for (const cl of wrapText(countsLine, c.sans, 8.2, CONTENT_W - 340)) {
    c.page.drawText(cl, { x: MARGIN_X + 340, y: dyR, size: 8.2, font: c.sans, color: C.inkMuted });
    dyR -= 11.5;
  }

  c.y = Math.min(dyL, dyR) - 12;

  // 4 Key Metrics
  c.drawRule(c.y, C.hairline, 0.75);
  c.y -= 28;
  const unresolvedCount = input.open_questions.filter((q) => !q.resolved).length;
  const kpis: Array<{ value: string; label: string; sub: string; color: RGB }> = [
    { value: String(input.evidence.length), label: "Confirmed Evidence", sub: "Approved exhibits", color: C.navy },
    { value: String(entities.length), label: "People Involved", sub: "From case records", color: C.ink },
    { value: String(input.timeline.length), label: "Timeline Events", sub: "Chronological entries", color: C.ink },
    { value: String(unresolvedCount), label: "Open Follow-ups", sub: "Remaining items", color: unresolvedCount > 0 ? C.ochre : C.sage },
  ];
  const colW = CONTENT_W / 4;
  kpis.forEach((k, i) => {
    const kx = MARGIN_X + i * colW;
    if (i > 0) {
      c.page.drawLine({ start: { x: kx - 8, y: c.y + 18 }, end: { x: kx - 8, y: c.y - 24 }, thickness: 0.6, color: C.hairline });
    }
    c.page.drawText(k.value, { x: kx, y: c.y, size: 22, font: c.serifBold, color: k.color });
    c.page.drawText(safePdfText(k.label), { x: kx, y: c.y - 13, size: 8.2, font: c.sansBold, color: C.ink });
    c.page.drawText(safePdfText(k.sub), { x: kx, y: c.y - 23, size: 7.4, font: c.sans, color: C.inkMuted });
  });
  c.y -= 36;

  c.drawNoteCallout(
    "This report compiles only investigator-approved evidence, saved floor plans, key facts, and timeline entries recorded in the case file."
  );

  // =========================================================================
  // SECTION 01 — SCENE PHOTOGRAPHS & CONFIRMED EVIDENCE
  // =========================================================================
  if ((input.config.include_photos && input.photos.length > 0) || input.evidence.length > 0) {
    c.newPage();
    c.drawSectionHeader(
      "Section 01 · Scene Record",
      "Scene Photographs & Confirmed Evidence",
      "Original scene views alongside confirmed physical items cataloged by the investigator."
    );

    if (input.config.include_photos && input.photos.length > 0) {
      for (let idx = 0; idx < input.photos.length; idx++) {
        const ph = input.photos[idx];
        c.ensureSpace(220);

        const cleanRoom = ph.room.replace(/_/g, " ");
        c.page.drawText(safePdfText(`Photo ${idx + 1} — ${cleanRoom}`), {
          x: MARGIN_X,
          y: c.y,
          size: 11,
          font: c.serifBold,
          color: C.ink,
        });
        c.y -= 13;

        const pairW = (CONTENT_W - 14) / 2;
        const pairH = 158;
        const origImg = await c.embedImage(ph.originalPngBytes);
        const annImg = await c.embedImage(ph.annotatedPngBytes);

        const drawPlateFrame = (img: PDFImage | null, fx: number, caption: string, accent: RGB) => {
          c.page.drawText(safePdfText(caption.toUpperCase()), { x: fx, y: c.y, size: 7, font: c.sansBold, color: accent });
          c.page.drawRectangle({
            x: fx,
            y: c.y - 6 - pairH,
            width: pairW,
            height: pairH,
            color: C.surface,
            borderColor: C.hairline,
            borderWidth: 0.75,
          });
          if (img) {
            const s = Math.min((pairW - 6) / img.width, (pairH - 6) / img.height);
            const dw = img.width * s;
            const dh = img.height * s;
            c.page.drawImage(img, {
              x: fx + (pairW - dw) / 2,
              y: c.y - 6 - pairH + (pairH - dh) / 2,
              width: dw,
              height: dh,
            });
          }
        };

        drawPlateFrame(origImg, MARGIN_X, "Original Photograph", C.ink);
        drawPlateFrame(annImg, MARGIN_X + pairW + 14, "Marked Confirmed Evidence", C.navy);
        c.y -= pairH + 17;

        const calloutText =
          ph.confirmedCallouts.length > 0
            ? `Confirmed items in photo: ${ph.confirmedCallouts.map((co) => co.label).join(", ")}`
            : "No confirmed items marked in this photograph.";
        c.drawParagraph(`Viewpoint: ${ph.standpoint}`, { font: c.sans, size: 8.2, color: C.inkMuted, gapAfter: 2 });
        c.drawParagraph(calloutText, { font: c.sans, size: 8.2, color: C.inkMid, gapAfter: 14 });
      }
    }

    if (input.evidence.length > 0) {
      c.ensureSpace(75);
      c.page.drawText("CONFIRMED EVIDENCE CATALOG", {
        x: MARGIN_X,
        y: c.y,
        size: 7.8,
        font: c.sansBold,
        color: C.navy,
      });
      c.y -= 7;
      c.drawRule(c.y, C.ink, 0.8);
      c.y -= 12;

      for (let i = 0; i < input.evidence.length; i++) {
        const ev = input.evidence[i];
        const descLines = wrapText(ev.description, c.sans, 8.4, CONTENT_W - 88);
        const cardH = Math.max(58, 34 + descLines.length * 11);
        c.ensureSpace(cardH + 8);

        c.page.drawRectangle({
          x: MARGIN_X,
          y: c.y - cardH,
          width: CONTENT_W,
          height: cardH,
          color: C.paper,
          borderColor: C.hairline,
          borderWidth: 0.7,
        });

        const thumbX = MARGIN_X + 8;
        const thumbY = c.y - cardH + 7;
        const thumbSize = cardH - 14;
        c.page.drawRectangle({
          x: thumbX,
          y: thumbY,
          width: thumbSize,
          height: thumbSize,
          color: C.surface,
          borderColor: C.hairline,
          borderWidth: 0.6,
        });

        const cropImg = ev.cropPngBytes ? await c.embedImage(ev.cropPngBytes) : null;
        if (cropImg) {
          const s = Math.min((thumbSize - 4) / cropImg.width, (thumbSize - 4) / cropImg.height);
          const dw = cropImg.width * s;
          const dh = cropImg.height * s;
          c.page.drawImage(cropImg, {
            x: thumbX + (thumbSize - dw) / 2,
            y: thumbY + (thumbSize - dh) / 2,
            width: dw,
            height: dh,
          });
        } else {
          c.page.drawText("ITEM", {
            x: thumbX + thumbSize / 2 - 10,
            y: thumbY + thumbSize / 2 - 3,
            size: 7.2,
            font: c.sansBold,
            color: C.inkMuted,
          });
        }

        const textX = thumbX + thumbSize + 12;
        c.page.drawText(safePdfText(`${i + 1}. ${ev.label}`), {
          x: textX,
          y: c.y - 14,
          size: 9.6,
          font: c.sansBold,
          color: C.ink,
        });
        const locLabel = ev.coordinate_label.replace(/OFF-PLANE.*/i, "Elevated / Wall");
        const locW = c.sans.widthOfTextAtSize(safePdfText(locLabel), 7.6);
        c.page.drawText(safePdfText(locLabel), {
          x: MARGIN_X + CONTENT_W - 10 - Math.min(locW, 180),
          y: c.y - 14,
          size: 7.6,
          font: c.sans,
          color: C.navy,
        });

        let ey = c.y - 26;
        for (const dl of descLines) {
          c.page.drawText(dl, { x: textX, y: ey, size: 8.4, font: c.sans, color: C.inkMid });
          ey -= 11;
        }
        c.y -= cardH + 7;
      }
    }
  }

  // =========================================================================
  // SECTION 02 — 2D FLOOR PLAN & ESTIMATED DISTANCES
  // =========================================================================
  if (input.config.include_spatial && input.spatial_planes.length > 0) {
    c.newPage();
    c.drawSectionHeader(
      "Section 02 · Scene Layout",
      "2D Floor Plan & Estimated Distances",
      "Proportional floor view showing mapped evidence locations and estimated distances."
    );

    for (const plane of input.spatial_planes) {
      c.ensureSpace(355);
      const isMetric = plane.calibration_state === "metric_calibrated" && plane.width_m !== null && plane.length_m !== null;
      const pw = isMetric ? plane.width_m! : plane.aspect_ratio ?? 1.333;
      const pl = isMetric ? plane.length_m! : 1.0;

      c.page.drawText(safePdfText(plane.name), {
        x: MARGIN_X,
        y: c.y,
        size: 11.5,
        font: c.serifBold,
        color: C.ink,
      });
      const dimBadge = isMetric ? `${pw.toFixed(2)} m x ${pl.toFixed(2)} m` : "Relative Scale";
      c.page.drawText(safePdfText(dimBadge), {
        x: MARGIN_X + CONTENT_W - c.sansBold.widthOfTextAtSize(safePdfText(dimBadge), 8),
        y: c.y + 1,
        size: 8,
        font: c.sansBold,
        color: C.navy,
      });
      c.y -= 14;

      // Full-width centered 2D Floor Plan matching SpatialMapView.tsx UI
      const mapBoxH = 315;
      const mapBoxY = c.y - mapBoxH;
      c.page.drawRectangle({
        x: MARGIN_X,
        y: mapBoxY,
        width: CONTENT_W,
        height: mapBoxH,
        color: C.paper,
        borderColor: C.hairlineDark,
        borderWidth: 0.75,
      });

      const padLeft = 48;
      const padRight = 32;
      const padTop = 30;
      const padBottom = 42;
      const availW = CONTENT_W - padLeft - padRight;
      const availH = mapBoxH - padTop - padBottom;
      const scale = Math.min(availW / Math.max(pw, 0.1), availH / Math.max(pl, 0.1));
      const drawW = pw * scale;
      const drawH = pl * scale;
      const originX = MARGIN_X + padLeft + (availW - drawW) / 2;
      const originY = mapBoxY + padBottom + (availH - drawH) / 2;

      const toPdfX = (x: number) => originX + x * scale;
      const toPdfY = (y: number) => originY + (pl - y) * scale;

      const gridMajor = rgb(0.875, 0.863, 0.831); // #DFDCD4
      const gridMinor = rgb(0.937, 0.925, 0.894); // #EFECE4
      const floorFill = rgb(0.98, 0.976, 0.965); // #FAF9F6

      // Floor frame matching UI
      c.page.drawRectangle({
        x: originX,
        y: originY,
        width: drawW,
        height: drawH,
        color: floorFill,
        borderColor: C.ink,
        borderWidth: 1.4,
      });

      // Coordinate gridlines & meter tick labels (top and left, matching Floor Plan UI)
      const step = isMetric ? 0.5 : 0.25;
      for (let idx = 1; idx < (isMetric ? Math.floor(pw * 2) + 1 : 4); idx++) {
        const gx = isMetric ? idx * 0.5 : (pw / 4) * idx;
        if (gx <= 0.01 || gx >= pw - 0.01) continue;
        const px = toPdfX(gx);
        const major = !isMetric || idx % 2 === 0;
        c.page.drawLine({
          start: { x: px, y: originY },
          end: { x: px, y: originY + drawH },
          thickness: major ? 0.7 : 0.45,
          color: major ? gridMajor : gridMinor,
        });
        if (isMetric && major) {
          const tick = `${gx.toFixed(1)}m`;
          const tw = c.mono.widthOfTextAtSize(tick, 7.2);
          c.page.drawText(tick, {
            x: px - tw / 2,
            y: originY + drawH + 5,
            size: 7.2,
            font: c.mono,
            color: C.inkMuted,
          });
        }
      }
      for (let idx = 1; idx < (isMetric ? Math.floor(pl * 2) + 1 : 4); idx++) {
        const gy = isMetric ? idx * 0.5 : (pl / 4) * idx;
        if (gy <= 0.01 || gy >= pl - 0.01) continue;
        const py = toPdfY(gy);
        const major = !isMetric || idx % 2 === 0;
        c.page.drawLine({
          start: { x: originX, y: py },
          end: { x: originX + drawW, y: py },
          thickness: major ? 0.7 : 0.45,
          color: major ? gridMajor : gridMinor,
        });
        if (isMetric && major) {
          const tick = `${gy.toFixed(1)}m`;
          const tw = c.mono.widthOfTextAtSize(tick, 7.2);
          c.page.drawText(tick, {
            x: Math.max(MARGIN_X + 6, originX - tw - 6),
            y: py - 2.5,
            size: 7.2,
            font: c.mono,
            color: C.inkMuted,
          });
        }
      }

      const seenMeasPairs = new Set<string>();
      const uniqueMeasurements = plane.measurements.filter((meas) => {
        const pairKey = [meas.label_a, meas.label_b].sort().join("|");
        if (seenMeasPairs.has(pairKey)) return false;
        seenMeasPairs.add(pairKey);
        return true;
      });
      const onPlanePositions = plane.positions.filter((pos) => !pos.off_plane_flag);

      // Draw dashed measurement lines first so pills & dots layer cleanly on top
      for (const meas of uniqueMeasurements) {
        drawDashedLine(
          c.page,
          toPdfX(meas.ax),
          toPdfY(meas.ay),
          toPdfX(meas.bx),
          toPdfY(meas.by),
          C.navy,
          1.0,
          4,
          3
        );
      }

      // Collision-free placement for distance pills along measurement segments
      const placedRects: Array<{ x: number; y: number; w: number; h: number }> = [];
      const dotObstacles = onPlanePositions.map((pos) => ({
        x: toPdfX(pos.plane_x),
        y: toPdfY(pos.plane_y),
      }));
      const rectsOverlap = (
        ax: number,
        ay: number,
        aw: number,
        ah: number,
        bx: number,
        by: number,
        bw: number,
        bh: number,
        pad = 4
      ) =>
        ax - pad < bx + bw + pad &&
        ax + aw + pad > bx - pad &&
        ay - pad < by + bh + pad &&
        ay + ah + pad > by - pad;

      if (isMetric) {
        for (const meas of uniqueMeasurements) {
          const x1 = toPdfX(meas.ax);
          const y1 = toPdfY(meas.ay);
          const x2 = toPdfX(meas.bx);
          const y2 = toPdfY(meas.by);
          const tag = `${meas.distance_m.toFixed(2)} m`;
          const tw = c.monoBold.widthOfTextAtSize(tag, 7.2) + 10;
          const th = 14;
          const dx = x2 - x1;
          const dy = y2 - y1;
          const len = Math.max(1, Math.hypot(dx, dy));
          const nx = -dy / len;
          const ny = dx / len;

          const tCands = [0.5, 0.36, 0.64, 0.25, 0.75, 0.5];
          const nOffsets = [0, 14, -14, 24, -24, 34, -34];
          let chosenX = (x1 + x2) / 2 - tw / 2;
          let chosenY = (y1 + y2) / 2 - th / 2;
          let bestPenalty = Infinity;

          for (const t of tCands) {
            for (const off of nOffsets) {
              const cx = x1 + dx * t + nx * off - tw / 2;
              const cy = y1 + dy * t + ny * off - th / 2;
              const clampedX = Math.max(MARGIN_X + 8, Math.min(MARGIN_X + CONTENT_W - tw - 8, cx));
              const clampedY = Math.max(mapBoxY + padBottom - 8, Math.min(mapBoxY + mapBoxH - th - 10, cy));
              let penalty = Math.abs(t - 0.5) * 18 + Math.abs(off) * 0.45;
              for (const pr of placedRects) {
                if (rectsOverlap(clampedX, clampedY, tw, th, pr.x, pr.y, pr.w, pr.h, 3)) {
                  penalty += 140;
                }
              }
              for (const dot of dotObstacles) {
                if (
                  dot.x >= clampedX - 11 &&
                  dot.x <= clampedX + tw + 11 &&
                  dot.y >= clampedY - 11 &&
                  dot.y <= clampedY + th + 11
                ) {
                  penalty += 150;
                }
              }
              if (penalty < bestPenalty) {
                bestPenalty = penalty;
                chosenX = clampedX;
                chosenY = clampedY;
                if (penalty < 1) break;
              }
            }
            if (bestPenalty < 1) break;
          }

          placedRects.push({ x: chosenX, y: chosenY, w: tw, h: th });
          c.page.drawRectangle({
            x: chosenX,
            y: chosenY,
            width: tw,
            height: th,
            color: C.paper,
            borderColor: C.navy,
            borderWidth: 0.7,
          });
          c.page.drawText(tag, {
            x: chosenX + 5,
            y: chosenY + 4.2,
            size: 7.2,
            font: c.monoBold,
            color: C.navy,
          });
        }
      }

      // Draw solid crimson exhibit markers matching SpatialMapView.tsx
      for (const pos of onPlanePositions) {
        const px = toPdfX(pos.plane_x);
        const py = toPdfY(pos.plane_y);
        c.page.drawCircle({
          x: px,
          y: py,
          size: 4.5,
          color: C.crimson,
          borderColor: C.paper,
          borderWidth: 1.4,
        });
      }

      // Non-overlapping two-line callout cards across full diagram width matching UI
      const calloutCards = onPlanePositions.map((pos) => {
        const px = toPdfX(pos.plane_x);
        const py = toPdfY(pos.plane_y);
        const tag = pos.evidence_id.replace("evidence.", "");
        const trimmedLabel =
          pos.evidence_label.length > 26
            ? `${pos.evidence_label.slice(0, 24)}...`
            : pos.evidence_label;
        const titleLine = safePdfText(`${tag} · ${trimmedLabel}`);
        const subLine = isMetric ? `(${pos.plane_x.toFixed(2)}, ${pos.plane_y.toFixed(2)} m)` : "On floor";
        const boxW = Math.max(
          86,
          Math.max(
            c.monoBold.widthOfTextAtSize(titleLine, 7.6),
            c.mono.widthOfTextAtSize(subLine, 6.9)
          ) + 12
        );
        return { pos, px, py, titleLine, subLine, boxW, boxH: 23 };
      });

      const placedCallouts: Array<{
        card: (typeof calloutCards)[number];
        bx: number;
        by: number;
      }> = [];

      const boxMinX = MARGIN_X + 10;
      const boxMaxX = MARGIN_X + CONTENT_W - 10;
      const boxMinY = mapBoxY + padBottom - 4;
      const boxMaxY = mapBoxY + mapBoxH - 12;

      for (const card of calloutCards) {
        const { px, py, boxW, boxH } = card;
        const candidates: Array<[number, number]> = [
          [px + 12, py - boxH / 2], // right
          [originX - boxW - 34, py - boxH / 2], // clear of left Y-axis ticks
          [px - boxW / 2, py + 12], // top (PDF Y up)
          [px - boxW / 2, py - boxH - 12], // bottom
          [px + 16, py + 12], // top-right
          [originX - boxW - 34, py + 14], // left-up clear of ticks
          [px + 16, py - boxH - 12], // bottom-right
          [originX - boxW - 34, py - boxH - 14], // left-down clear of ticks
          [px - boxW - 14, py - boxH / 2], // left fallback
          [originX + drawW + 14, py - boxH / 2], // margin right of room
          [originX + drawW + 14, py + 18],
          [originX - boxW - 34, py + 24],
        ];

        let bestX = Math.max(boxMinX, Math.min(boxMaxX - boxW, candidates[0][0]));
        let bestY = Math.max(boxMinY, Math.min(boxMaxY - boxH, candidates[0][1]));
        let bestScore = Infinity;

        for (let idx = 0; idx < candidates.length; idx++) {
          const cx = Math.max(boxMinX, Math.min(boxMaxX - boxW, candidates[idx][0]));
          const cy = Math.max(boxMinY, Math.min(boxMaxY - boxH, candidates[idx][1]));
          let score = idx * 1.8;

          // Keep left Y-axis metric ticks [originX - 30, originX + 2] legible
          if (rectsOverlap(cx, cy, boxW, boxH, originX - 30, originY, 32, drawH, 2)) {
            score += 95;
          }
          for (const prev of placedCallouts) {
            if (rectsOverlap(cx, cy, boxW, boxH, prev.bx, prev.by, prev.card.boxW, prev.card.boxH, 4)) {
              score += 200;
            }
          }
          for (const pr of placedRects) {
            if (rectsOverlap(cx, cy, boxW, boxH, pr.x, pr.y, pr.w, pr.h, 3)) {
              score += 90;
            }
          }
          for (const dot of dotObstacles) {
            if (dot.x >= cx - 7 && dot.x <= cx + boxW + 7 && dot.y >= cy - 7 && dot.y <= cy + boxH + 7) {
              score += 65;
            }
          }
          if (score < bestScore) {
            bestScore = score;
            bestX = cx;
            bestY = cy;
            if (score < 5) break;
          }
        }

        placedCallouts.push({ card, bx: bestX, by: bestY });
        placedRects.push({ x: bestX, y: bestY, w: boxW, h: boxH });
      }

      for (const { card, bx, by } of placedCallouts) {
        const cx = bx + card.boxW / 2;
        const cy = by + card.boxH / 2;
        if (Math.hypot(cx - card.px, cy - card.py) > 20) {
          drawDashedLine(c.page, card.px, card.py, cx, cy, C.inkMuted, 0.75, 2, 2);
        }
        c.page.drawRectangle({
          x: bx,
          y: by,
          width: card.boxW,
          height: card.boxH,
          color: C.paper,
          borderColor: C.hairlineDark,
          borderWidth: 0.75,
          opacity: 0.96,
        });
        c.page.drawText(card.titleLine, {
          x: bx + 6,
          y: by + 13.5,
          size: 7.6,
          font: c.monoBold,
          color: C.ink,
        });
        c.page.drawText(card.subLine, {
          x: bx + 6,
          y: by + 4.5,
          size: 6.9,
          font: c.mono,
          color: C.inkMuted,
        });
      }

      // Scale bar bottom-left + room dimensions bottom-right (matching Floor Plan UI)
      if (isMetric) {
        const barMeters = pw >= 2.0 ? 1.0 : 0.5;
        const barPx = Math.min(barMeters * scale, 130);
        const bx = MARGIN_X + 26;
        const by = mapBoxY + 22;
        c.page.drawLine({ start: { x: bx, y: by }, end: { x: bx + barPx, y: by }, thickness: 1.8, color: C.ink });
        c.page.drawLine({ start: { x: bx, y: by - 3.5 }, end: { x: bx, y: by + 3.5 }, thickness: 1.2, color: C.ink });
        c.page.drawLine({ start: { x: bx + barPx, y: by - 3.5 }, end: { x: bx + barPx, y: by + 3.5 }, thickness: 1.2, color: C.ink });
        c.page.drawText("0 m", { x: bx - 1, y: by - 11, size: 7.2, font: c.mono, color: C.inkMuted });
        const endLbl = `${(barPx / scale).toFixed(2)} m`;
        c.page.drawText(endLbl, {
          x: bx + barPx - c.mono.widthOfTextAtSize(endLbl, 7.2) / 2,
          y: by - 11,
          size: 7.2,
          font: c.mono,
          color: C.ink,
        });
        const dimFooter = `${pw.toFixed(2)} m x ${pl.toFixed(2)} m`;
        c.page.drawText(dimFooter, {
          x: MARGIN_X + CONTENT_W - 22 - c.mono.widthOfTextAtSize(dimFooter, 7.4),
          y: by - 11,
          size: 7.4,
          font: c.mono,
          color: C.inkMuted,
        });
      }

      c.y = mapBoxY - 14;

      // Side-by-side readable tables: Mapped Items (left) | Estimated Distances (right)
      c.ensureSpace(100);
      const tblW = (CONTENT_W - 16) / 2;
      const tblTopY = c.y;

      c.page.drawText("MAPPED ITEM LOCATIONS", { x: MARGIN_X, y: tblTopY, size: 7.5, font: c.sansBold, color: C.navy });
      c.drawRule(tblTopY - 5, C.ink, 0.8, MARGIN_X, tblW);
      let ltY = tblTopY - 17;
      if (plane.positions.length === 0) {
        c.page.drawText("No items mapped on this floor plan.", { x: MARGIN_X, y: ltY, size: 8, font: c.sans, color: C.inkMuted });
        ltY -= 14;
      } else {
        for (const p of plane.positions) {
          const coordText = p.off_plane_flag
            ? "Elevated / Off Floor"
            : `(${p.plane_x.toFixed(2)}, ${p.plane_y.toFixed(2)}) ${isMetric ? "m" : "rel"}`;
          c.page.drawText(safePdfText(p.evidence_label), { x: MARGIN_X, y: ltY, size: 8, font: c.sansBold, color: C.ink });
          c.page.drawText(safePdfText(coordText), {
            x: MARGIN_X + tblW - c.sans.widthOfTextAtSize(safePdfText(coordText), 7.6),
            y: ltY,
            size: 7.6,
            font: c.sans,
            color: p.off_plane_flag ? C.ochre : C.navy,
          });
          ltY -= 5;
          c.drawRule(ltY, C.hairline, 0.45, MARGIN_X, tblW);
          ltY -= 12;
        }
      }

      const rtX = MARGIN_X + tblW + 16;
      c.page.drawText("ESTIMATED DISTANCES", { x: rtX, y: tblTopY, size: 7.5, font: c.sansBold, color: C.navy });
      c.drawRule(tblTopY - 5, C.ink, 0.8, rtX, tblW);
      let rtY = tblTopY - 17;
      const evById = new Map(plane.positions.map((p) => [p.evidence_id.replace("evidence.", ""), p.evidence_label]));
      if (!isMetric) {
        c.page.drawText("Enter room dimensions to estimate distances.", { x: rtX, y: rtY, size: 8, font: c.sans, color: C.inkMuted });
        rtY -= 14;
      } else if (uniqueMeasurements.length === 0) {
        c.page.drawText("At least two mapped items needed for distances.", { x: rtX, y: rtY, size: 8, font: c.sans, color: C.inkMuted });
        rtY -= 14;
      } else {
        for (const m of uniqueMeasurements) {
          const nameA = evById.get(m.label_a) ?? m.label_a;
          const nameB = evById.get(m.label_b) ?? m.label_b;
          c.page.drawText(safePdfText(`${nameA} <-> ${nameB}`), { x: rtX, y: rtY, size: 7.8, font: c.sansBold, color: C.ink });
          const distStr = `${m.distance_m.toFixed(2)} m`;
          c.page.drawText(distStr, {
            x: rtX + tblW - c.sansBold.widthOfTextAtSize(distStr, 7.8),
            y: rtY,
            size: 7.8,
            font: c.sansBold,
            color: C.navy,
          });
          rtY -= 10;
          c.page.drawText(safePdfText(`Direction: ${m.axis_direction}`), { x: rtX, y: rtY, size: 7.2, font: c.sans, color: C.inkMuted });
          rtY -= 5;
          c.drawRule(rtY, C.hairline, 0.45, rtX, tblW);
          rtY -= 12;
        }
      }

      c.y = Math.min(ltY, rtY) - 12;
    }
  }

  // =========================================================================
  // SECTION 03 — PEOPLE INVOLVED & KEY FACTS
  // =========================================================================
  c.newPage();
  c.drawSectionHeader(
    "Section 03 · People & Facts",
    "People Involved & Key Facts",
    "Individuals identified in case records alongside verified key facts and witness statements."
  );

  if (entities.length > 0) {
    c.page.drawText("PEOPLE INVOLVED", { x: MARGIN_X, y: c.y, size: 7.8, font: c.sansBold, color: C.navy });
    c.y -= 7;
    c.drawRule(c.y, C.ink, 0.8);
    c.y -= 13;
    for (const ent of entities) {
      const detail = [
        formatRoleLabel(ent.role),
        ent.aliases.length > 0 ? `Also referred to as: ${ent.aliases.join(", ")}` : "",
        ent.attributes.length > 0 ? ent.attributes.join("; ") : "",
      ]
        .filter(Boolean)
        .join(" · ");
      c.ensureSpace(26);
      c.page.drawCircle({
        x: MARGIN_X + 5,
        y: c.y + 3,
        size: 1.9,
        color: C.navy,
      });
      c.page.drawText(safePdfText(ent.canonical_name), { x: MARGIN_X + 14, y: c.y, size: 9.2, font: c.sansBold, color: C.ink });
      c.y -= 11;
      if (detail) {
        c.drawParagraph(detail, { x: MARGIN_X + 14, width: CONTENT_W - 14, font: c.sans, size: 8, color: C.inkMuted, gapAfter: 5 });
      }
    }
    c.y -= 6;
  }

  if (input.config.include_notes) {
    c.ensureSpace(40);
    c.page.drawText("KEY FACTS & STATEMENTS", { x: MARGIN_X, y: c.y, size: 7.8, font: c.sansBold, color: C.navy });
    c.y -= 7;
    c.drawRule(c.y, C.ink, 0.8);
    c.y -= 13;

    if (input.confirmed_context.length === 0) {
      c.drawParagraph("No key facts or witness statements recorded.", { color: C.inkMuted, gapAfter: 8 });
    } else {
      for (const ctx of input.confirmed_context) {
        c.ensureSpace(32);
        c.page.drawCircle({
          x: MARGIN_X + 5,
          y: c.y + 2.8,
          size: 1.9,
          color: C.navy,
        });
        c.page.drawText(safePdfText(`${formatContextCategory(ctx.category)} · ${ctx.attribution}`), {
          x: MARGIN_X + 14,
          y: c.y,
          size: 8,
          font: c.sansBold,
          color: C.navy,
        });
        c.y -= 11;
        c.drawParagraph(ctx.content, {
          x: MARGIN_X + 14,
          width: CONTENT_W - 14,
          font: c.sans,
          size: 8.5,
          color: C.inkMid,
          gapAfter: 6,
        });
      }
    }
  }

  // =========================================================================
  // SECTION 04 — TIMELINE, OPEN FOLLOW-UPS & SIGN-OFF
  // =========================================================================
  c.newPage();
  c.drawSectionHeader(
    "Section 04 · Chronology & Next Steps",
    "Chronological Timeline & Open Follow-ups",
    "Ordered sequence of known events alongside remaining questions and investigator sign-off."
  );

  c.page.drawText("CHRONOLOGICAL SEQUENCE", { x: MARGIN_X, y: c.y, size: 7.8, font: c.sansBold, color: C.navy });
  c.y -= 7;
  c.drawRule(c.y, C.ink, 0.8);
  c.y -= 14;

  if (!input.config.include_timeline || input.timeline.length === 0) {
    c.drawParagraph("No timeline events have been recorded yet.", { color: C.inkMuted, gapAfter: 12 });
  } else {
    const spineX = MARGIN_X + 106;
    for (let idx = 0; idx < input.timeline.length; idx++) {
      const ev = input.timeline[idx];
      const descLines = wrapText(ev.description, c.sans, 8.6, CONTENT_W - 122);
      const itemH = Math.max(28, descLines.length * 11.5 + 16);
      c.ensureSpace(itemH + 8);

      // Left timestamp label
      const timeColor = ev.precision === "exact" ? C.navy : C.ochre;
      for (const tl of wrapText(ev.time_label, c.sansBold, 8.2, 94).slice(0, 2)) {
        c.page.drawText(tl, { x: MARGIN_X, y: c.y, size: 8.2, font: c.sansBold, color: timeColor });
      }
      c.page.drawText(safePdfText(ev.precision === "exact" ? "Exact" : ev.precision === "interval" ? "Window" : "Approximate"), {
        x: MARGIN_X,
        y: c.y - 10,
        size: 7.1,
        font: c.sans,
        color: C.inkMuted,
      });

      // Vertical spine connector + dot
      if (idx < input.timeline.length - 1) {
        c.page.drawLine({
          start: { x: spineX, y: c.y + 1 },
          end: { x: spineX, y: c.y - itemH + 4 },
          thickness: 0.9,
          color: C.hairlineDark,
        });
      }
      c.page.drawCircle({
        x: spineX,
        y: c.y + 2,
        size: 3.4,
        color: ev.precision === "exact" ? C.navy : C.paper,
        borderColor: ev.precision === "exact" ? C.navy : C.ochre,
        borderWidth: 1.1,
      });

      // Right description + attribution
      let ty = c.y + 1;
      for (const dl of descLines) {
        c.page.drawText(dl, { x: spineX + 14, y: ty, size: 8.6, font: c.sans, color: C.ink });
        ty -= 11.5;
      }
      if (ev.attribution) {
        c.page.drawText(safePdfText(`Source: ${ev.attribution}`), {
          x: spineX + 14,
          y: ty,
          size: 7.4,
          font: c.sans,
          color: C.inkMuted,
        });
      }
      c.y -= itemH + 6;
    }
  }

  // Open Follow-ups
  c.y -= 8;
  c.ensureSpace(70);
  c.page.drawText("OPEN FOLLOW-UPS & CHECKLIST", { x: MARGIN_X, y: c.y, size: 7.8, font: c.sansBold, color: C.navy });
  c.y -= 7;
  c.drawRule(c.y, C.ink, 0.8);
  c.y -= 13;

  if (input.open_questions.length === 0) {
    c.drawParagraph("No open follow-up items recorded.", { color: C.inkMuted, gapAfter: 12 });
  } else {
    for (const uq of input.open_questions) {
      const gapLines = wrapText(uq.current_gap, c.sans, 8.2, CONTENT_W - 110);
      const stepLines = wrapText(`Next step: ${uq.recommended_step}`, c.sans, 8, CONTENT_W - 110);
      const rowH = Math.max(44, 20 + (gapLines.length + stepLines.length) * 10.8);
      c.ensureSpace(rowH + 8);

      c.page.drawRectangle({
        x: MARGIN_X,
        y: c.y - rowH,
        width: CONTENT_W,
        height: rowH,
        color: C.surface,
        borderColor: C.hairline,
        borderWidth: 0.7,
      });

      const statusLabel = uq.resolved ? "RESOLVED" : "OPEN";
      c.page.drawText(statusLabel, {
        x: MARGIN_X + CONTENT_W - 76,
        y: c.y - 14,
        size: 7.5,
        font: c.sansBold,
        color: uq.resolved ? C.sage : C.ochre,
      });

      c.page.drawText(safePdfText(uq.title), { x: MARGIN_X + 10, y: c.y - 14, size: 8.8, font: c.sansBold, color: C.ink });
      let qy = c.y - 26;
      for (const gl of gapLines) {
        c.page.drawText(gl, { x: MARGIN_X + 10, y: qy, size: 8.2, font: c.sans, color: C.inkMid });
        qy -= 10.8;
      }
      for (const sl of stepLines) {
        c.page.drawText(sl, { x: MARGIN_X + 10, y: qy, size: 8, font: c.serifItalic, color: C.navy });
        qy -= 10.8;
      }
      c.y -= rowH + 7;
    }
  }

  // Investigator Sign-off Box
  c.y -= 10;
  c.ensureSpace(64);
  const sigH = 56;
  c.page.drawRectangle({
    x: MARGIN_X,
    y: c.y - sigH,
    width: CONTENT_W,
    height: sigH,
    color: C.surface,
    borderColor: C.hairlineDark,
    borderWidth: 0.75,
  });
  c.page.drawText("INVESTIGATOR SIGN-OFF", { x: MARGIN_X + 12, y: c.y - 15, size: 7.5, font: c.sansBold, color: C.navy });
  c.page.drawText(`Lead Investigator: ${safePdfText(input.investigator)}`, {
    x: MARGIN_X + 12,
    y: c.y - 36,
    size: 8.4,
    font: c.sansBold,
    color: C.ink,
  });
  c.page.drawText("Signature: _______________________   Date: _____________", {
    x: MARGIN_X + 225,
    y: c.y - 36,
    size: 8.2,
    font: c.sans,
    color: C.inkMuted,
  });

  // =========================================================================
  // RUNNING HEADERS & FOOTERS
  // =========================================================================
  const totalPages = c.pages.length;
  c.pages.forEach((p, idx) => {
    const pageNum = idx + 1;
    if (pageNum > 1) {
      const hdrLeft = `${safePdfText(input.case_id)}  ·  ${safePdfText(input.title).slice(0, 56)}`;
      const hdrRight = `${safePdfText(input.report_revision_id)}`;
      p.drawText(hdrLeft, { x: MARGIN_X, y: PAGE_H - 28, size: 7.4, font: c.sans, color: C.inkMuted });
      p.drawText(hdrRight, {
        x: MARGIN_X + CONTENT_W - c.sans.widthOfTextAtSize(hdrRight, 7.4),
        y: PAGE_H - 28,
        size: 7.4,
        font: c.sans,
        color: C.inkMuted,
      });
      p.drawLine({ start: { x: MARGIN_X, y: PAGE_H - 34 }, end: { x: MARGIN_X + CONTENT_W, y: PAGE_H - 34 }, thickness: 0.5, color: C.hairline });
    }

    p.drawLine({ start: { x: MARGIN_X, y: 44 }, end: { x: MARGIN_X + CONTENT_W, y: 44 }, thickness: 0.5, color: C.hairline });
    const footerLeft = `Investigation Report  ·  ${safePdfText(input.case_id)}`;
    const footerRight = `Page ${pageNum} of ${totalPages}`;
    p.drawText(footerLeft, { x: MARGIN_X, y: 31, size: 7.4, font: c.sans, color: C.inkMuted });
    p.drawText(footerRight, {
      x: MARGIN_X + CONTENT_W - c.sans.widthOfTextAtSize(footerRight, 7.4),
      y: 31,
      size: 7.4,
      font: c.sans,
      color: C.inkMuted,
    });
  });

  const saved = await doc.save();
  return { pdfBytes: Buffer.from(saved), pageCount: totalPages };
}
