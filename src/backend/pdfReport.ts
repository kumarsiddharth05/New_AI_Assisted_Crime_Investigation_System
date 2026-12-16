/**
 * Module 6 — Archival Forensic Investigation Dossier PDF Renderer (pdf-lib).
 * Translates the visual intelligence of /pdf/*.png into a deterministic, zero-LLM
 * vector PDF generator with strict evidentiary separation, proportional 2D CAD-style
 * vector floorplans, side-by-side original/annotated plates, cropped exhibit profiles,
 * visual chronology diagrams, segregated 06A/06B analysis, verification ledger,
 * SHA-256 technical provenance, and guaranteed zero footer collisions.
 */

import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { computeNonOverlappingLabels } from "./autoSpatial.ts";

export interface ReportConfig {
  include_notes: boolean;
  include_photos: boolean;
  include_spatial: boolean;
  include_timeline: boolean;
  include_analysis: boolean;
  include_limitations_and_provenance: true; // Locked mandatory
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
// Archival Palette & Typography Constants
// ---------------------------------------------------------------------------

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 44;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 524 pt
const TOP_START_Y = PAGE_H - 58;
const FOOTER_GUARD_Y = 66; // Strictly prevents ANY text or box from colliding with footer

const C = {
  paper: rgb(1, 1, 1),
  surface: rgb(0.968, 0.965, 0.955),
  surfaceAlt: rgb(0.945, 0.942, 0.93),
  hairline: rgb(0.84, 0.83, 0.8),
  hairlineDark: rgb(0.68, 0.67, 0.64),
  ink: rgb(0.1, 0.12, 0.16),
  inkMid: rgb(0.28, 0.31, 0.36),
  inkMuted: rgb(0.45, 0.48, 0.53),
  navy: rgb(0.118, 0.227, 0.373),
  navyTint: rgb(0.94, 0.958, 0.98),
  crimson: rgb(0.6, 0.106, 0.106),
  crimsonTint: rgb(0.992, 0.953, 0.953),
  crimsonBorder: rgb(0.86, 0.68, 0.68),
  ochre: rgb(0.573, 0.251, 0.055),
  ochreTint: rgb(0.992, 0.974, 0.932),
  ochreBorder: rgb(0.87, 0.77, 0.56),
  sage: rgb(0.086, 0.396, 0.204),
};

function safePdfText(input: string): string {
  return String(input ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\u2014/g, " - ")
    .replace(/\u2013/g, "-")
    .replace(/\u2264/g, "<=")
    .replace(/\u2265/g, ">=")
    .replace(/\u03C3/g, "sigma")
    .replace(/\u25A0/g, "[Confirmed]")
    .replace(/\u25B2/g, "[!]")
    .replace(/\u25C7/g, "[Advisory]")
    .replace(/\u25CB/g, "[Open]")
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
        // Break long tokens (like SHA-256 digests) cleanly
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

class DossierComposer {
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

  drawSectionHeader(numLabel: string, title: string, subtitle?: string): void {
    this.ensureSpace(58);
    this.page.drawText(safePdfText(numLabel.toUpperCase()), {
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

  drawCalloutBox(params: {
    kicker: string;
    body: string;
    bg: RGB;
    border: RGB;
    accent: RGB;
  }): void {
    const padX = 12;
    const padY = 9;
    const bodyLines = wrapText(params.body, this.sans, 8.3, CONTENT_W - padX * 2);
    const boxH = padY * 2 + 12 + bodyLines.length * 11.5;
    this.ensureSpace(boxH + 10);

    this.page.drawRectangle({
      x: MARGIN_X,
      y: this.y - boxH,
      width: CONTENT_W,
      height: boxH,
      color: params.bg,
      borderColor: params.border,
      borderWidth: 0.75,
    });

    let ty = this.y - padY - 7;
    this.page.drawText(safePdfText(params.kicker.toUpperCase()), {
      x: MARGIN_X + padX,
      y: ty,
      size: 7.4,
      font: this.sansBold,
      color: params.accent,
    });
    ty -= 12;
    for (const ln of bodyLines) {
      this.page.drawText(ln, {
        x: MARGIN_X + padX,
        y: ty,
        size: 8.3,
        font: this.sans,
        color: C.inkMid,
      });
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
  doc.setTitle(`Forensic Investigation Dossier - ${safePdfText(input.case_id)} (${safePdfText(input.report_revision_id)})`);
  doc.setAuthor(safePdfText(input.investigator));
  doc.setSubject("Official Investigative Record - AI-Assisted Crime Scene Investigation System");
  doc.setCreator("Investigator Application & Module 6 Reporting Engine");

  const fonts = {
    serif: await doc.embedFont(StandardFonts.TimesRoman),
    serifBold: await doc.embedFont(StandardFonts.TimesRomanBold),
    serifItalic: await doc.embedFont(StandardFonts.TimesRomanItalic),
    sans: await doc.embedFont(StandardFonts.Helvetica),
    sansBold: await doc.embedFont(StandardFonts.HelveticaBold),
    mono: await doc.embedFont(StandardFonts.Courier),
    monoBold: await doc.embedFont(StandardFonts.CourierBold),
  };

  const c = new DossierComposer(doc, fonts);

  // =========================================================================
  // PAGE 1 — COVER PAGE & CASE MATTER (Inspired by r1-p1-cover.png)
  // =========================================================================
  c.page.drawText("FORENSIC INVESTIGATION DOSSIER  ·  OFFICIAL CASE RECORD", {
    x: MARGIN_X,
    y: c.y,
    size: 7.5,
    font: c.sansBold,
    color: C.navy,
  });
  c.page.drawText(safePdfText(`${input.report_revision_id}  ·  ${input.status.toUpperCase()}`), {
    x: MARGIN_X + CONTENT_W - c.monoBold.widthOfTextAtSize(safePdfText(`${input.report_revision_id}  ·  ${input.status.toUpperCase()}`), 7.5),
    y: c.y,
    size: 7.5,
    font: c.monoBold,
    color: C.inkMuted,
  });
  c.y -= 8;
  c.drawRule(c.y, C.ink, 1.3);
  c.y -= 22;

  // Split header: Left (Title + Subtitle) | Right (Tabular Case Metadata)
  const leftW = 316;
  const rightX = MARGIN_X + leftW + 18;
  const rightW = CONTENT_W - leftW - 18;
  const headerTopY = c.y;

  const titleLines = wrapText(input.title, c.serifBold, 21, leftW);
  let ly = headerTopY;
  for (const tl of titleLines) {
    c.page.drawText(tl, { x: MARGIN_X, y: ly, size: 21, font: c.serifBold, color: C.ink });
    ly -= 24;
  }
  const subText = input.subtitle || `${input.case_type.replace(/_/g, " ")} · ${input.location || "Primary Investigation Scene"}`;
  const subLines = wrapText(subText, c.serifItalic, 10.5, leftW);
  for (const sl of subLines) {
    c.page.drawText(sl, { x: MARGIN_X, y: ly, size: 10.5, font: c.serifItalic, color: C.inkMuted });
    ly -= 14;
  }

  // Right tabular metadata
  const metaRows: Array<[string, string]> = [
    ["Case Reference", input.case_id],
    ["Dossier Revision", input.report_revision_id],
    ["Prepared (UTC)", input.generated_at.replace("T", " ").slice(0, 19)],
    ["Lead Investigator", input.investigator],
    ["Case Status", input.status.toUpperCase()],
  ];
  let ry = headerTopY + 4;
  for (const [k, v] of metaRows) {
    c.page.drawText(safePdfText(k.toUpperCase()), {
      x: rightX,
      y: ry,
      size: 6.8,
      font: c.sansBold,
      color: C.inkMuted,
    });
    const valStr = safePdfText(v);
    const valW = c.mono.widthOfTextAtSize(valStr, 7.6);
    c.page.drawText(valStr, {
      x: rightX + rightW - Math.min(valW, rightW - 72),
      y: ry,
      size: 7.6,
      font: c.mono,
      color: C.ink,
    });
    ry -= 6;
    c.drawRule(ry, C.hairline, 0.5, rightX, rightW);
    ry -= 10;
  }

  c.y = Math.min(ly, ry) - 10;

  // Primary Scene Plate (Unmodified Original)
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
      c.y -= boxH + 11;
      const cap = `Plate 01 (Unmodified Original) · ${primaryPhoto.ref} · Room: ${primaryPhoto.room} · ${primaryPhoto.width}x${primaryPhoto.height} px · SHA-256: ${primaryPhoto.sha256.slice(0, 16)}... (${primaryPhoto.integrity_ok ? "VERIFIED" : "TAMPERED"})`;
      c.page.drawText(safePdfText(cap), {
        x: MARGIN_X,
        y: c.y,
        size: 7.4,
        font: c.mono,
        color: C.inkMuted,
      });
      c.y -= 16;
    }
  } else {
    c.drawCalloutBox({
      kicker: "Photographic Record Status",
      body: "No crime scene photographs have been ingested into this case record at the time of report generation. Photographic plates and spatial mapping sections are omitted without fabrication.",
      bg: C.surface,
      border: C.hairline,
      accent: C.inkMuted,
    });
  }

  // Matter Under Investigation + Incident Window (2-column editorial split)
  c.drawRule(c.y, C.hairline, 0.75);
  c.y -= 14;
  c.page.drawText("MATTER UNDER INVESTIGATION", {
    x: MARGIN_X,
    y: c.y,
    size: 7.5,
    font: c.sansBold,
    color: C.navy,
  });
  c.page.drawText("INCIDENT WINDOW & SCOPE", {
    x: MARGIN_X + 334,
    y: c.y,
    size: 7.5,
    font: c.sansBold,
    color: C.navy,
  });
  c.y -= 13;

  const descLines = wrapText(input.description, c.sans, 8.8, 314);
  let dyL = c.y;
  for (const dl of descLines.slice(0, 6)) {
    c.page.drawText(dl, { x: MARGIN_X, y: dyL, size: 8.8, font: c.sans, color: C.inkMid });
    dyL -= 12.5;
  }

  let dyR = c.y;
  const winStr =
    input.incident_window_start && input.incident_window_end
      ? `${input.incident_window_start}  to  ${input.incident_window_end}`
      : "Incident window not yet fully bounded";
  const winLines = wrapText(winStr, c.mono, 8.2, CONTENT_W - 334);
  for (const wl of winLines) {
    c.page.drawText(wl, { x: MARGIN_X + 334, y: dyR, size: 8.2, font: c.mono, color: C.ink });
    dyR -= 11.5;
  }
  dyR -= 4;
  const scopeNote = `Location: ${input.location || "Not recorded"} · Photos: ${input.photos.length} · Notes: ${input.notes.length} · Spatial Planes: ${input.spatial_planes.length}`;
  for (const sl of wrapText(scopeNote, c.sans, 8.1, CONTENT_W - 334)) {
    c.page.drawText(sl, { x: MARGIN_X + 334, y: dyR, size: 8.1, font: c.sans, color: C.inkMuted });
    dyR -= 11.5;
  }

  c.y = Math.min(dyL, dyR) - 10;

  // 4 Unboxed Typographic KPI Figures (Exact r1-p1-cover.png style)
  c.drawRule(c.y, C.hairline, 0.75);
  c.y -= 28;
  const unresolvedCount = input.open_questions.filter((q) => !q.resolved).length;
  const witnessCount = input.confirmed_context.filter((x) => x.category === "witness_statement").length;
  const kpis: Array<{ value: string; label: string; sub: string; color: RGB }> = [
    { value: String(input.evidence.length), label: "Confirmed Exhibits", sub: "Investigator verified", color: C.navy },
    { value: String(witnessCount), label: "Attributed Statements", sub: "Confirmed context records", color: C.ink },
    { value: String(input.tier_a_flags.length), label: "Deterministic Findings", sub: "Rule-based cross-checks", color: input.tier_a_flags.length > 0 ? C.crimson : C.ink },
    { value: String(unresolvedCount), label: "Open Field Questions", sub: "Pending verification", color: unresolvedCount > 0 ? C.ochre : C.ink },
  ];
  const colW = CONTENT_W / 4;
  kpis.forEach((k, i) => {
    const kx = MARGIN_X + i * colW;
    if (i > 0) {
      c.page.drawLine({
        start: { x: kx - 8, y: c.y + 18 },
        end: { x: kx - 8, y: c.y - 24 },
        thickness: 0.6,
        color: C.hairline,
      });
    }
    c.page.drawText(k.value, { x: kx, y: c.y, size: 23, font: c.serifBold, color: k.color });
    c.page.drawText(safePdfText(k.label), { x: kx, y: c.y - 13, size: 8.2, font: c.sansBold, color: C.ink });
    c.page.drawText(safePdfText(k.sub), { x: kx, y: c.y - 23, size: 7.3, font: c.sans, color: C.inkMuted });
  });
  c.y -= 36;

  // Boxed Evidentiary Separation Notice
  c.drawCalloutBox({
    kicker: "Evidentiary Separation Notice",
    body: `This dossier strictly segregates investigator-confirmed records from machine predictions and advisory analytics. Excluded by authority firewall: ${input.excluded_counts.unreviewed_detections} unreviewed detection(s), ${input.excluded_counts.dismissed_detections} dismissed detection(s), ${input.excluded_counts.pending_extractions} pending extraction candidate(s), and ${input.excluded_counts.rejected_extractions} rejected candidate(s). Report generation performs zero additional AI inference.`,
    bg: C.surface,
    border: C.hairlineDark,
    accent: C.navy,
  });

  // =========================================================================
  // SECTION 02 — SCENE DOCUMENTATION PLATES (Side-by-Side Original vs Annotated)
  // =========================================================================
  if (input.config.include_photos && input.photos.length > 0) {
    c.newPage();
    c.drawSectionHeader(
      "Section 02 · Photographic Record",
      "Scene Documentation Plates",
      "Side-by-side comparison pairing unmodified original camera captures (left) with investigator-confirmed overlay reproductions (right)."
    );

    for (let idx = 0; idx < input.photos.length; idx++) {
      const ph = input.photos[idx];
      c.ensureSpace(235);

      const plateTitle = `Plate ${String(idx + 1).padStart(2, "0")} — ${ph.ref} (${ph.room})`;
      c.page.drawText(safePdfText(plateTitle), {
        x: MARGIN_X,
        y: c.y,
        size: 11,
        font: c.serifBold,
        color: C.ink,
      });
      const metaRight = `${ph.width}x${ph.height} px · EXIF ${ph.exif_orientation} · ${ph.integrity_ok ? "SHA-256 VERIFIED" : "INTEGRITY MISMATCH"}`;
      c.page.drawText(safePdfText(metaRight), {
        x: MARGIN_X + CONTENT_W - c.mono.widthOfTextAtSize(safePdfText(metaRight), 7.3),
        y: c.y + 1,
        size: 7.3,
        font: c.mono,
        color: ph.integrity_ok ? C.inkMuted : C.crimson,
      });
      c.y -= 13;

      const pairW = (CONTENT_W - 14) / 2;
      const pairH = 165;
      const origImg = await c.embedImage(ph.originalPngBytes);
      const annImg = await c.embedImage(ph.annotatedPngBytes);

      const drawPlateFrame = (img: PDFImage | null, fx: number, caption: string, accent: RGB) => {
        c.page.drawText(safePdfText(caption.toUpperCase()), {
          x: fx,
          y: c.y,
          size: 7,
          font: c.sansBold,
          color: accent,
        });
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

      drawPlateFrame(origImg, MARGIN_X, "Original Record · Unmodified", C.ink);
      drawPlateFrame(annImg, MARGIN_X + pairW + 14, "Annotated Reproduction · Confirmed Overlay Only", C.navy);
      c.y -= pairH + 18;

      const calloutText =
        ph.confirmedCallouts.length > 0
          ? `Confirmed Overlay Exhibits: ${ph.confirmedCallouts.map((co) => `${co.ref} ${co.label} @ (${Math.round(co.u)}, ${Math.round(co.v)}) px`).join("  |  ")}`
          : "No confirmed detections linked to this plate (unreviewed/dismissed candidates strictly omitted).";
      c.drawParagraph(`Standpoint: ${ph.standpoint} · SHA-256: ${ph.sha256}`, {
        font: c.mono,
        size: 7.2,
        color: C.inkMuted,
        gapAfter: 2,
      });
      c.drawParagraph(calloutText, { font: c.sans, size: 8, color: C.inkMid, gapAfter: 14 });
    }

    c.drawCalloutBox({
      kicker: "Photographic Integrity Protocol",
      body: "Original scene captures are stored as write-once immutable files verified by SHA-256 cryptographic digest prior to export. All bounding frames, segmentation tints, and anchor reticles are composited onto separate derivative reproductions and represent only investigator-confirmed evidence items.",
      bg: C.surface,
      border: C.hairline,
      accent: C.navy,
    });
  }

  // =========================================================================
  // SECTION 03 — CALIBRATED 2D SPATIAL RECONSTRUCTION (Vector Architectural Map)
  // =========================================================================
  if (input.config.include_spatial && input.spatial_planes.length > 0) {
    c.newPage();
    c.drawSectionHeader(
      "Section 03 · Planar Geometry & Measurements",
      "Calibrated 2D Spatial Reconstruction",
      "Orthorectified planar coordinate reconstruction with confirmed exhibit positions, uncertainty bounds, and correlated Monte Carlo pairwise distances."
    );

    for (const plane of input.spatial_planes) {
      c.ensureSpace(275);
      const isMetric = plane.calibration_state === "metric_calibrated" && plane.width_m !== null && plane.length_m !== null;
      const pw = isMetric ? plane.width_m! : plane.aspect_ratio ?? 1.333;
      const pl = isMetric ? plane.length_m! : 1.0;

      const planeHdr = `${plane.name} (${plane.plane_id} · ${plane.calibration_revision_id})`;
      c.page.drawText(safePdfText(planeHdr), {
        x: MARGIN_X,
        y: c.y,
        size: 11.5,
        font: c.serifBold,
        color: C.ink,
      });
      const qualBadge = `State: ${plane.calibration_state} · Quality: ${plane.quality_state.toUpperCase()}`;
      c.page.drawText(safePdfText(qualBadge), {
        x: MARGIN_X + CONTENT_W - c.monoBold.widthOfTextAtSize(safePdfText(qualBadge), 7.3),
        y: c.y + 1,
        size: 7.3,
        font: c.monoBold,
        color: plane.quality_state === "checkpoint_verified" ? C.navy : C.ochre,
      });
      c.y -= 14;

      // Vector CAD-style 2D Floorplan Box
      const mapBoxH = 225;
      const mapBoxY = c.y - mapBoxH;
      c.page.drawRectangle({
        x: MARGIN_X,
        y: mapBoxY,
        width: CONTENT_W,
        height: mapBoxH,
        color: C.surface,
        borderColor: C.hairlineDark,
        borderWidth: 0.75,
      });

      const padLeft = 46;
      const padRight = 135; // Room for architectural legend on right inside frame
      const padTop = 26;
      const padBottom = 34;
      const availW = CONTENT_W - padLeft - padRight;
      const availH = mapBoxH - padTop - padBottom;
      const scale = Math.min(availW / pw, availH / pl);
      const drawW = pw * scale;
      const drawH = pl * scale;
      const originX = MARGIN_X + padLeft + (availW - drawW) / 2;
      const originY = mapBoxY + padBottom + (availH - drawH) / 2; // bottom-left of plane in PDF coords

      // Map plane (x in [0,pw], y in [0,pl] with +Y downward per Module 3 contract) -> PDF (px, py)
      const toPdfX = (x: number) => originX + x * scale;
      const toPdfY = (y: number) => originY + (pl - y) * scale;

      // Architectural plane interior
      c.page.drawRectangle({
        x: originX,
        y: originY,
        width: drawW,
        height: drawH,
        color: C.paper,
        borderColor: C.ink,
        borderWidth: 1.1,
      });

      // Subtle metric/relative gridlines
      const step = isMetric ? 0.5 : 0.25;
      for (let gx = step; gx < pw - 1e-6; gx += step) {
        const px = toPdfX(gx);
        c.page.drawLine({
          start: { x: px, y: originY },
          end: { x: px, y: originY + drawH },
          thickness: gx % 1 === 0 ? 0.5 : 0.3,
          color: C.hairline,
        });
      }
      for (let gy = step; gy < pl - 1e-6; gy += step) {
        const py = toPdfY(gy);
        c.page.drawLine({
          start: { x: originX, y: py },
          end: { x: originX + drawW, y: py },
          thickness: gy % 1 === 0 ? 0.5 : 0.3,
          color: C.hairline,
        });
      }

      // Axis labels (+X right, +Y down)
      c.page.drawText(isMetric ? `0.0 m -> +X (${pw.toFixed(2)} m)` : "+X (Relative)", {
        x: originX,
        y: originY + drawH + 6,
        size: 6.8,
        font: c.mono,
        color: C.inkMuted,
      });
      const yLbl = isMetric ? `+Y (${pl.toFixed(2)} m)` : "+Y (Rel)";
      const yLblW = c.mono.widthOfTextAtSize(yLbl, 6.8);
      c.page.drawText(yLbl, {
        x: Math.max(MARGIN_X + 6, originX - yLblW - 6),
        y: originY + 4,
        size: 6.8,
        font: c.mono,
        color: C.inkMuted,
      });

      // Draw deduplicated pairwise dashed measurement lines first (under exhibit pins)
      const seenMeasPairs = new Set<string>();
      const uniqueMeasurements = plane.measurements.filter((meas) => {
        const pairKey = [meas.label_a, meas.label_b].sort().join("|");
        if (seenMeasPairs.has(pairKey)) return false;
        seenMeasPairs.add(pairKey);
        return true;
      });
      for (const meas of uniqueMeasurements) {
        const x1 = toPdfX(meas.ax);
        const y1 = toPdfY(meas.ay);
        const x2 = toPdfX(meas.bx);
        const y2 = toPdfY(meas.by);
        drawDashedLine(c.page, x1, y1, x2, y2, C.navy, 0.9, 4, 3);
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const tag = `${meas.distance_m.toFixed(2)} m`;
        const tw = c.monoBold.widthOfTextAtSize(tag, 7.2) + 8;
        c.page.drawRectangle({
          x: mx - tw / 2,
          y: my - 5,
          width: tw,
          height: 11,
          color: C.paper,
          borderColor: C.navy,
          borderWidth: 0.5,
        });
        c.page.drawText(tag, {
          x: mx - tw / 2 + 4,
          y: my - 2.5,
          size: 7.2,
          font: c.monoBold,
          color: C.navy,
        });
      }

      // Confirmed Exhibit Markers & Non-Overlapping Labels
      const onPlanePositions = plane.positions.filter((pos) => !pos.off_plane_flag);
      const labelInputs = onPlanePositions.map((pos) => {
        const px = toPdfX(pos.plane_x);
        const py = toPdfY(pos.plane_y);
        const shortId = pos.evidence_id.replace("evidence.", "");
        const lbl = `${shortId} (${pos.plane_x.toFixed(2)}, ${pos.plane_y.toFixed(2)})`;
        return {
          id: pos.evidence_id,
          text: lbl,
          x: px,
          y: py,
          width: c.monoBold.widthOfTextAtSize(lbl, 7) + 8,
          height: 12,
        };
      });
      const laidOutLabels = computeNonOverlappingLabels(labelInputs, {
        minX: originX - 8,
        minY: originY + 2,
        maxX: originX + drawW + 18,
        maxY: originY + drawH - 2,
      });
      const labelById = new Map(laidOutLabels.map((l) => [l.id, l]));

      for (const pos of onPlanePositions) {
        const px = toPdfX(pos.plane_x);
        const py = toPdfY(pos.plane_y);
        const haloR = isMetric ? Math.max(8, Math.min(22, (pos.uncertainty_radius_m ?? 0.04) * scale * 2.5)) : 8;
        c.page.drawCircle({
          x: px,
          y: py,
          size: haloR,
          color: C.navyTint,
          borderColor: C.navy,
          borderWidth: 0.5,
          opacity: 0.65,
        });
        c.page.drawCircle({
          x: px,
          y: py,
          size: 3.8,
          color: C.navy,
          borderColor: C.paper,
          borderWidth: 0.8,
        });
        const placed = labelById.get(pos.evidence_id);
        if (placed) {
          if (placed.needsLeader) {
            c.page.drawLine({
              start: { x: px, y: py },
              end: { x: placed.labelX + placed.width / 2, y: placed.labelY + 4 },
              thickness: 0.5,
              color: C.inkMuted,
            });
          }
          c.page.drawRectangle({
            x: placed.labelX - 2,
            y: placed.labelY - 1,
            width: placed.width,
            height: 11,
            color: C.paper,
            opacity: 0.88,
          });
          c.page.drawText(safePdfText(placed.text), {
            x: placed.labelX + 2,
            y: placed.labelY + 2,
            size: 7,
            font: c.monoBold,
            color: C.ink,
          });
        }
      }

      // Proportional Metric Scale Bar (STRICTLY omitted on rectified_unscaled planes!)
      if (isMetric) {
        const barMeters = pw >= 2.0 ? 1.0 : 0.5;
        const barPx = barMeters * scale;
        const bx = originX;
        const by = mapBoxY + 14;
        c.page.drawRectangle({ x: bx, y: by, width: barPx / 2, height: 4, color: C.ink });
        c.page.drawRectangle({
          x: bx + barPx / 2,
          y: by,
          width: barPx / 2,
          height: 4,
          color: C.paper,
          borderColor: C.ink,
          borderWidth: 0.7,
        });
        c.page.drawText("0", { x: bx - 1, y: by - 8, size: 6.5, font: c.mono, color: C.inkMuted });
        c.page.drawText(`${barMeters.toFixed(1)} m (Proportional Scale)`, {
          x: bx + barPx - 6,
          y: by - 8,
          size: 6.5,
          font: c.mono,
          color: C.inkMuted,
        });
      } else {
        c.page.drawText("UNSCALED RECTIFICATION — METRIC SCALE BAR OMITTED", {
          x: originX,
          y: mapBoxY + 12,
          size: 6.8,
          font: c.monoBold,
          color: C.ochre,
        });
      }

      // Right-hand Architectural Legend Panel inside frame
      const legX = MARGIN_X + CONTENT_W - padRight + 14;
      let legY = mapBoxY + mapBoxH - 22;
      c.page.drawText("PLAN LEGEND", { x: legX, y: legY, size: 7.2, font: c.sansBold, color: C.navy });
      legY -= 14;
      c.page.drawCircle({ x: legX + 4, y: legY + 2, size: 3.5, color: C.navy });
      c.page.drawText("Confirmed exhibit", { x: legX + 13, y: legY, size: 7.4, font: c.sans, color: C.inkMid });
      legY -= 13;
      c.page.drawCircle({ x: legX + 4, y: legY + 2, size: 6, color: C.navyTint, borderColor: C.navy, borderWidth: 0.5 });
      c.page.drawText("Uncertainty halo", { x: legX + 13, y: legY, size: 7.4, font: c.sans, color: C.inkMid });
      legY -= 13;
      drawDashedLine(c.page, legX, legY + 2, legX + 10, legY + 2, C.navy, 0.9, 3, 2);
      c.page.drawText("Measured distance", { x: legX + 13, y: legY, size: 7.4, font: c.sans, color: C.inkMid });
      legY -= 20;

      c.page.drawText("PLANE DIAGNOSTICS", { x: legX, y: legY, size: 7.2, font: c.sansBold, color: C.navy });
      legY -= 13;
      const diagItems = [
        `Checkpoints: ${plane.checkpoint_count}`,
        `RMSE: ${plane.checkpoint_rmse !== null ? `${plane.checkpoint_rmse.toFixed(4)} ${isMetric ? "m" : "rel"}` : "None"}`,
        `Cond(H): ${plane.condition_number !== null ? plane.condition_number.toExponential(2) : "N/A"}`,
        `Indep. Acc.: ${plane.independent_accuracy_established ? "Yes" : "No"}`,
      ];
      for (const di of diagItems) {
        c.page.drawText(safePdfText(di), { x: legX, y: legY, size: 7.1, font: c.mono, color: C.inkMid });
        legY -= 11;
      }

      c.y = mapBoxY - 14;

      // Side-by-side tables: Confirmed Exhibit Coordinates (left) | Key Physical Distances (right)
      c.ensureSpace(110);
      const tblW = (CONTENT_W - 16) / 2;
      const tblTopY = c.y;

      // Left table: Coordinates
      c.page.drawText("CONFIRMED EXHIBIT COORDINATES", {
        x: MARGIN_X,
        y: tblTopY,
        size: 7.4,
        font: c.sansBold,
        color: C.navy,
      });
      c.drawRule(tblTopY - 5, C.ink, 0.8, MARGIN_X, tblW);
      let ltY = tblTopY - 17;
      if (plane.positions.length === 0) {
        c.page.drawText("No confirmed positions on this plane.", {
          x: MARGIN_X,
          y: ltY,
          size: 8,
          font: c.sans,
          color: C.inkMuted,
        });
        ltY -= 14;
      } else {
        for (const p of plane.positions) {
          const coordText = p.off_plane_flag
            ? `OFF-PLANE (${p.off_plane_reason ?? "elevated"})`
            : `(${p.plane_x.toFixed(2)}, ${p.plane_y.toFixed(2)}) ${isMetric ? "m" : "rel"}`;
          c.page.drawText(safePdfText(`${p.evidence_id}  ${p.evidence_label}`), {
            x: MARGIN_X,
            y: ltY,
            size: 7.8,
            font: c.sansBold,
            color: C.ink,
          });
          c.page.drawText(safePdfText(coordText), {
            x: MARGIN_X + tblW - c.mono.widthOfTextAtSize(safePdfText(coordText), 7.4),
            y: ltY,
            size: 7.4,
            font: c.mono,
            color: p.off_plane_flag ? C.ochre : C.navy,
          });
          ltY -= 5;
          c.drawRule(ltY, C.hairline, 0.45, MARGIN_X, tblW);
          ltY -= 11;
        }
      }

      // Right table: Pairwise Distances
      const rtX = MARGIN_X + tblW + 16;
      c.page.drawText("KEY PHYSICAL DISTANCES (95% MC CI)", {
        x: rtX,
        y: tblTopY,
        size: 7.4,
        font: c.sansBold,
        color: C.navy,
      });
      c.drawRule(tblTopY - 5, C.ink, 0.8, rtX, tblW);
      let rtY = tblTopY - 17;
      if (!isMetric) {
        c.page.drawText("Metric distances suppressed on unscaled plane.", {
          x: rtX,
          y: rtY,
          size: 8,
          font: c.sans,
          color: C.ochre,
        });
        rtY -= 14;
      } else if (plane.measurements.length === 0) {
        c.page.drawText("No saved pairwise measurements.", {
          x: rtX,
          y: rtY,
          size: 8,
          font: c.sans,
          color: C.inkMuted,
        });
        rtY -= 14;
      } else {
        for (const m of plane.measurements) {
          c.page.drawText(safePdfText(`${m.measurement_id}: ${m.label_a} <-> ${m.label_b}`), {
            x: rtX,
            y: rtY,
            size: 7.7,
            font: c.sansBold,
            color: C.ink,
          });
          const distStr = `${m.distance_m.toFixed(3)} m`;
          c.page.drawText(distStr, {
            x: rtX + tblW - c.monoBold.widthOfTextAtSize(distStr, 7.6),
            y: rtY,
            size: 7.6,
            font: c.monoBold,
            color: C.navy,
          });
          rtY -= 10;
          const ciStr =
            m.ci_lower_m !== null && m.ci_upper_m !== null
              ? `95% CI [${m.ci_lower_m.toFixed(3)}, ${m.ci_upper_m.toFixed(3)}] m · ${m.axis_direction} · MC n=${m.mc_samples ?? 0} (${m.reliability_state ?? "valid"})`
              : `Axis: ${m.axis_direction} · Correlated MC not computed`;
          c.page.drawText(safePdfText(ciStr), {
            x: rtX,
            y: rtY,
            size: 7,
            font: c.mono,
            color: C.inkMuted,
          });
          rtY -= 5;
          c.drawRule(rtY, C.hairline, 0.45, rtX, tblW);
          rtY -= 11;
        }
      }

      c.y = Math.min(ltY, rtY) - 10;
    }

    c.drawCalloutBox({
      kicker: "Calibration Qualification & Physical Validation Disclosure",
      body: "Planar homography maps points strictly onto the calibrated 2D floor/surface plane. Correlated Monte Carlo bounds propagate control-point and selection jitter only; lens distortion, floor non-planarity, and object elevation above the plane are unmodelled. Module 3 is synthetically verified — Phase S10 Physical Mock-Scene Validation remains PENDING.",
      bg: C.ochreTint,
      border: C.ochreBorder,
      accent: C.ochre,
    });
  }

  // =========================================================================
  // SECTION 04 — CONFIRMED EVIDENCE PROFILES & FIELD LOGS
  // =========================================================================
  c.newPage();
  c.drawSectionHeader(
    "Section 04 · Physical Evidence & Field Observations",
    "Confirmed Evidence Profiles",
    "Investigator-confirmed exhibits with physical descriptions, photographic provenance, spatial coordinates, and immutable field note excerpts."
  );

  if (input.evidence.length === 0) {
    c.drawParagraph("No confirmed evidence records have been logged in this case.", {
      color: C.inkMuted,
      gapAfter: 12,
    });
  } else {
    for (const ev of input.evidence) {
      c.ensureSpace(96);
      const rowTopY = c.y;
      const thumbW = 86;
      const thumbH = 68;
      const textX = MARGIN_X + thumbW + 14;
      const textW = CONTENT_W - thumbW - 14;

      // Exhibit thumbnail frame
      c.page.drawRectangle({
        x: MARGIN_X,
        y: rowTopY - thumbH,
        width: thumbW,
        height: thumbH,
        color: C.surface,
        borderColor: C.hairline,
        borderWidth: 0.75,
      });
      if (ev.cropPngBytes) {
        const cropImg = await c.embedImage(ev.cropPngBytes);
        if (cropImg) {
          const s = Math.min((thumbW - 4) / cropImg.width, (thumbH - 4) / cropImg.height);
          const dw = cropImg.width * s;
          const dh = cropImg.height * s;
          c.page.drawImage(cropImg, {
            x: MARGIN_X + (thumbW - dw) / 2,
            y: rowTopY - thumbH + (thumbH - dh) / 2,
            width: dw,
            height: dh,
          });
        }
      } else {
        c.page.drawText("Manual Entry", {
          x: MARGIN_X + 16,
          y: rowTopY - thumbH / 2 - 2,
          size: 7.5,
          font: c.mono,
          color: C.inkMuted,
        });
      }

      // Header row
      c.page.drawText(safePdfText(`${ev.ref} — ${ev.label}`), {
        x: textX,
        y: rowTopY - 9,
        size: 11,
        font: c.serifBold,
        color: C.ink,
      });
      const authLabel =
        ev.creation_source === "manual" ? "Manual Record · Investigator" : "Confirmed by Investigator";
      c.page.drawText(authLabel, {
        x: MARGIN_X + CONTENT_W - c.sansBold.widthOfTextAtSize(authLabel, 7.2),
        y: rowTopY - 8,
        size: 7.2,
        font: c.sansBold,
        color: C.navy,
      });

      const metaLine = `Source: ${ev.source_det_ref ?? "Manual cataloging"}  ·  Photos: ${ev.photo_refs.join(", ") || "None"}  ·  Position: ${ev.coordinate_label}`;
      c.page.drawText(safePdfText(metaLine), {
        x: textX,
        y: rowTopY - 21,
        size: 7.3,
        font: c.mono,
        color: C.inkMuted,
      });

      let ty = rowTopY - 34;
      for (const dl of wrapText(ev.description, c.sans, 8.4, textW).slice(0, 3)) {
        c.page.drawText(dl, { x: textX, y: ty, size: 8.4, font: c.sans, color: C.inkMid });
        ty -= 11.2;
      }
      if (ev.field_note_excerpt) {
        const allNoteLines = wrapText(`Field Note: "${ev.field_note_excerpt}"`, c.serifItalic, 8.1, textW);
        const noteLines = allNoteLines.slice(0, 2);
        if (allNoteLines.length > 2) {
          noteLines[1] = `${noteLines[1].replace(/\s+\S*$/, "").replace(/[",.\s]+$/, "")}..."`;
        }
        for (const nl of noteLines) {
          c.page.drawText(nl, { x: textX, y: ty - 2, size: 8.1, font: c.serifItalic, color: C.inkMuted });
          ty -= 10.5;
        }
      }

      c.y = Math.min(rowTopY - thumbH, ty) - 10;
      c.drawRule(c.y, C.hairline, 0.5);
      c.y -= 12;
    }
  }

  // Original Scene Field Log Excerpts (Investigator Notes)
  if (input.config.include_notes && input.notes.length > 0) {
    c.ensureSpace(75);
    c.page.drawText("ORIGINAL SCENE FIELD LOG EXCERPTS (VERSIONED & IMMUTABLE REVISIONS)", {
      x: MARGIN_X,
      y: c.y,
      size: 7.5,
      font: c.sansBold,
      color: C.navy,
    });
    c.y -= 14;
    for (const note of input.notes) {
      const noteLines = wrapText(note.text, c.sans, 8.3, CONTENT_W - 18);
      const boxH = 22 + noteLines.length * 11.2;
      c.ensureSpace(boxH + 8);
      c.page.drawRectangle({
        x: MARGIN_X,
        y: c.y - boxH,
        width: CONTENT_W,
        height: boxH,
        color: C.surface,
        borderColor: C.hairline,
        borderWidth: 0.6,
      });
      const hdr = `${note.ref} (Rev ${note.revision}) · ${note.note_type.replace(/_/g, " ").toUpperCase()} · Author: ${note.author}`;
      c.page.drawText(safePdfText(hdr), {
        x: MARGIN_X + 9,
        y: c.y - 12,
        size: 7.2,
        font: c.monoBold,
        color: C.navy,
      });
      let ny = c.y - 24;
      for (const nl of noteLines) {
        c.page.drawText(nl, { x: MARGIN_X + 9, y: ny, size: 8.3, font: c.sans, color: C.inkMid });
        ny -= 11.2;
      }
      c.y -= boxH + 7;
    }
  }

  // =========================================================================
  // SECTION 05 — INTEGRATED CHRONOLOGY & ATTRIBUTED WITNESS STATEMENTS
  // =========================================================================
  if (input.config.include_timeline) {
    c.newPage();
    c.drawSectionHeader(
      "Section 05 · Temporal Reconstruction",
      "Integrated Chronology & Attributed Witness Statements",
      "Deterministic chronological sequence derived strictly from active confirmed context records. Uncertainties, intervals, and overlaps are preserved without fabrication."
    );

    if (input.timeline.length === 0) {
      c.drawParagraph(
        "No confirmed temporal records are available to reconstruct a chronology for this case.",
        { color: C.inkMuted, gapAfter: 12 }
      );
    } else {
      // Visual Horizontal Timeline Diagram
      c.ensureSpace(100);
      const diagH = 82;
      const diagY = c.y - diagH;
      c.page.drawRectangle({
        x: MARGIN_X,
        y: diagY,
        width: CONTENT_W,
        height: diagH,
        color: C.surface,
        borderColor: C.hairline,
        borderWidth: 0.75,
      });
      const axisY = diagY + 34;
      const axisX0 = MARGIN_X + 24;
      const axisX1 = MARGIN_X + CONTENT_W - 24;
      c.page.drawLine({
        start: { x: axisX0, y: axisY },
        end: { x: axisX1, y: axisY },
        thickness: 1.2,
        color: C.ink,
      });

      const timed = input.timeline.filter((t) => t.start_minutes !== null);
      const minM = timed.length > 0 ? Math.min(...timed.map((t) => t.start_minutes!)) - 5 : 1260;
      const maxM =
        timed.length > 0
          ? Math.max(...timed.map((t) => t.end_minutes ?? t.start_minutes!)) + 10
          : 1320;
      const spanM = Math.max(15, maxM - minM);
      const mToX = (m: number) => axisX0 + ((m - minM) / spanM) * (axisX1 - axisX0 - 90);

      // Draw overlap discrepancy highlight if any
      if (input.overlapping_timeline_pairs.length > 0 && timed.length >= 2) {
        const ox1 = mToX(timed[0].start_minutes!);
        const ox2 = mToX(timed[0].end_minutes ?? timed[0].start_minutes! + 5);
        c.page.drawRectangle({
          x: Math.min(ox1, ox2) - 4,
          y: axisY - 10,
          width: Math.max(16, Math.abs(ox2 - ox1) + 8),
          height: 20,
          color: C.crimsonTint,
          borderColor: C.crimson,
          borderWidth: 0.6,
        });
      }

      // Draw timed ticks & interval bars
      timed.forEach((ev, idx) => {
        const sx = mToX(ev.start_minutes!);
        const ex = ev.end_minutes !== null && ev.end_minutes > ev.start_minutes! ? mToX(ev.end_minutes) : sx;
        if (ex > sx) {
          c.page.drawRectangle({
            x: sx,
            y: axisY - 4,
            width: Math.max(12, ex - sx),
            height: 8,
            color: C.navy,
          });
        } else {
          c.page.drawCircle({ x: sx, y: axisY, size: 4.2, color: C.navy, borderColor: C.paper, borderWidth: 0.8 });
        }
        const yOff = idx % 2 === 0 ? 14 : -18;
        const shortTime =
          ev.time_label.match(/\d{2}:\d{2}(?:\s*[–-]\s*\d{2}:\d{2})?/)?.[0] ??
          ev.time_label.slice(0, 14);
        c.page.drawText(safePdfText(`${ev.ref.replace("timeline.", "")} · ${shortTime}`), {
          x: Math.max(axisX0, Math.min(axisX1 - 110, sx - 12)),
          y: axisY + yOff,
          size: 6.8,
          font: c.monoBold,
          color: C.ink,
        });
      });

      // Unresolved / relative tail band
      const unresolvedEvents = input.timeline.filter((t) => t.start_minutes === null);
      if (unresolvedEvents.length > 0) {
        const ux = axisX1 - 82;
        c.page.drawRectangle({
          x: ux,
          y: axisY - 12,
          width: 78,
          height: 24,
          color: C.ochreTint,
          borderColor: C.ochre,
          borderWidth: 0.6,
        });
        c.page.drawText("UNRESOLVED", {
          x: ux + 10,
          y: axisY + 1,
          size: 6.6,
          font: c.monoBold,
          color: C.ochre,
        });
        c.page.drawText(`${unresolvedEvents.length} entry(s)`, {
          x: ux + 14,
          y: axisY - 8,
          size: 6.5,
          font: c.sans,
          color: C.ochre,
        });
      }

      c.y = diagY - 14;

      // 2-Column Split: Chronological Event Sequence (left) | Attributed Witness Statements (right)
      const colLeftW = 290;
      const colRightX = MARGIN_X + colLeftW + 18;
      const colRightW = CONTENT_W - colLeftW - 18;
      const splitStartY = c.y;

      c.page.drawText("CHRONOLOGICAL EVENT SEQUENCE", {
        x: MARGIN_X,
        y: splitStartY,
        size: 7.4,
        font: c.sansBold,
        color: C.navy,
      });
      c.page.drawText("ATTRIBUTED WITNESS & CONTEXT RECORDS", {
        x: colRightX,
        y: splitStartY,
        size: 7.4,
        font: c.sansBold,
        color: C.navy,
      });
      c.drawRule(splitStartY - 5, C.ink, 0.8, MARGIN_X, colLeftW);
      c.drawRule(splitStartY - 5, C.ink, 0.8, colRightX, colRightW);

      let seqY = splitStartY - 16;
      for (const ev of input.timeline) {
        const dLines = wrapText(ev.description, c.sans, 8.1, colLeftW - 14);
        const cardH = 22 + dLines.length * 10.8;
        if (seqY - cardH < FOOTER_GUARD_Y) break;
        const isUnres = ev.is_unresolved_window || ev.precision === "unknown" || ev.precision === "relative";
        c.page.drawRectangle({
          x: MARGIN_X,
          y: seqY - cardH,
          width: colLeftW,
          height: cardH,
          color: isUnres ? C.ochreTint : C.paper,
          borderColor: isUnres ? C.ochreBorder : C.hairline,
          borderWidth: 0.65,
        });
        c.page.drawText(safePdfText(`${ev.ref}  ·  ${ev.time_label}  [${ev.precision.toUpperCase()}]`), {
          x: MARGIN_X + 7,
          y: seqY - 11,
          size: 7.1,
          font: c.monoBold,
          color: isUnres ? C.ochre : C.navy,
        });
        let cy = seqY - 22;
        for (const dl of dLines) {
          c.page.drawText(dl, { x: MARGIN_X + 7, y: cy, size: 8.1, font: c.sans, color: C.inkMid });
          cy -= 10.8;
        }
        seqY -= cardH + 7;
      }

      let witY = splitStartY - 16;
      const contextItems = input.confirmed_context.slice(0, 8);
      if (contextItems.length === 0) {
        c.page.drawText("No confirmed attributed context records.", {
          x: colRightX,
          y: witY,
          size: 8,
          font: c.sans,
          color: C.inkMuted,
        });
      } else {
        for (const ctx of contextItems) {
          const cLines = wrapText(ctx.content, c.sans, 8, colRightW - 14);
          const cardH = 22 + cLines.length * 10.6;
          if (witY - cardH < FOOTER_GUARD_Y) break;
          c.page.drawRectangle({
            x: colRightX,
            y: witY - cardH,
            width: colRightW,
            height: cardH,
            color: C.surface,
            borderColor: C.hairline,
            borderWidth: 0.65,
          });
          c.page.drawText(safePdfText(`${ctx.attribution}  ·  ${ctx.source_ref}`), {
            x: colRightX + 7,
            y: witY - 11,
            size: 7.2,
            font: c.monoBold,
            color: C.ink,
          });
          let cy = witY - 22;
          for (const cl of cLines) {
            c.page.drawText(cl, { x: colRightX + 7, y: cy, size: 8, font: c.sans, color: C.inkMid });
            cy -= 10.6;
          }
          witY -= cardH + 7;
        }
      }
      c.y = Math.min(seqY, witY) - 10;
    }
  }

  // =========================================================================
  // SECTION 06 — SEGREGATED CONSISTENCY REVIEW (06A Deterministic vs 06B Advisory)
  // =========================================================================
  if (input.config.include_analysis) {
    c.newPage();
    c.drawSectionHeader(
      "Section 06 · Evidentiary Consistency & Analytical Notes",
      "Consistency Review & Advisory Analytical Findings",
      "Strict visual and semantic segregation between rule-based deterministic cross-checks (06A) and non-evidentiary advisory AI analytical notes (06B)."
    );

    if (!input.analysis_is_current && input.analysis_snapshot_id) {
      c.drawCalloutBox({
        kicker: "Historical Analysis Snapshot Notice",
        body: `Analytical snapshot ${input.analysis_snapshot_id} predates subsequent edits to case records (is_current_state = false). Re-run analysis in the Investigator Workspace to refresh findings against current records.`,
        bg: C.ochreTint,
        border: C.ochreBorder,
        accent: C.ochre,
      });
    }

    // SECTION 06A — DETERMINISTIC CONSISTENCY FINDINGS (Crimson Tint)
    c.ensureSpace(64);
    c.page.drawText("SECTION 06A  ·  DETERMINISTIC CONSISTENCY FINDINGS (RULE-BASED TIER A CROSS-CHECKS)", {
      x: MARGIN_X,
      y: c.y,
      size: 8.2,
      font: c.sansBold,
      color: C.crimson,
    });
    c.y -= 6;
    c.drawRule(c.y, C.crimson, 1.0);
    c.y -= 12;

    if (input.tier_a_flags.length === 0) {
      c.drawParagraph(
        "No deterministic Tier A structural or temporal consistency flags were triggered against the current case records.",
        { color: C.inkMuted, gapAfter: 12 }
      );
    } else {
      for (const fl of input.tier_a_flags) {
        const titleLines = wrapText(`${fl.flag_id} [${fl.rule}]  —  ${fl.title}`, c.sansBold, 8.5, CONTENT_W - 20);
        const sumLines = wrapText(fl.summary, c.sans, 8.2, CONTENT_W - 20);
        const clarLines = wrapText(`Clarification Required: ${fl.clarification_required}`, c.sans, 7.9, CONTENT_W - 20);
        const refsStr = `Cited Refs: ${fl.evidence_refs.join(", ")}`;
        const boxH = 22 + titleLines.length * 11 + sumLines.length * 10.8 + clarLines.length * 10.4 + 12;
        c.ensureSpace(boxH + 8);

        c.page.drawRectangle({
          x: MARGIN_X,
          y: c.y - boxH,
          width: CONTENT_W,
          height: boxH,
          color: C.crimsonTint,
          borderColor: C.crimsonBorder,
          borderWidth: 0.75,
        });
        let fy = c.y - 12;
        for (const tl of titleLines) {
          c.page.drawText(tl, {
            x: MARGIN_X + 10,
            y: fy,
            size: 8.5,
            font: c.sansBold,
            color: C.crimson,
          });
          fy -= 11;
        }
        fy -= 1;
        for (const sl of sumLines) {
          c.page.drawText(sl, { x: MARGIN_X + 10, y: fy, size: 8.2, font: c.sans, color: C.ink });
          fy -= 10.8;
        }
        fy -= 2;
        for (const cl of clarLines) {
          c.page.drawText(cl, { x: MARGIN_X + 10, y: fy, size: 7.9, font: c.serifItalic, color: C.inkMid });
          fy -= 10.4;
        }
        fy -= 2;
        c.page.drawText(safePdfText(refsStr), {
          x: MARGIN_X + 10,
          y: fy,
          size: 7.1,
          font: c.mono,
          color: C.inkMuted,
        });
        c.y -= boxH + 8;
      }
    }

    // Crisp Double Hairline Divider separating 06A and 06B
    c.ensureSpace(75);
    c.y -= 4;
    c.drawRule(c.y, C.ink, 0.8);
    c.drawRule(c.y - 2.5, C.ink, 0.4);
    c.y -= 16;

    // SECTION 06B — ADVISORY AI ANALYTICAL NOTES (Ochre Tint)
    c.page.drawText("SECTION 06B  ·  ADVISORY ANALYTICAL NOTES (NON-EVIDENTIARY · REQUIRES HUMAN REVIEW)", {
      x: MARGIN_X,
      y: c.y,
      size: 8.2,
      font: c.sansBold,
      color: C.ochre,
    });
    c.y -= 6;
    c.drawRule(c.y, C.ochre, 1.0);
    c.y -= 12;

    c.drawCalloutBox({
      kicker: "Methodological Notice",
      body: "Advisory analytical notes highlight candidate inconsistencies for investigator scrutiny. They are NOT forensic findings, carry zero evidentiary weight, and acknowledgement by an investigator does not establish factual truth.",
      bg: C.ochreTint,
      border: C.ochreBorder,
      accent: C.ochre,
    });

    if (input.advisory_findings.length === 0) {
      c.drawParagraph(
        "No advisory Tier B analytical notes are recorded for this case.",
        { color: C.inkMuted, gapAfter: 10 }
      );
    } else {
      for (const adv of input.advisory_findings) {
        const sumLines = wrapText(adv.summary, c.sans, 8.2, CONTENT_W - 20);
        const altLines = wrapText(`Alternative / Benign Explanation: ${adv.alternative_explanation}`, c.sans, 7.9, CONTENT_W - 20);
        const verLines = wrapText(`Human Verification Needed: ${adv.human_verification_needed}`, c.sans, 7.9, CONTENT_W - 20);
        const boxH = 38 + (sumLines.length + altLines.length + verLines.length) * 10.6;
        c.ensureSpace(boxH + 8);

        c.page.drawRectangle({
          x: MARGIN_X,
          y: c.y - boxH,
          width: CONTENT_W,
          height: boxH,
          color: C.ochreTint,
          borderColor: C.ochreBorder,
          borderWidth: 0.75,
        });
        c.page.drawText(safePdfText(`${adv.suggestion_id} (${adv.type})  —  ${adv.title}`), {
          x: MARGIN_X + 10,
          y: c.y - 12,
          size: 8.6,
          font: c.sansBold,
          color: C.ochre,
        });
        const revTag = `Review: ${adv.review_status.toUpperCase()}`;
        c.page.drawText(revTag, {
          x: MARGIN_X + CONTENT_W - 10 - c.monoBold.widthOfTextAtSize(revTag, 7.1),
          y: c.y - 12,
          size: 7.1,
          font: c.monoBold,
          color: C.inkMid,
        });

        let ay = c.y - 24;
        for (const sl of sumLines) {
          c.page.drawText(sl, { x: MARGIN_X + 10, y: ay, size: 8.2, font: c.sans, color: C.ink });
          ay -= 10.6;
        }
        for (const al of altLines) {
          c.page.drawText(al, { x: MARGIN_X + 10, y: ay, size: 7.9, font: c.sans, color: C.inkMid });
          ay -= 10.6;
        }
        for (const vl of verLines) {
          c.page.drawText(vl, { x: MARGIN_X + 10, y: ay, size: 7.9, font: c.serifItalic, color: C.inkMid });
          ay -= 10.6;
        }
        c.page.drawText(
          safePdfText(`Cited Refs: ${adv.evidence_refs.join(", ")}  ·  Engine: ${adv.source_engine}`),
          { x: MARGIN_X + 10, y: ay - 2, size: 7, font: c.mono, color: C.inkMuted }
        );
        c.y -= boxH + 8;
      }
    }
  }

  // =========================================================================
  // SECTION 07 — UNRESOLVED QUESTIONS & METHODOLOGICAL LIMITATIONS (MANDATORY)
  // =========================================================================
  c.newPage();
  c.drawSectionHeader(
    "Section 07 · Open Inquiries & Limitations (Mandatory)",
    "What Remains Unknown & Methodological Limitations",
    "Actionable field verification checklist and explicit disclosure of technical, geometric, and evidentiary boundaries."
  );

  c.page.drawText("PRIORITY OPEN QUESTIONS & FIELD VERIFICATION LEDGER", {
    x: MARGIN_X,
    y: c.y,
    size: 7.5,
    font: c.sansBold,
    color: C.navy,
  });
  c.y -= 12;

  if (input.open_questions.length === 0) {
    c.drawParagraph("No open investigative questions recorded.", { color: C.inkMuted, gapAfter: 10 });
  } else {
    for (const uq of input.open_questions) {
      const gapLines = wrapText(`Current Gap: ${uq.current_gap}`, c.sans, 8, CONTENT_W - 142);
      const stepLines = wrapText(`Recommended Step: ${uq.recommended_step}`, c.sans, 8, CONTENT_W - 142);
      const rowH = Math.max(52, 24 + (gapLines.length + stepLines.length) * 10.5);
      c.ensureSpace(rowH + 8);

      c.page.drawRectangle({
        x: MARGIN_X,
        y: c.y - rowH,
        width: CONTENT_W,
        height: rowH,
        color: C.paper,
        borderColor: C.hairline,
        borderWidth: 0.7,
      });

      // Right-hand printable verification ledger box
      const ledX = MARGIN_X + CONTENT_W - 128;
      c.page.drawRectangle({
        x: ledX,
        y: c.y - rowH,
        width: 128,
        height: rowH,
        color: C.surface,
        borderColor: C.hairline,
        borderWidth: 0.7,
      });
      c.page.drawText(uq.resolved ? "[X] COMPLETED" : "[  ] FOLLOW-UP OPEN", {
        x: ledX + 9,
        y: c.y - 14,
        size: 7.2,
        font: c.monoBold,
        color: uq.resolved ? C.sage : C.ochre,
      });
      c.page.drawText(`Date: ${safePdfText(uq.resolved_date ?? "____-__-__")}`, {
        x: ledX + 9,
        y: c.y - 28,
        size: 7.1,
        font: c.mono,
        color: C.inkMuted,
      });
      c.page.drawText(`Initials: ${safePdfText(uq.resolved_initials ?? "______")}`, {
        x: ledX + 9,
        y: c.y - 40,
        size: 7.1,
        font: c.mono,
        color: C.inkMuted,
      });

      c.page.drawText(safePdfText(`${uq.question_id}  —  ${uq.title}`), {
        x: MARGIN_X + 10,
        y: c.y - 13,
        size: 8.6,
        font: c.sansBold,
        color: C.ink,
      });
      let qy = c.y - 25;
      for (const gl of gapLines) {
        c.page.drawText(gl, { x: MARGIN_X + 10, y: qy, size: 8, font: c.sans, color: C.inkMid });
        qy -= 10.5;
      }
      for (const sl of stepLines) {
        c.page.drawText(sl, { x: MARGIN_X + 10, y: qy, size: 8, font: c.serifItalic, color: C.navy });
        qy -= 10.5;
      }
      c.y -= rowH + 7;
    }
  }

  // 2x2 Grid of Methodological Limitations
  c.y -= 8;
  c.ensureSpace(160);
  c.page.drawText("METHODOLOGICAL LIMITATIONS & SYSTEM BOUNDARIES", {
    x: MARGIN_X,
    y: c.y,
    size: 7.5,
    font: c.sansBold,
    color: C.navy,
  });
  c.y -= 12;

  const limitations: Array<{ id: string; title: string; text: string }> = [
    {
      id: "L-01",
      title: "Planar Homography & Physical Validation",
      text: "Spatial reconstruction assumes objects rest strictly on the calibrated 2D plane. Lens distortion, surface unevenness, and elevation are unmodelled. Phase S10 physical mock-scene tape-measure validation remains PENDING.",
    },
    {
      id: "L-02",
      title: "Visual Detection Is Not Laboratory Analysis",
      text: "Computer vision candidates (SAM 3 / legacy YOLO) cannot confirm chemical composition, DNA, or biological origin (e.g. suspected bloodstains require serology). Unreviewed and dismissed candidates are strictly excluded.",
    },
    {
      id: "L-03",
      title: "Advisory Analytics Carry Zero Proof Weight",
      text: "Deterministic Tier A rules flag structural gaps; Tier B semantic notes are purely advisory review aids. The system performs no guilt attribution, suspect profiling, or autonomous forensic conclusions.",
    },
    {
      id: "L-04",
      title: "Deterministic Timeline Boundaries",
      text: "Chronology reflects only active confirmed context records. Missing dates, imprecise intervals, and unverified clock offsets are preserved explicitly rather than interpolated.",
    },
  ];

  const limW = (CONTENT_W - 12) / 2;
  const limH = 68;
  for (let row = 0; row < 2; row++) {
    c.ensureSpace(limH + 10);
    for (let col = 0; col < 2; col++) {
      const lim = limitations[row * 2 + col];
      const lx = MARGIN_X + col * (limW + 12);
      c.page.drawRectangle({
        x: lx,
        y: c.y - limH,
        width: limW,
        height: limH,
        color: C.surface,
        borderColor: C.hairline,
        borderWidth: 0.65,
      });
      c.page.drawText(safePdfText(`${lim.id} · ${lim.title}`), {
        x: lx + 9,
        y: c.y - 13,
        size: 8.1,
        font: c.sansBold,
        color: C.ink,
      });
      let ly2 = c.y - 24;
      for (const line of wrapText(lim.text, c.sans, 7.6, limW - 18).slice(0, 4)) {
        c.page.drawText(line, { x: lx + 9, y: ly2, size: 7.6, font: c.sans, color: C.inkMid });
        ly2 -= 9.8;
      }
    }
    c.y -= limH + 9;
  }

  // =========================================================================
  // APPENDIX A1 — TECHNICAL PROVENANCE & MEDIA INTEGRITY REGISTER
  // =========================================================================
  c.newPage();
  c.drawSectionHeader(
    "Appendix A1 · Technical Provenance & Chain of Integrity",
    "Media Integrity Register & Software Provenance",
    "Cryptographic digests, spatial calibration parameters, and immutable dossier snapshot fingerprints."
  );

  // Table 1: Original Media Integrity Register
  c.page.drawText("ORIGINAL MEDIA INTEGRITY REGISTER (IMMUTABLE PHOTOGRAPHS)", {
    x: MARGIN_X,
    y: c.y,
    size: 7.5,
    font: c.sansBold,
    color: C.navy,
  });
  c.y -= 7;
  c.drawRule(c.y, C.ink, 0.8);
  c.y -= 13;

  if (input.photos.length === 0) {
    c.drawParagraph("No photographs registered in this case.", { color: C.inkMuted, gapAfter: 12 });
  } else {
    for (const ph of input.photos) {
      c.ensureSpace(28);
      c.page.drawText(safePdfText(`${ph.ref} (${ph.room}) · ${ph.width}x${ph.height} · EXIF ${ph.exif_orientation}`), {
        x: MARGIN_X,
        y: c.y,
        size: 8,
        font: c.sansBold,
        color: C.ink,
      });
      const st = ph.integrity_ok ? "SHA-256 VERIFIED" : "INTEGRITY FAILURE";
      c.page.drawText(st, {
        x: MARGIN_X + CONTENT_W - c.monoBold.widthOfTextAtSize(st, 7.2),
        y: c.y,
        size: 7.2,
        font: c.monoBold,
        color: ph.integrity_ok ? C.sage : C.crimson,
      });
      c.y -= 11;
      c.page.drawText(safePdfText(`SHA-256: ${ph.sha256}`), {
        x: MARGIN_X,
        y: c.y,
        size: 7.1,
        font: c.mono,
        color: C.inkMuted,
      });
      c.y -= 6;
      c.drawRule(c.y, C.hairline, 0.45);
      c.y -= 11;
    }
  }

  // Table 2: Software & Analytical Provenance
  c.y -= 8;
  c.ensureSpace(115);
  c.page.drawText("SOFTWARE & ARCHIVAL SNAPSHOT PROVENANCE", {
    x: MARGIN_X,
    y: c.y,
    size: 7.5,
    font: c.sansBold,
    color: C.navy,
  });
  c.y -= 7;
  c.drawRule(c.y, C.ink, 0.8);
  c.y -= 14;

  const provRows: Array<[string, string]> = [
    ["Dossier Revision ID", input.report_revision_id],
    ["Source State Fingerprint (SHA-256)", input.source_fingerprint_sha256],
    ["Generation Timestamp (UTC)", input.generated_at],
    ["Authority Firewall", "Strictly enforced (unreviewed/dismissed/pending/rejected excluded)"],
    ["Report Generation AI Inference", "ZERO (strictly read-only deterministic document assembly)"],
    ["Spatial Validation Status", "Synthetic pinhole verified; Phase S10 physical mock-scene validation PENDING"],
  ];
  for (const [k, v] of provRows) {
    c.ensureSpace(18);
    c.page.drawText(safePdfText(k), { x: MARGIN_X, y: c.y, size: 7.8, font: c.sansBold, color: C.inkMid });
    c.page.drawText(safePdfText(v), { x: MARGIN_X + 185, y: c.y, size: 7.3, font: c.mono, color: C.ink });
    c.y -= 6;
    c.drawRule(c.y, C.hairline, 0.45);
    c.y -= 11;
  }

  // Archival Certification Signature Block
  c.y -= 12;
  c.ensureSpace(74);
  const sigH = 66;
  c.page.drawRectangle({
    x: MARGIN_X,
    y: c.y - sigH,
    width: CONTENT_W,
    height: sigH,
    color: C.surface,
    borderColor: C.hairlineDark,
    borderWidth: 0.75,
  });
  c.page.drawText("INVESTIGATOR REVIEW & ARCHIVAL CERTIFICATION", {
    x: MARGIN_X + 12,
    y: c.y - 14,
    size: 7.4,
    font: c.sansBold,
    color: C.navy,
  });
  c.page.drawText(
    "This dossier is an immutable revision snapshot. Independent human verification is required before evidentiary filing.",
    { x: MARGIN_X + 12, y: c.y - 26, size: 7.9, font: c.serifItalic, color: C.inkMid }
  );
  c.page.drawText(`Lead Investigator: ${safePdfText(input.investigator)}`, {
    x: MARGIN_X + 12,
    y: c.y - 44,
    size: 8,
    font: c.sansBold,
    color: C.ink,
  });
  c.page.drawText("Signature: ___________________________    Date: _______________", {
    x: MARGIN_X + 210,
    y: c.y - 44,
    size: 8,
    font: c.mono,
    color: C.inkMuted,
  });

  // =========================================================================
  // TWO-PASS RUNNING HEADERS & FOOTERS (GUARANTEED ZERO COLLISION)
  // =========================================================================
  const totalPages = c.pages.length;
  c.pages.forEach((p, idx) => {
    const pageNum = idx + 1;
    if (pageNum > 1) {
      const hdrLeft = `CASE ${safePdfText(input.case_id)}  ·  ${safePdfText(input.title).slice(0, 56)}`;
      const hdrRight = `${safePdfText(input.report_revision_id)}`;
      p.drawText(hdrLeft, { x: MARGIN_X, y: PAGE_H - 28, size: 7.2, font: c.sans, color: C.inkMuted });
      p.drawText(hdrRight, {
        x: MARGIN_X + CONTENT_W - c.mono.widthOfTextAtSize(hdrRight, 7.2),
        y: PAGE_H - 28,
        size: 7.2,
        font: c.mono,
        color: C.inkMuted,
      });
      p.drawLine({
        start: { x: MARGIN_X, y: PAGE_H - 34 },
        end: { x: MARGIN_X + CONTENT_W, y: PAGE_H - 34 },
        thickness: 0.5,
        color: C.hairline,
      });
    }

    // Footer strictly positioned at y = 30 (well below FOOTER_GUARD_Y = 66)
    p.drawLine({
      start: { x: MARGIN_X, y: 44 },
      end: { x: MARGIN_X + CONTENT_W, y: 44 },
      thickness: 0.5,
      color: C.hairline,
    });
    const footerLeft = `Official Investigative Record  ·  Case ${safePdfText(input.case_id)}  ·  ${safePdfText(input.report_revision_id)}`;
    const footerRight = `Page ${pageNum} of ${totalPages}`;
    p.drawText(footerLeft, { x: MARGIN_X, y: 31, size: 7.2, font: c.sans, color: C.inkMuted });
    p.drawText(footerRight, {
      x: MARGIN_X + CONTENT_W - c.mono.widthOfTextAtSize(footerRight, 7.4),
      y: 31,
      size: 7.4,
      font: c.mono,
      color: C.inkMuted,
    });
  });

  const saved = await doc.save();
  return { pdfBytes: Buffer.from(saved), pageCount: totalPages };
}
