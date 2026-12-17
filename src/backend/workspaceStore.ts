/**
 * Unified SQLite-Backed Forensic Investigation Workspace Store (Modules 1–6).
 * Persists structured case state into Node.js 22 `node:sqlite` (`InvestigationDatabase`)
 * and immutable binary assets (original photographs, rectified maps, report PDFs) on disk.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CONTEXT_CATEGORIES,
  extractGroundedCandidatesFromNote,
  reconstructTimelineFromContext,
  runDeterministicTierA,
  type ContextCategory,
  type TierAFlag,
} from "./analysis.ts";
import { InvestigationDatabase } from "./database.ts";
import { validateConceptDisplayLabel } from "./forensicVocab.ts";
import {
  ALL_ANALYSIS_CATEGORIES,
  extractCandidatesWithGroq,
  getGroqModelName,
  isGroqConfigured,
  runLiveGroqTierB,
  type AnalysisCategory,
  type SemanticGateCaseContext,
} from "./groq.ts";
import { getConfiguredProviders, isAnyLlmConfigured } from "./llmRouter.ts";
import {
  buildSyntheticDemoScene,
  cropExhibitPng,
  decodeImageToCanonicalRgb,
  encodeMaskRgbaPng,
  encodePngRgb,
  inspectUploadedImage,
  rectifyPlanarImage,
  renderAnnotatedPlatePng,
  type SyntheticScene,
} from "./image.ts";
import {
  axisDirectionLabel,
  CORNER_LABELS,
  DEFAULT_RENDER_PX_PER_UNIT,
  estimateHomography,
  evaluateCheckpoints,
  imageToPlane,
  isPointInPolygon,
  normalizeLengthToMeters,
  simulateDistanceUncertainty,
  SpatialValidationError,
  type Correspondence,
  type DistanceUncertaintyResult,
  type HomographySolution,
  type Matrix3x3,
  type UncertaintyConfig,
} from "./math.ts";
import { renderForensicReportPdf, type ReportConfig, type ReportRenderInput } from "./pdfReport.ts";
import { isRoboflowConfigured, runRoboflowSam3Detection, segmentSceneSurfacesWithSam3 } from "./roboflow.ts";
import {
  buildUnifiedTimeline,
  isInvestigatorOrAuthor,
  runCoordinatedNoteExtraction,
  type EventTimeRole,
  type ExtractionCoverageReport,
  type SourceKind,
  type VerificationStatus,
} from "./contextPipeline.ts";
import {
  computeAutoSpatialMapProposal,
  type AutoArchitecturalFeature,
  type AutoSpatialConfidence,
  type SpatialGeometryType,
} from "./autoSpatial.ts";
import {
  runInvestigativeAgentTurn,
  type AgentCaseSnapshot,
  type AgentMessageRecord,
  type AgentStreamCallbacks,
} from "./investigativeAgent.ts";

// ---------------------------------------------------------------------------
// Domain Types
// ---------------------------------------------------------------------------

export interface PhotoRecord {
  photo_id: string;
  ref: string;
  room: string;
  standpoint: string;
  original_filename: string;
  mime_type: "image/png" | "image/jpeg";
  width: number;
  height: number;
  canonical_width: number;
  canonical_height: number;
  exif_orientation: number;
  sha256: string;
  integrity_ok: boolean;
  asset_rel_path: string;
  ingested_by: string;
  ingested_at: string;
  rgb: Uint8Array | null;
  pngBytes: Buffer;
}

export interface DetectionRecord {
  ref: string;
  photo_id: string;
  label: string;
  canonical_label: string;
  source_model: string;
  disposition: "confirmed" | "unreviewed" | "dismissed";
  dismissal_reason: string | null;
  confidence: number;
  bbox_xyxy: [number, number, number, number];
  anchor_uv: [number, number];
  evidence_ref: string | null;
  mask_path: string | null;
  mask: Uint8Array | null;
  maskPngBytes: Buffer | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
}

export interface EvidenceRecord {
  ref: string;
  label: string;
  description: string;
  creation_source: "promoted_detection" | "manual";
  source_det_ref: string | null;
  photo_refs: string[];
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface NoteRevisionEntry {
  revision: number;
  text: string;
  sha256: string;
  edited_by: string;
  edited_at: string;
}

export interface NoteRecord {
  ref: string;
  revision: number;
  note_type: "observation" | "witness_statement" | "scene_log" | "general";
  author: string;
  text: string;
  created_at: string;
  updated_at: string;
  revisions: NoteRevisionEntry[];
}

export interface ExtractionCandidateRecord {
  candidate_id: string;
  note_ref: string;
  note_revision: number;
  category: ContextCategory;
  content: string;
  source_excerpt: string;
  attribution: string;
  temporal_expression: string | null;
  status: "pending" | "accepted" | "corrected" | "rejected" | "stale";
  rejection_reason: string | null;
  promoted_context_id: string | null;
  extraction_engine: string;
  created_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
}

export interface CaseEntityRecord {
  entity_id: string;
  canonical_name: string;
  aliases: string[];
  role: string;
  attributes: string[];
  source_ref: string;
  source_excerpt: string;
  created_at: string;
}

export interface ConfirmedContextRecord {
  context_id: string;
  category: ContextCategory;
  content: string;
  source_ref: string;
  source_excerpt: string;
  attribution: string;
  temporal_expression: string | null;
  status: "active" | "withdrawn" | "stale";
  created_by: string;
  created_at: string;
  verification_status?: VerificationStatus;
  source_kind?: SourceKind;
  section_heading?: string | null;
  temporal_precision?: "exact" | "approximate" | "interval" | "relative" | "unknown";
  is_timeline_event?: boolean;
  event_time_role?: EventTimeRole;
  needs_review?: boolean;
  review_flag_reason?: string | null;
  note_revision?: number;
}

export interface TimelineRecord {
  ref: string;
  time_label: string;
  precision: "exact" | "approximate" | "interval" | "relative" | "unknown";
  sort_key: string;
  start_minutes: number | null;
  end_minutes: number | null;
  description: string;
  source_ref: string | null;
  attribution: string | null;
  context_id: string | null;
  is_unresolved_window: boolean;
  event_time_role?: EventTimeRole;
  verification_status?: VerificationStatus;
}

export interface AdvisoryFindingRecord {
  suggestion_id: string;
  type: "spatial_inconsistency" | "timeline_contradiction" | "contextual_contradiction";
  severity: "high" | "medium" | "low";
  title: string;
  summary: string;
  evidence_refs: string[];
  alternative_explanation: string;
  human_verification_needed: string;
  source_engine: string;
  review_status: "pending" | "acknowledged" | "not_relevant" | "deferred";
  review_comment: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
}

export interface TierBDiagnostics {
  model: string;
  completed_categories: AnalysisCategory[];
  ineligible_categories: Array<{ category: AnalysisCategory; reason: string }>;
  failed_categories: Array<{ category: AnalysisCategory; error: string }>;
  rejected_by_validator: number;
}

export interface AnalysisSnapshotRecord {
  analysis_id: string;
  created_at: string;
  created_by: string;
  source_fingerprint_sha256: string;
  tier_a_flags: TierAFlag[];
  advisory_findings: AdvisoryFindingRecord[];
  tier_b_mode: "offline_seeded_reference" | "live_groq" | "tier_a_only";
  tier_b_diagnostics?: TierBDiagnostics;
}

export interface OpenQuestionRecord {
  question_id: string;
  title: string;
  current_gap: string;
  recommended_step: string;
  related_refs: string[];
  resolved: boolean;
  resolved_initials: string | null;
  resolved_date: string | null;
  created_at: string;
}

export interface PlaneRevisionRecord {
  plane_revision_id: string;
  plane_id: string;
  revision_number: number;
  status: "draft" | "confirmed";
  calibration_state: "metric_calibrated" | "rectified_unscaled";
  width_m: number | null;
  length_m: number | null;
  aspect_ratio: number | null;
  unit: string;
  created_by: string;
  created_at: string;
}

export interface PlaneEntry {
  plane: {
    plane_id: string;
    case_id: string;
    name: string;
    surface_type: string;
    room: string | null;
    description: string | null;
    current_revision_id: string;
  };
  revisions: PlaneRevisionRecord[];
}

export interface ControlPointRecord {
  image_u: number;
  image_v: number;
  plane_x: number;
  plane_y: number;
  label: string;
}

export interface CheckpointRecord {
  image_u: number;
  image_v: number;
  plane_x: number;
  plane_y: number;
  label: string;
  residual_error: number;
}

export interface CalibrationRevisionWrap {
  revision: {
    calibration_revision_id: string;
    calibration_id: string;
    photo_id: string;
    plane_id: string;
    plane_revision_id: string;
    method: string;
    calibration_state: string;
    unit: string;
    confirmation_status: "draft" | "confirmed";
    quality_state: string;
    pixels_per_unit: number;
    H: Matrix3x3;
    H_inv: Matrix3x3;
    diagnostics: Record<string, unknown>;
    asset_id: string | null;
    asset_url: string | null;
    draft_rectified_url: string;
    created_by: string;
    created_at: string;
  };
  control_points: ControlPointRecord[];
  checkpoints: CheckpointRecord[];
  solution: HomographySolution;
}

export interface CalibrationEntry {
  calibration: {
    calibration_id: string;
    case_id: string;
    photo_id: string;
    plane_id: string;
    current_revision_id: string;
  };
  revisions: CalibrationRevisionWrap[];
}

export interface PositionRevisionRecord {
  position_revision_id: string;
  position_id: string;
  evidence_id: string;
  photo_id: string;
  plane_id: string;
  calibration_revision_id: string;
  image_u: number;
  image_v: number;
  plane_x: number;
  plane_y: number;
  unit: string;
  det_ref: string | null;
  positioning_method: string;
  plane_membership_confirmed: boolean;
  off_plane_flag: boolean;
  off_plane_reason: string | null;
  confirmation_status: "draft" | "confirmed";
  notes: string | null;
  created_by: string;
  created_at: string;
  geometry_type?: SpatialGeometryType;
  plane_geometry?: Array<[number, number]>;
  placement_status?: "mapped" | "off_plane" | "outside_floor_region";
  limitation_note?: string | null;
}

export interface PositionEntry {
  position: {
    position_id: string;
    case_id: string;
    evidence_id: string;
    photo_id: string;
    current_revision_id: string;
  };
  revisions: PositionRevisionRecord[];
}

export interface MeasurementRecord {
  measurement_id: string;
  case_id: string;
  plane_id: string;
  position_revision_id_a: string;
  position_revision_id_b: string;
  measurement_type: string;
  nominal_value: number;
  distance_m: number;
  dx_m: number;
  dy_m: number;
  axis_direction_label: string;
  unit: string;
  uncertainty: DistanceUncertaintyResult | null;
  created_by: string;
  created_at: string;
}

export interface SpatialAsset {
  asset_id: string;
  case_id: string;
  calibration_revision_id: string;
  width: number;
  height: number;
  sha256: string;
  asset_rel_path: string;
  pngBytes: Buffer;
}

export interface ReportRevisionRecord {
  report_revision_id: string;
  report_id: string;
  revision_number: number;
  source_fingerprint_sha256: string;
  is_current_state: boolean;
  page_count: number;
  pdf_size_bytes: number;
  pdf_sha256: string;
  asset_rel_path: string;
  created_by: string;
  created_at: string;
  config: ReportConfig;
  pdfBytes: Buffer;
}

export interface ReportEntry {
  case_id: string;
  report_id: string;
  title: string;
  current_revision_id: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  revisions: ReportRevisionRecord[];
}

export interface CaseRecord {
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
  created_at: string;
  photos: PhotoRecord[];
  detections: DetectionRecord[];
  evidence: EvidenceRecord[];
  notes: NoteRecord[];
  entities: CaseEntityRecord[];
  extractionCandidates: ExtractionCandidateRecord[];
  confirmedContext: ConfirmedContextRecord[];
  extractionCoverageByNote: Record<string, ExtractionCoverageReport>;
  timeline: TimelineRecord[];
  overlappingTimelinePairs: Array<[string, string]>;
  analysisSnapshots: AnalysisSnapshotRecord[];
  openQuestions: OpenQuestionRecord[];
  planes: PlaneEntry[];
  calibrations: CalibrationEntry[];
  positions: PositionEntry[];
  measurements: Array<{ measurement: MeasurementRecord }>;
  autoSpatialMetadata: Record<
    string,
    {
      plane_id: string;
      photo_id: string;
      confidence_level: AutoSpatialConfidence;
      horizon_v: number;
      floor_coverage_ratio: number;
      surface_source: "sam3_surfaces" | "edge_chromatic_fallback";
      observed_floor_polygon_plane: Array<[number, number]>;
      architectural_features: AutoArchitecturalFeature[];
      warnings: string[];
      limitations: string[];
      generated_at: string;
    }
  >;
  exportSelections: Map<
    string,
    { evidence_id: string; position_revision_id: string; selected_by: string; selected_at: string }
  >;
  draftRectifiedPngs: Map<string, Buffer>;
  spatialAssets: Map<string, SpatialAsset>;
  reports: ReportEntry[];
  counters: {
    photo: number;
    detection: number;
    evidence: number;
    note: number;
    context: number;
    candidate: number;
    plane: number;
    calibration: number;
    position: number;
    measurement: number;
    analysis: number;
    question: number;
    report: number;
  };
}

// ---------------------------------------------------------------------------
// Workspace Store Implementation
// ---------------------------------------------------------------------------

export class WorkspaceStore {
  readonly db: InvestigationDatabase;
  readonly cases = new Map<string, CaseRecord>();
  readonly draftScenes = new Map<string, SyntheticScene>();
  readonly draftCalibrations = new Map<
    string,
    {
      calibration_id: string;
      scene_id: string;
      solution: HomographySolution;
      rectPngBytes: Buffer;
      rectWidth: number;
      rectHeight: number;
      pixelsPerUnit: number;
      planeWidth: number;
      planeLength: number;
    }
  >();

  constructor(opts?: { dbPath?: string; assetsDir?: string | null; seedIfEmpty?: boolean }) {
    const dbPath = opts?.dbPath ?? ":memory:";
    const assetsDir = opts?.assetsDir ?? null;
    this.db = new InvestigationDatabase(dbPath, assetsDir);
    this.hydrateFromDatabase();
    if (this.cases.size === 0 && opts?.seedIfEmpty === true) {
      this.seedDemoCases();
    }
  }

  /**
   * Explicitly loads the synthetic demonstration cases (CASE-RPT-001 & CASE-MIN-001)
   * on demand via the Demonstration & Testing Facility. Idempotent: existing cases
   * are preserved without overwriting or colliding.
   */
  loadSampleDemoCases(): { loaded_case_ids: string[] } {
    const before = new Set(this.cases.keys());
    this.seedDemoCases();
    const loaded: string[] = [];
    for (const id of ["CASE-RPT-001", "CASE-MIN-001"]) {
      if (!before.has(id) && this.cases.has(id)) {
        loaded.push(id);
      }
    }
    return { loaded_case_ids: loaded };
  }

  listCaseSummaries() {
    return Array.from(this.cases.values()).map((c) => {
      const liveFp = this.computeCaseSourceFingerprint(c);
      const latestAnalysis =
        c.analysisSnapshots.length > 0 ? c.analysisSnapshots[c.analysisSnapshots.length - 1] : null;
      const confirmedCalCount = c.calibrations.filter((cal) =>
        cal.revisions.some((r) => r.revision.confirmation_status === "confirmed")
      ).length;
      const confirmedPosCount = c.positions.filter((pos) =>
        pos.revisions.some((r) => r.confirmation_status === "confirmed" && !r.off_plane_flag)
      ).length;
      const reportCount = c.reports.reduce((acc, r) => acc + r.revisions.length, 0);
      const auditEvents = this.db.listAuditEvents(c.case_id, 1);
      const updatedAt = auditEvents[0]?.created_at ?? c.created_at;
      const isDemoCase =
        c.case_id === "CASE-RPT-001" ||
        c.case_id === "CASE-MIN-001" ||
        c.case_id.startsWith("FIX-");

      return {
        case_id: c.case_id,
        title: c.title,
        subtitle: c.subtitle,
        case_type: c.case_type,
        status: c.status,
        investigator: c.investigator,
        location: c.location,
        created_at: c.created_at,
        updated_at: updatedAt,
        photo_count: c.photos.length,
        detection_count: c.detections.length,
        unreviewed_detection_count: c.detections.filter((d) => d.disposition === "unreviewed").length,
        evidence_count: c.evidence.length,
        plane_count: c.planes.length,
        confirmed_calibration_count: confirmedCalCount,
        confirmed_position_count: confirmedPosCount,
        measurement_count: c.measurements.length,
        note_count: c.notes.length,
        pending_extraction_count: c.extractionCandidates.filter((x) => x.status === "pending").length,
        unverified_context_count: c.confirmedContext.filter(
          (x) =>
            x.status === "active" &&
            x.verification_status !== "investigator_reviewed" &&
            x.verification_status !== "corroborated"
        ).length,
        confirmed_context_count: c.confirmedContext.filter((x) => x.status === "active").length,
        timeline_count: c.timeline.length,
        analysis_count: c.analysisSnapshots.length,
        analysis_is_current: latestAnalysis ? latestAnalysis.source_fingerprint_sha256 === liveFp : false,
        report_count: reportCount,
        open_question_count: c.openQuestions.filter((q) => !q.resolved).length,
        is_demo_case: isDemoCase,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Serialization & SQLite Hydration
  // -------------------------------------------------------------------------

  private persistCase(caseRec: CaseRecord): void {
    const serializable = {
      ...caseRec,
      photos: caseRec.photos.map((p) => ({
        ...p,
        rgb: undefined,
        pngBytes: p.asset_rel_path && this.db.assetsDir ? undefined : p.pngBytes.toString("base64"),
      })),
      detections: caseRec.detections.map((d) => ({
        ...d,
        mask: undefined,
        maskPngBytes: d.maskPngBytes ? d.maskPngBytes.toString("base64") : null,
      })),
      exportSelections: Array.from(caseRec.exportSelections.entries()),
      draftRectifiedPngs: [],
      spatialAssets: Array.from(caseRec.spatialAssets.entries()).map(([k, v]) => [
        k,
        {
          ...v,
          pngBytes: v.asset_rel_path && this.db.assetsDir ? undefined : v.pngBytes.toString("base64"),
        },
      ]),
      reports: caseRec.reports.map((rpt) => ({
        ...rpt,
        revisions: rpt.revisions.map((rev) => ({
          ...rev,
          pdfBytes: rev.asset_rel_path && this.db.assetsDir ? undefined : rev.pdfBytes.toString("base64"),
        })),
      })),
    };

    this.db.saveCaseSnapshot(
      {
        case_id: caseRec.case_id,
        title: caseRec.title,
        subtitle: caseRec.subtitle,
        case_type: caseRec.case_type,
        description: caseRec.description,
        location: caseRec.location,
        incident_window_start: caseRec.incident_window_start,
        incident_window_end: caseRec.incident_window_end,
        status: caseRec.status,
        investigator: caseRec.investigator,
        created_at: caseRec.created_at,
      },
      JSON.stringify(serializable)
    );
  }

  private hydrateFromDatabase(): void {
    const snapshots = this.db.loadAllSnapshots();
    if (snapshots.length === 0) return;

    // Pre-build synthetic scene RGB lookup for fast re-rectification after restart
    const synth1 = buildSyntheticDemoScene(1, "study_overview", "primary");
    const synth2 = buildSyntheticDemoScene(6, "study_side", "side");

    for (const snap of snapshots) {
      try {
        const raw = JSON.parse(snap.payload_json);
        const photos: PhotoRecord[] = (raw.photos ?? []).map((p: Record<string, unknown>) => {
          let pngBytes: Buffer;
          if (typeof p.pngBytes === "string") {
            pngBytes = Buffer.from(p.pngBytes, "base64");
          } else if (typeof p.asset_rel_path === "string") {
            const disk = this.db.readBinaryAsset(p.asset_rel_path);
            pngBytes = disk ?? synth1.pngBytes;
          } else {
            pngBytes = synth1.pngBytes;
          }
          let rgb: Uint8Array | null =
            p.sha256 === synth1.sha256 ? synth1.rgb : p.sha256 === synth2.sha256 ? synth2.rgb : null;
          let canonicalWidth = Number(p.canonical_width || p.width || 640);
          let canonicalHeight = Number(p.canonical_height || p.height || 480);
          if (!rgb && pngBytes.length >= 24) {
            try {
              const mime = p.mime_type === "image/jpeg" ? "image/jpeg" : "image/png";
              const decoded = decodeImageToCanonicalRgb(pngBytes, mime, Number(p.exif_orientation || 1));
              rgb = decoded.rgb;
              canonicalWidth = decoded.width;
              canonicalHeight = decoded.height;
            } catch {
              rgb = null;
            }
          }
          return {
            ...(p as unknown as PhotoRecord),
            canonical_width: canonicalWidth,
            canonical_height: canonicalHeight,
            rgb,
            pngBytes,
          };
        });

        const detections: DetectionRecord[] = (raw.detections ?? []).map((d: Record<string, unknown>) => ({
          ...(d as unknown as DetectionRecord),
          mask: null,
          maskPngBytes: typeof d.maskPngBytes === "string" ? Buffer.from(d.maskPngBytes, "base64") : null,
        }));

        const spatialAssets = new Map<string, SpatialAsset>();
        for (const [k, v] of raw.spatialAssets ?? []) {
          let pngBytes: Buffer;
          if (typeof v.pngBytes === "string") {
            pngBytes = Buffer.from(v.pngBytes, "base64");
          } else if (typeof v.asset_rel_path === "string") {
            pngBytes = this.db.readBinaryAsset(v.asset_rel_path) ?? Buffer.alloc(0);
          } else {
            pngBytes = Buffer.alloc(0);
          }
          spatialAssets.set(k, { ...v, pngBytes });
        }

        const reports: ReportEntry[] = (raw.reports ?? []).map((rpt: ReportEntry) => ({
          ...rpt,
          revisions: (rpt.revisions ?? []).map((rev: unknown) => {
            const r = rev as Record<string, unknown>;
            let pdfBytes: Buffer;
            if (typeof r.pdfBytes === "string") {
              pdfBytes = Buffer.from(r.pdfBytes, "base64");
            } else if (typeof r.asset_rel_path === "string") {
              pdfBytes = this.db.readBinaryAsset(r.asset_rel_path) ?? Buffer.alloc(0);
            } else {
              pdfBytes = Buffer.alloc(0);
            }
            return { ...(r as unknown as ReportRevisionRecord), pdfBytes };
          }),
        }));

        const caseRec: CaseRecord = {
          ...raw,
          entities: (Array.isArray(raw.entities) ? raw.entities : []).filter(
            (e: CaseEntityRecord) =>
              !isInvestigatorOrAuthor(
                e.canonical_name,
                e.aliases ?? [],
                e.role ?? "involved_individual",
                raw.investigator ?? "",
                raw.investigator
              )
          ),
          extractionCoverageByNote: raw.extractionCoverageByNote ?? {},
          autoSpatialMetadata: raw.autoSpatialMetadata ?? {},
          photos,
          detections,
          exportSelections: new Map(raw.exportSelections ?? []),
          draftRectifiedPngs: new Map(),
          spatialAssets,
          reports,
        };
        this.cases.set(caseRec.case_id, caseRec);
      } catch {
        // Ignore malformed snapshot rows
      }
    }
  }

  // -------------------------------------------------------------------------
  // Seed Representative Synthetic Cases (Complete 5-Module + Minimal Intake)
  // -------------------------------------------------------------------------

  private seedDemoCases(): void {
    const actor = "Det. A. Rao";
    const now = "2026-11-11T09:30:00.000Z";

    if (!this.cases.has("CASE-RPT-001")) {

    const scene1 = buildSyntheticDemoScene(1, "study_overview", "primary");
    const scene2 = buildSyntheticDemoScene(6, "study_side", "side");

    const decoyMask = new Uint8Array(640 * 480);
    for (let y = 392; y < 416; y++) {
      for (let x = 486; x < 534; x++) {
        decoyMask[y * 640 + x] = 1;
      }
    }
    const shadowMask = new Uint8Array(640 * 480);
    for (let y = 90; y < 130; y++) {
      for (let x = 90; x < 140; x++) {
        shadowMask[y * 640 + x] = 1;
      }
    }

    const p1Path = "cases/CASE-RPT-001/photos/originals/IMG_001_original.png";
    const p2Path = "cases/CASE-RPT-001/photos/originals/IMG_002_original.png";

    const p1: PhotoRecord = {
      photo_id: "IMG_001",
      ref: "photo.IMG_001",
      room: "study",
      standpoint: "South threshold looking north across study floor (1.45 m elevation)",
      original_filename: "study_floor_overview.png",
      mime_type: "image/png",
      width: 640,
      height: 480,
      canonical_width: 640,
      canonical_height: 480,
      exif_orientation: 1,
      sha256: scene1.sha256,
      integrity_ok: true,
      asset_rel_path: p1Path,
      ingested_by: actor,
      ingested_at: now,
      rgb: scene1.rgb,
      pngBytes: scene1.pngBytes,
    };

    const p2: PhotoRecord = {
      photo_id: "IMG_002",
      ref: "photo.IMG_002",
      room: "study",
      standpoint: "East bookcase angle looking southwest toward doorway (EXIF 6 rotated)",
      original_filename: "study_east_angle.png",
      mime_type: "image/png",
      width: 480,
      height: 640,
      canonical_width: 640,
      canonical_height: 480,
      exif_orientation: 6,
      sha256: scene2.sha256,
      integrity_ok: true,
      asset_rel_path: p2Path,
      ingested_by: actor,
      ingested_at: now,
      rgb: scene2.rgb,
      pngBytes: scene2.pngBytes,
    };

    const d1 = scene1.detections.d1;
    const d2 = scene1.detections.d2;

    const detections: DetectionRecord[] = [
      {
        ref: "det.D001",
        photo_id: p1.photo_id,
        label: "Folding Knife",
        canonical_label: "knife",
        source_model: "facebook/sam3 (synthetic fixture)",
        disposition: "confirmed",
        dismissal_reason: null,
        confidence: 0.94,
        bbox_xyxy: d1.bbox_xyxy,
        anchor_uv: d1.anchor_uv,
        evidence_ref: "evidence.E1",
        mask_path: "masks/det.D001.png",
        mask: d1.mask,
        maskPngBytes: encodeMaskRgbaPng(d1.mask, 640, 480, [30, 58, 95, 110]),
        reviewed_by: actor,
        reviewed_at: now,
      },
      {
        ref: "det.D002",
        photo_id: p1.photo_id,
        label: "Leather Wallet",
        canonical_label: "wallet",
        source_model: "facebook/sam3 (synthetic fixture)",
        disposition: "confirmed",
        dismissal_reason: null,
        confidence: 0.91,
        bbox_xyxy: d2.bbox_xyxy,
        anchor_uv: d2.anchor_uv,
        evidence_ref: "evidence.E2",
        mask_path: "masks/det.D002.png",
        mask: d2.mask,
        maskPngBytes: encodeMaskRgbaPng(d2.mask, 640, 480, [30, 58, 95, 110]),
        reviewed_by: actor,
        reviewed_at: now,
      },
      {
        ref: "det.D003",
        photo_id: p1.photo_id,
        label: "Floor Debris / Object Candidate",
        canonical_label: "miscellaneous_object",
        source_model: "facebook/sam3 (synthetic fixture)",
        disposition: "unreviewed",
        dismissal_reason: null,
        confidence: 0.62,
        bbox_xyxy: [484, 390, 536, 418],
        anchor_uv: [510, 416],
        evidence_ref: null,
        mask_path: "masks/det.D003.png",
        mask: decoyMask,
        maskPngBytes: encodeMaskRgbaPng(decoyMask, 640, 480, [146, 64, 14, 110]),
        reviewed_by: null,
        reviewed_at: null,
      },
      {
        ref: "det.D004",
        photo_id: p2.photo_id,
        label: "Wall Molding Shadow",
        canonical_label: "scene_context",
        source_model: "facebook/sam3 (synthetic fixture)",
        disposition: "dismissed",
        dismissal_reason: "Confirmed architectural shadow from doorway lamp; not physical evidence.",
        confidence: 0.58,
        bbox_xyxy: [90, 90, 140, 130],
        anchor_uv: [115, 130],
        evidence_ref: null,
        mask_path: "masks/det.D004.png",
        mask: shadowMask,
        maskPngBytes: encodeMaskRgbaPng(shadowMask, 640, 480, [120, 125, 135, 90]),
        reviewed_by: actor,
        reviewed_at: now,
      },
    ];

    const n1TextRev1 =
      "At 2026-11-10 21:15, Witness A observed the study doorway locked from outside with no movement near the study desk.";
    const n1TextRev2 =
      "At 2026-11-10 21:15, Witness A observed the study doorway locked from outside with no movement near the study desk. Suspected reddish stain noted near study doorway beside Folding Knife; requires laboratory serology.";
    const n2Text =
      "Between 21:10 and 21:20 on 2026-11-10, Witness B observed an individual moving inside the study near the doorway.";
    const n3Text =
      "About 10 minutes later, first responder secured the perimeter; exact lock-tamper time remains unknown.";

    const confirmedContext: ConfirmedContextRecord[] = [
      {
        context_id: "context.C1",
        category: "witness_statement",
        content: "Witness A observed the study doorway locked from outside with no movement at 2026-11-10 21:15.",
        source_ref: "note.N1",
        source_excerpt: "At 2026-11-10 21:15, Witness A observed the study doorway locked from outside with no movement near the study desk.",
        attribution: "Witness A",
        temporal_expression: "2026-11-10 21:15",
        status: "active",
        created_by: actor,
        created_at: now,
      },
      {
        context_id: "context.C2",
        category: "uncertainty",
        content: "Suspected reddish stain near study doorway requires serology confirmation; visual inspection cannot establish biological origin.",
        source_ref: "note.N1",
        source_excerpt: "Suspected reddish stain noted near study doorway beside Folding Knife; requires laboratory serology.",
        attribution: actor,
        temporal_expression: null,
        status: "active",
        created_by: actor,
        created_at: now,
      },
      {
        context_id: "context.C3",
        category: "witness_statement",
        content: "Witness B observed an individual moving inside the study near the doorway between 21:10 and 21:20 on 2026-11-10.",
        source_ref: "note.N2",
        source_excerpt: n2Text,
        attribution: "Witness B",
        temporal_expression: "2026-11-10 21:10 - 21:20",
        status: "active",
        created_by: "Sgt. K. Nair",
        created_at: now,
      },
      {
        context_id: "context.C4",
        category: "procedural_action",
        content: "About 10 minutes later, first responder secured the study perimeter; exact lock-tamper time remains unknown.",
        source_ref: "note.N3",
        source_excerpt: n3Text,
        attribution: actor,
        temporal_expression: "About 10 minutes later",
        status: "active",
        created_by: actor,
        created_at: now,
      },
    ];

    const recon = reconstructTimelineFromContext(confirmedContext);

    const case1: CaseRecord = {
      case_id: "CASE-RPT-001",
      title: "Study Room Forced Entry & Evidence Mapping",
      subtitle: "Residential Study Scene · Calibrated Planar Reconstruction & Evidentiary Review",
      case_type: "forced_entry_investigation",
      description:
        "Synthetic 5-module reference investigation integrating original scene photography, investigator-reviewed object detections, calibrated 4.0 m × 3.0 m planar floor reconstruction with correlated Monte Carlo uncertainty, versioned field notes, deterministic timeline reconstruction, and segregated consistency review.",
      location: "Residential Study (Ground Floor North Wing)",
      incident_window_start: "2026-11-10 21:05",
      incident_window_end: "2026-11-10 21:35",
      status: "open",
      investigator: actor,
      created_at: now,
      photos: [p1, p2],
      detections,
      evidence: [
        {
          ref: "evidence.E1",
          label: "Folding Knife",
          description: "Brushed-steel folding knife with dark anodized handle recovered on the northwest study floorboards, 1.20 m east of the west wall.",
          creation_source: "promoted_detection",
          source_det_ref: "det.D001",
          photo_refs: [p1.ref],
          created_by: actor,
          created_at: now,
          updated_at: now,
        },
        {
          ref: "evidence.E2",
          label: "Leather Wallet",
          description: "Dark stitched leather bifold wallet recovered on the woven study rug southeast of the folding knife.",
          creation_source: "promoted_detection",
          source_det_ref: "det.D002",
          photo_refs: [p1.ref],
          created_by: actor,
          created_at: now,
          updated_at: now,
        },
        {
          ref: "evidence.E3",
          label: "Suspected Reddish Stain (Manual Swab)",
          description: "Uncertain reddish stain cluster observed near the study doorway threshold; swabbed manually for forensic serology. Visual inspection does not confirm blood.",
          creation_source: "manual",
          source_det_ref: null,
          photo_refs: [p1.ref],
          created_by: actor,
          created_at: now,
          updated_at: now,
        },
      ],
      notes: [
        {
          ref: "note.N1",
          revision: 2,
          note_type: "witness_statement",
          author: actor,
          text: n1TextRev2,
          created_at: "2026-11-10T21:45:00.000Z",
          updated_at: "2026-11-10T22:10:00.000Z",
          revisions: [
            {
              revision: 1,
              text: n1TextRev1,
              sha256: createHash("sha256").update(n1TextRev1).digest("hex"),
              edited_by: actor,
              edited_at: "2026-11-10T21:45:00.000Z",
            },
            {
              revision: 2,
              text: n1TextRev2,
              sha256: createHash("sha256").update(n1TextRev2).digest("hex"),
              edited_by: actor,
              edited_at: "2026-11-10T22:10:00.000Z",
            },
          ],
        },
        {
          ref: "note.N2",
          revision: 1,
          note_type: "witness_statement",
          author: "Sgt. K. Nair",
          text: n2Text,
          created_at: "2026-11-10T22:02:00.000Z",
          updated_at: "2026-11-10T22:02:00.000Z",
          revisions: [
            {
              revision: 1,
              text: n2Text,
              sha256: createHash("sha256").update(n2Text).digest("hex"),
              edited_by: "Sgt. K. Nair",
              edited_at: "2026-11-10T22:02:00.000Z",
            },
          ],
        },
        {
          ref: "note.N3",
          revision: 1,
          note_type: "scene_log",
          author: actor,
          text: n3Text,
          created_at: "2026-11-10T22:20:00.000Z",
          updated_at: "2026-11-10T22:20:00.000Z",
          revisions: [
            {
              revision: 1,
              text: n3Text,
              sha256: createHash("sha256").update(n3Text).digest("hex"),
              edited_by: actor,
              edited_at: "2026-11-10T22:20:00.000Z",
            },
          ],
        },
      ],
      extractionCandidates: [
        {
          candidate_id: "CAND001",
          note_ref: "note.N3",
          note_revision: 1,
          category: "access_and_entry",
          content: "Exact lock-tamper time for the study doorway remains unestablished.",
          source_excerpt: "exact lock-tamper time remains unknown.",
          attribution: actor,
          temporal_expression: null,
          status: "pending",
          rejection_reason: null,
          promoted_context_id: null,
          extraction_engine: "deterministic_offline_extractor_v1",
          created_at: now,
          reviewed_by: null,
          reviewed_at: null,
        },
      ],
      confirmedContext,
      timeline: recon.events,
      overlappingTimelinePairs: recon.overlapping_pairs,
      analysisSnapshots: [],
      openQuestions: [
        {
          question_id: "UQ-01",
          title: "Reconcile 21:15 Doorway Occupancy Discrepancy",
          current_gap: "Witness A (note.N1) states the doorway was locked with no movement at 21:15, while Witness B (note.N2) reports movement inside between 21:10 and 21:20.",
          recommended_step: "Verify both witnesses' phone/watch clock drift against network time and confirm sightlines from hallway vantage points.",
          related_refs: ["note.N1", "note.N2", "timeline.T1", "timeline.T2"],
          resolved: false,
          resolved_initials: null,
          resolved_date: null,
          created_at: now,
        },
        {
          question_id: "UQ-02",
          title: "Laboratory Serology on Suspected Reddish Stain (evidence.E3)",
          current_gap: "Visual photography cannot establish whether evidence.E3 is blood, ink, or household residue.",
          recommended_step: "Await presumptive Kastle-Meyer / forensic laboratory serology report before referencing biological origin.",
          related_refs: ["evidence.E3", "note.N1"],
          resolved: false,
          resolved_initials: null,
          resolved_date: null,
          created_at: now,
        },
        {
          question_id: "UQ-03",
          title: "Complete Investigator Disposition on Candidate det.D003",
          current_gap: "Machine detection det.D003 on photo.IMG_001 remains unreviewed and is excluded from confirmed evidence & reports.",
          recommended_step: "Inspect foreground floor object in photo.IMG_001 and either confirm/promote or dismiss with an audit reason.",
          related_refs: ["det.D003", "photo.IMG_001"],
          resolved: false,
          resolved_initials: null,
          resolved_date: null,
          created_at: now,
        },
        {
          question_id: "UQ-04",
          title: "Complete Physical Tape-Measure Validation (Module 3 Phase S10)",
          current_gap: "Planar homography accuracy is synthetically verified; physical tape-measure mock-scene verification has not yet been executed.",
          recommended_step: "Record independent tape-measured distances on physical scene surface and compare blindly against calibrated planar measurements.",
          related_refs: ["PL001", "MEAS001"],
          resolved: false,
          resolved_initials: null,
          resolved_date: null,
          created_at: now,
        },
      ],
      planes: [],
      calibrations: [],
      positions: [],
      measurements: [],
      entities: [],
      extractionCoverageByNote: {},
      autoSpatialMetadata: {},
      exportSelections: new Map(),
      draftRectifiedPngs: new Map(),
      spatialAssets: new Map(),
      reports: [],
      counters: {
        photo: 2,
        detection: 4,
        evidence: 3,
        note: 3,
        context: 4,
        candidate: 1,
        plane: 0,
        calibration: 0,
        position: 0,
        measurement: 0,
        analysis: 0,
        question: 4,
        report: 0,
      },
    };

    this.cases.set(case1.case_id, case1);
    this.persistCase(case1);

    // Register original photos as immutable managed assets
    this.db.persistBinaryAsset({
      asset_key: `${case1.case_id}::${p1.photo_id}`,
      case_id: case1.case_id,
      category: "photo_original",
      relative_path: p1.asset_rel_path,
      bytes: p1.pngBytes,
      mime_type: p1.mime_type,
      immutable: true,
    });
    this.db.persistBinaryAsset({
      asset_key: `${case1.case_id}::${p2.photo_id}`,
      case_id: case1.case_id,
      category: "photo_original",
      relative_path: p2.asset_rel_path,
      bytes: p2.pngBytes,
      mime_type: p2.mime_type,
      immutable: true,
    });

    // Seed confirmed floor plane, calibration with checkpoint, confirmed positions, export selections, MC measurement
    const { plane } = this.createPlane(case1.case_id, {
      name: "Study Floor",
      surface_type: "floor",
      room: "study",
      calibration_state: "metric_calibrated",
      width: scene1.plane_width_m,
      length: scene1.plane_length_m,
      unit: "m",
      confirm: true,
      actor,
    });

    const planeCorners: Array<[number, number]> = [
      [0, 0],
      [scene1.plane_width_m, 0],
      [scene1.plane_width_m, scene1.plane_length_m],
      [0, scene1.plane_length_m],
    ];
    const corrs = scene1.corners_uv.map(([u, v], idx) => ({
      u,
      v,
      x: planeCorners[idx][0],
      y: planeCorners[idx][1],
      label: CORNER_LABELS[idx],
    }));

    const calDraft = this.createCalibrationDraft(case1.case_id, {
      photo_id: p1.photo_id,
      plane_id: plane.plane_id,
      correspondences: corrs,
      actor,
    });

    this.addCheckpoint(case1.case_id, calDraft.revision.calibration_revision_id, {
      u: d1.anchor_uv[0],
      v: d1.anchor_uv[1],
      x: d1.true_plane_xy[0],
      y: d1.true_plane_xy[1],
      label: "CP1",
    });

    const calConf = this.confirmCalibration(case1.case_id, calDraft.revision.calibration_revision_id, {
      actor,
      pixels_per_unit: DEFAULT_RENDER_PX_PER_UNIT,
    });

    const pos1 = this.createPositionDraft(case1.case_id, {
      evidence_id: "evidence.E1",
      calibration_revision_id: calConf.revision.calibration_revision_id,
      image_u: d1.anchor_uv[0],
      image_v: d1.anchor_uv[1],
      det_ref: "det.D001",
      positioning_method: "contact_point",
      plane_membership_confirmed: true,
      actor,
    });
    this.confirmPosition(case1.case_id, pos1.revision.position_revision_id, true);

    const pos2 = this.createPositionDraft(case1.case_id, {
      evidence_id: "evidence.E2",
      calibration_revision_id: calConf.revision.calibration_revision_id,
      image_u: d2.anchor_uv[0],
      image_v: d2.anchor_uv[1],
      det_ref: "det.D002",
      positioning_method: "contact_point",
      plane_membership_confirmed: true,
      actor,
    });
    this.confirmPosition(case1.case_id, pos2.revision.position_revision_id, true);

    this.selectExportPosition(case1.case_id, "evidence.E1", pos1.revision.position_revision_id, actor);
    this.selectExportPosition(case1.case_id, "evidence.E2", pos2.revision.position_revision_id, actor);

    this.measurePositions(case1.case_id, {
      position_revision_id_a: pos1.revision.position_revision_id,
      position_revision_id_b: pos2.revision.position_revision_id,
      include_uncertainty: true,
      uncertainty_config: { n_samples: 200, seed: 42 },
      save: true,
      actor,
    });

    // Run initial deterministic + seeded advisory analysis snapshot
    this.runCaseAnalysis(case1.case_id, {
      actor,
      seedDemoAdvisory: [
        {
          suggestion_id: "S001",
          type: "timeline_contradiction",
          severity: "medium",
          title: "Reported Study Doorway Activity Discrepancy (21:10–21:20 Window)",
          summary:
            "Witness A's statement (timeline.T2, 21:15) states the study doorway was locked from outside with no movement, whereas Witness B (timeline.T1, 21:10–21:20) reports observing an individual moving inside near the doorway.",
          evidence_refs: ["timeline.T1", "timeline.T2", "note.N1", "note.N2"],
          alternative_explanation:
            "Uncalibrated personal timepiece offset (5–10 minutes) between witnesses, or brief interior movement occurring before/after Witness A's momentary check.",
          human_verification_needed:
            "Confirm both witnesses' clock references, sightline obstructions, and whether a secondary entrance existed.",
          source_engine: "Seeded Reference Advisory (Groq openai/gpt-oss-120b contract)",
          review_status: "pending",
          review_comment: null,
          reviewed_by: null,
          reviewed_at: null,
        },
      ],
    });
    }

    // Case 2: Minimal incomplete intake case (verifies graceful degradation with zero fabrication)
    if (!this.cases.has("CASE-MIN-001")) {
    const minNoteText =
      "Initial dispatch log recorded at 08:40; awaiting crime scene photographs, planar calibration, and physical laboratory swabs.";
    const case2: CaseRecord = {
      case_id: "CASE-MIN-001",
      title: "Minimal Preliminary Intake Case",
      subtitle: "Preliminary Dispatch Record · Incomplete Evidence & Scene Media",
      case_type: "preliminary_intake",
      description:
        "Incomplete intake case demonstrating strict zero-fabrication degradation across all workspaces and PDF dossier generation when photographs, spatial planes, timeline, and analysis have not yet been logged.",
      location: "Pending Scene Dispatch Verification",
      incident_window_start: null,
      incident_window_end: null,
      status: "open",
      investigator: "Det. B. Sen",
      created_at: now,
      photos: [],
      detections: [],
      evidence: [],
      notes: [
        {
          ref: "note.N1",
          revision: 1,
          note_type: "general",
          author: "Det. B. Sen",
          text: minNoteText,
          created_at: now,
          updated_at: now,
          revisions: [
            {
              revision: 1,
              text: minNoteText,
              sha256: createHash("sha256").update(minNoteText).digest("hex"),
              edited_by: "Det. B. Sen",
              edited_at: now,
            },
          ],
        },
      ],
      extractionCandidates: [],
      confirmedContext: [],
      timeline: [],
      overlappingTimelinePairs: [],
      analysisSnapshots: [],
      openQuestions: [
        {
          question_id: "UQ-01",
          title: "Ingest Initial Scene Photography",
          current_gap: "No scene photographs have been uploaded to CASE-MIN-001 yet.",
          recommended_step: "Capture and upload unmodified overview plates with reference scale markers.",
          related_refs: ["note.N1"],
          resolved: false,
          resolved_initials: null,
          resolved_date: null,
          created_at: now,
        },
      ],
      planes: [],
      calibrations: [],
      positions: [],
      measurements: [],
      entities: [],
      extractionCoverageByNote: {},
      autoSpatialMetadata: {},
      exportSelections: new Map(),
      draftRectifiedPngs: new Map(),
      spatialAssets: new Map(),
      reports: [],
      counters: {
        photo: 0,
        detection: 0,
        evidence: 0,
        note: 1,
        context: 0,
        candidate: 0,
        plane: 0,
        calibration: 0,
        position: 0,
        measurement: 0,
        analysis: 0,
        question: 1,
        report: 0,
      },
    };
    this.cases.set(case2.case_id, case2);
    this.persistCase(case2);
    }
  }

  // -------------------------------------------------------------------------
  // Case Management & Fixture Import
  // -------------------------------------------------------------------------

  requireCase(caseId: string): CaseRecord {
    const rec = this.cases.get(caseId);
    if (!rec) {
      throw new SpatialValidationError(`Case '${caseId}' not found.`, 404);
    }
    return rec;
  }

  getPhoto(caseRec: CaseRecord, photoId: string): PhotoRecord {
    const ph = caseRec.photos.find((p) => p.photo_id === photoId);
    if (!ph) {
      throw new SpatialValidationError(`Photo '${photoId}' not found in case '${caseRec.case_id}'.`, 404);
    }
    return ph;
  }

  createCase(params: {
    case_id?: string;
    title: string;
    subtitle?: string;
    case_type?: string;
    description?: string;
    location?: string;
    investigator?: string;
    incident_window_start?: string | null;
    incident_window_end?: string | null;
  }): CaseRecord {
    const title = String(params.title || "").trim();
    if (!title) throw new SpatialValidationError("Case title is required.");
    let rawId = params.case_id?.trim() || "";
    if (!rawId) {
      let seq = 1;
      while (
        this.cases.has(`CASE-${String(seq).padStart(3, "0")}`) ||
        (this.db.assetsDir &&
          fs.existsSync(path.join(this.db.assetsDir, "cases", `CASE-${String(seq).padStart(3, "0")}`)))
      ) {
        seq += 1;
      }
      rawId = `CASE-${String(seq).padStart(3, "0")}`;
    }
    if (!/^[A-Za-z0-9._-]{2,64}$/.test(rawId)) {
      throw new SpatialValidationError("Case ID must use alphanumeric, dash, underscore, or dot characters.");
    }
    if (this.cases.has(rawId)) {
      throw new SpatialValidationError(`Case '${rawId}' already exists.`, 409);
    }
    const now = new Date().toISOString();
    const rec: CaseRecord = {
      case_id: rawId,
      title,
      subtitle: String(params.subtitle || "").trim(),
      case_type: String(params.case_type || "general_investigation").trim(),
      description: String(params.description || "Newly created case record awaiting field documentation.").trim(),
      location: String(params.location || "Unspecified Scene Location").trim(),
      incident_window_start: params.incident_window_start ?? null,
      incident_window_end: params.incident_window_end ?? null,
      status: "open",
      investigator: String(params.investigator || "Lead Investigator").trim(),
      created_at: now,
      photos: [],
      detections: [],
      evidence: [],
      notes: [],
      entities: [],
      extractionCandidates: [],
      confirmedContext: [],
      extractionCoverageByNote: {},
      timeline: [],
      overlappingTimelinePairs: [],
      analysisSnapshots: [],
      openQuestions: [],
      planes: [],
      calibrations: [],
      positions: [],
      measurements: [],
      autoSpatialMetadata: {},
      exportSelections: new Map(),
      draftRectifiedPngs: new Map(),
      spatialAssets: new Map(),
      reports: [],
      counters: {
        photo: 0,
        detection: 0,
        evidence: 0,
        note: 0,
        context: 0,
        candidate: 0,
        plane: 0,
        calibration: 0,
        position: 0,
        measurement: 0,
        analysis: 0,
        question: 0,
        report: 0,
      },
    };
    this.cases.set(rec.case_id, rec);
    this.persistCase(rec);
    this.db.appendAuditEvent({
      case_id: rec.case_id,
      entity_type: "case",
      entity_ref: rec.case_id,
      action: "created",
      actor: rec.investigator,
      details: { title: rec.title },
    });
    return rec;
  }

  updateCaseMetadata(
    caseId: string,
    params: {
      title?: string;
      subtitle?: string;
      case_type?: string;
      location?: string;
      description?: string;
      status?: "open" | "under_review" | "closed";
      investigator?: string;
      incident_window_start?: string | null;
      incident_window_end?: string | null;
      actor?: string;
    }
  ): CaseRecord {
    const rec = this.requireCase(caseId);
    if (params.title !== undefined) {
      const t = String(params.title).trim();
      if (!t) throw new SpatialValidationError("Case title cannot be empty.");
      rec.title = t;
    }
    if (params.subtitle !== undefined) rec.subtitle = String(params.subtitle).trim();
    if (params.case_type !== undefined && String(params.case_type).trim()) {
      rec.case_type = String(params.case_type).trim();
    }
    if (params.location !== undefined && String(params.location).trim()) {
      rec.location = String(params.location).trim();
    }
    if (params.description !== undefined) rec.description = String(params.description).trim();
    if (params.investigator !== undefined && String(params.investigator).trim()) {
      rec.investigator = String(params.investigator).trim();
    }
    if (params.status !== undefined) {
      if (!["open", "under_review", "closed"].includes(params.status)) {
        throw new SpatialValidationError("Case status must be 'open', 'under_review', or 'closed'.");
      }
      rec.status = params.status;
    }
    if (params.incident_window_start !== undefined) {
      rec.incident_window_start = params.incident_window_start ? String(params.incident_window_start).trim() : null;
    }
    if (params.incident_window_end !== undefined) {
      rec.incident_window_end = params.incident_window_end ? String(params.incident_window_end).trim() : null;
    }
    this.persistCase(rec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "case",
      entity_ref: caseId,
      action: "updated_metadata",
      actor: params.actor ?? rec.investigator,
      details: { title: rec.title, status: rec.status, location: rec.location },
    });
    return rec;
  }

  deleteCase(caseId: string): boolean {
    this.requireCase(caseId);
    this.cases.delete(caseId);
    return this.db.deleteCase(caseId);
  }

  /**
   * Import one of the canonical JSON fixtures from `/cases/<fixtureId>.json` (e.g. C0..C14)
   * into the SQLite workspace so investigators can inspect & audit real project benchmark cases.
   */
  importCaseFixture(fixturesDir: string, fixtureName: string): CaseRecord {
    const clean = fixtureName.replace(/\.json$/i, "");
    if (!/^C\d{1,2}$/.test(clean)) {
      throw new SpatialValidationError(`Invalid fixture name '${fixtureName}'. Expected C0–C14.`);
    }
    const filePath = path.join(fixturesDir, `${clean}.json`);
    if (!fs.existsSync(filePath)) {
      throw new SpatialValidationError(`Fixture '${clean}.json' not found.`, 404);
    }
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const caseId = `FIX-${clean}`;
    if (this.cases.has(caseId)) {
      return this.cases.get(caseId)!;
    }
    const now = new Date().toISOString();
    const rec = this.createCase({
      case_id: caseId,
      title: raw.case?.title || `Benchmark Fixture ${clean}`,
      subtitle: `Imported Canonical Fixture (${clean}.json · ${raw.case?.type || "case"})`,
      case_type: raw.case?.type || "benchmark_fixture",
      description: `Imported directly from canonical Module 1 benchmark fixture cases/${clean}.json (original case ID: ${raw.case?.id ?? clean}).`,
      location: Array.isArray(raw.case?.rooms_covered) ? raw.case.rooms_covered.join(", ") : "Fixture Scene",
      incident_window_start: raw.case?.incident_window?.start ?? null,
      incident_window_end: raw.case?.incident_window?.end ?? null,
      investigator: "Fixture Importer",
    });

    // Import notes
    for (const n of raw.notes ?? []) {
      rec.counters.note += 1;
      const text = String(n.text || "");
      rec.notes.push({
        ref: String(n.ref || `note.N${rec.counters.note}`).replace(/^notes\./, "note."),
        revision: 1,
        note_type: n.type === "witness_statement" ? "witness_statement" : "observation",
        author: "Fixture Record",
        text,
        created_at: now,
        updated_at: now,
        revisions: [
          {
            revision: 1,
            text,
            sha256: createHash("sha256").update(text).digest("hex"),
            edited_by: "Fixture Importer",
            edited_at: now,
          },
        ],
      });
    }

    // Import timeline as confirmed context + timeline
    for (const t of raw.timeline ?? []) {
      rec.counters.context += 1;
      rec.confirmedContext.push({
        context_id: `context.C${rec.counters.context}`,
        category: "temporal_information",
        content: String(t.description || ""),
        source_ref: String(t.source || "note.N1"),
        source_excerpt: String(t.description || ""),
        attribution: String(t.source || "Unattributed"),
        temporal_expression: String(t.time || ""),
        status: "active",
        verification_status: "investigator_reviewed",
        created_by: "Fixture Importer",
        created_at: now,
      });
    }
    const recon = reconstructTimelineFromContext(rec.confirmedContext);
    rec.timeline = recon.events;
    rec.overlappingTimelinePairs = recon.overlapping_pairs;

    // Import detections & evidence (with synthetic visual placeholder plate per photo)
    for (const ph of raw.photos ?? []) {
      rec.counters.photo += 1;
      const pid = String(ph.ref || `P${rec.counters.photo}`).replace(/^photos\./, "");
      const synth = buildSyntheticDemoScene(1, `${caseId}_${pid}`, rec.counters.photo % 2 === 1 ? "primary" : "side");
      const relPath = `cases/${caseId}/photos/originals/${pid}_original.png`;
      rec.photos.push({
        photo_id: pid,
        ref: `photo.${pid}`,
        room: String(ph.room || "scene"),
        standpoint: String(ph.view || "Fixture scene view"),
        original_filename: `${pid}.png`,
        mime_type: "image/png",
        width: synth.width,
        height: synth.height,
        canonical_width: synth.width,
        canonical_height: synth.height,
        exif_orientation: 1,
        sha256: synth.sha256,
        integrity_ok: true,
        asset_rel_path: relPath,
        ingested_by: "Fixture Importer",
        ingested_at: now,
        rgb: synth.rgb,
        pngBytes: synth.pngBytes,
      });
      this.db.persistBinaryAsset({
        asset_key: `${caseId}::${pid}`,
        case_id: caseId,
        category: "photo_original",
        relative_path: relPath,
        bytes: synth.pngBytes,
        mime_type: "image/png",
        immutable: true,
      });

      for (const d of ph.detections ?? []) {
        rec.counters.detection += 1;
        const dRef = String(d.ref || `det.D${String(rec.counters.detection).padStart(3, "0")}`);
        rec.detections.push({
          ref: dRef,
          photo_id: pid,
          label: String(d.class || "object"),
          canonical_label: String(d.class || "object"),
          source_model: `fixture/${clean}`,
          disposition: d.disposition === "confirmed" || d.disposition === "dismissed" ? d.disposition : "unreviewed",
          dismissal_reason: d.reason ?? null,
          confidence: Number(d.conf ?? 0.5),
          bbox_xyxy: [220, 210, 290, 260],
          anchor_uv: [255, 260],
          evidence_ref: null,
          mask_path: null,
          mask: null,
          maskPngBytes: null,
          reviewed_by: d.disposition === "unreviewed" ? null : "Fixture Record",
          reviewed_at: d.disposition === "unreviewed" ? null : now,
        });
      }
    }

    for (const ev of raw.evidence ?? []) {
      rec.counters.evidence += 1;
      const eRef = String(ev.ref || `evidence.E${rec.counters.evidence}`);
      rec.evidence.push({
        ref: eRef,
        label: String(ev.label || "Evidence Item"),
        description: `Imported from ${clean}.json${ev.map_ref ? ` (${ev.map_ref})` : ""}`,
        creation_source: ev.det_ref ? "promoted_detection" : "manual",
        source_det_ref: ev.det_ref ?? null,
        photo_refs: ev.photo_ref ? [String(ev.photo_ref).replace(/^photos\./, "photo.")] : [],
        created_by: "Fixture Importer",
        created_at: now,
        updated_at: now,
      });
    }

    this.runCaseAnalysis(caseId, { actor: "Fixture Importer" });
    this.persistCase(rec);
    return rec;
  }

  // -------------------------------------------------------------------------
  // Module 2: Photo Upload, Annotated Plates, Detection Review & Evidence
  // -------------------------------------------------------------------------

  uploadPhoto(
    caseId: string,
    params: {
      filename: string;
      room?: string;
      standpoint?: string;
      data_base64: string;
      actor?: string;
    }
  ): PhotoRecord {
    const caseRec = this.requireCase(caseId);
    const cleanB64 = String(params.data_base64 || "").replace(/^data:image\/[a-zA-Z+]+;base64,/, "");
    const bytes = Buffer.from(cleanB64, "base64");
    const info = inspectUploadedImage(bytes);
    const decoded = decodeImageToCanonicalRgb(bytes, info.mime, info.exifOrientation);
    const sha256 = createHash("sha256").update(bytes).digest("hex");

    caseRec.counters.photo += 1;
    const photoId = `IMG_${String(caseRec.counters.photo).padStart(3, "0")}`;
    const ext = info.mime === "image/png" ? "png" : "jpg";
    const relPath = `cases/${caseId}/photos/originals/${photoId}_original.${ext}`;
    const now = new Date().toISOString();
    const actor = params.actor ?? caseRec.investigator;

    const photo: PhotoRecord = {
      photo_id: photoId,
      ref: `photo.${photoId}`,
      room: String(params.room || "primary_scene").trim(),
      standpoint: String(params.standpoint || "Investigator uploaded scene capture").trim(),
      original_filename: String(params.filename || `${photoId}.${ext}`).trim(),
      mime_type: info.mime,
      width: info.width,
      height: info.height,
      canonical_width: decoded.width,
      canonical_height: decoded.height,
      exif_orientation: info.exifOrientation,
      sha256,
      integrity_ok: true,
      asset_rel_path: relPath,
      ingested_by: actor,
      ingested_at: now,
      rgb: decoded.rgb,
      pngBytes: bytes,
    };

    this.db.persistBinaryAsset({
      asset_key: `${caseId}::${photoId}`,
      case_id: caseId,
      category: "photo_original",
      relative_path: relPath,
      bytes,
      mime_type: info.mime,
      immutable: true,
    });

    caseRec.photos.push(photo);
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "photo",
      entity_ref: photo.ref,
      action: "ingested",
      actor,
      details: {
        filename: photo.original_filename,
        sha256,
        width: photo.width,
        height: photo.height,
        canonical_width: photo.canonical_width,
        canonical_height: photo.canonical_height,
        exif_orientation: photo.exif_orientation,
      },
    });
    return photo;
  }

  getAnnotatedPlateBytes(caseId: string, photoId: string, onlyConfirmed = true): Buffer {
    const caseRec = this.requireCase(caseId);
    const photo = this.getPhoto(caseRec, photoId);
    if (!photo.rgb) {
      return photo.pngBytes;
    }
    const dets = caseRec.detections.filter((d) => d.photo_id === photo.photo_id);
    return renderAnnotatedPlatePng(
      photo.rgb,
      photo.canonical_width,
      photo.canonical_height,
      dets.map((d) => ({
        bbox_xyxy: d.bbox_xyxy,
        anchor_uv: d.anchor_uv,
        disposition: d.disposition,
        mask: d.mask,
      })),
      onlyConfirmed
    );
  }

  getEvidenceCropBytes(caseId: string, evidenceRef: string): Buffer | null {
    const caseRec = this.requireCase(caseId);
    const ev = caseRec.evidence.find((e) => e.ref === evidenceRef);
    if (!ev || !ev.source_det_ref) return null;
    const det = caseRec.detections.find((d) => d.ref === ev.source_det_ref);
    if (!det) return null;
    const photo = caseRec.photos.find((p) => p.photo_id === det.photo_id);
    if (!photo || !photo.rgb) return null;
    return cropExhibitPng(photo.rgb, photo.canonical_width, photo.canonical_height, det.bbox_xyxy, 28);
  }

  reviewDetection(
    caseId: string,
    detRef: string,
    params: { disposition: "confirmed" | "dismissed"; reason?: string; actor?: string }
  ): DetectionRecord {
    const caseRec = this.requireCase(caseId);
    const det = caseRec.detections.find((d) => d.ref === detRef);
    if (!det) throw new SpatialValidationError(`Detection '${detRef}' not found.`, 404);
    const prev = det.disposition;
    if (params.disposition === "dismissed") {
      const reason = String(params.reason || "").trim();
      if (!reason) {
        throw new SpatialValidationError("A non-empty forensic rationale is mandatory when dismissing a detection.");
      }
      det.dismissal_reason = reason;
    } else {
      det.dismissal_reason = null;
    }
    const actor = params.actor ?? caseRec.investigator;
    det.disposition = params.disposition;
    det.reviewed_by = actor;
    det.reviewed_at = new Date().toISOString();

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "detection",
      entity_ref: det.ref,
      action: params.disposition,
      actor,
      details: { previous_disposition: prev, new_disposition: det.disposition, reason: det.dismissal_reason },
    });
    return det;
  }

  promoteDetectionToEvidence(
    caseId: string,
    detRef: string,
    params: { label?: string; description?: string; actor?: string }
  ): EvidenceRecord {
    const caseRec = this.requireCase(caseId);
    const det = caseRec.detections.find((d) => d.ref === detRef);
    if (!det) throw new SpatialValidationError(`Detection '${detRef}' not found.`, 404);
    if (det.disposition !== "confirmed") {
      throw new SpatialValidationError(
        "Authority firewall: unreviewed or dismissed detections cannot be promoted to evidence. Confirm the detection first.",
        409
      );
    }
    if (det.evidence_ref) {
      const existing = caseRec.evidence.find((e) => e.ref === det.evidence_ref);
      if (existing) return existing;
    }

    const now = new Date().toISOString();
    const actor = params.actor ?? caseRec.investigator;
    caseRec.counters.evidence += 1;
    const evRef = `evidence.E${caseRec.counters.evidence}`;
    const ev: EvidenceRecord = {
      ref: evRef,
      label: String(params.label || det.label).trim(),
      description: String(
        params.description || `Promoted from investigator-confirmed detection ${det.ref} on photo.${det.photo_id}.`
      ).trim(),
      creation_source: "promoted_detection",
      source_det_ref: det.ref,
      photo_refs: [`photo.${det.photo_id}`],
      created_by: actor,
      created_at: now,
      updated_at: now,
    };
    det.evidence_ref = evRef;
    caseRec.evidence.push(ev);
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "evidence",
      entity_ref: evRef,
      action: "promoted_from_detection",
      actor,
      details: { det_ref: det.ref, label: ev.label },
    });
    return ev;
  }

  createManualEvidence(
    caseId: string,
    params: { label: string; description: string; photo_ref?: string | null; actor?: string }
  ): EvidenceRecord {
    const caseRec = this.requireCase(caseId);
    const label = String(params.label || "").trim();
    const description = String(params.description || "").trim();
    if (!label) throw new SpatialValidationError("Evidence label is required.");
    const now = new Date().toISOString();
    const actor = params.actor ?? caseRec.investigator;
    caseRec.counters.evidence += 1;
    const evRef = `evidence.E${caseRec.counters.evidence}`;
    const ev: EvidenceRecord = {
      ref: evRef,
      label,
      description: description || "Manually cataloged physical evidence record.",
      creation_source: "manual",
      source_det_ref: null,
      photo_refs: params.photo_ref ? [params.photo_ref] : [],
      created_by: actor,
      created_at: now,
      updated_at: now,
    };
    caseRec.evidence.push(ev);
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "evidence",
      entity_ref: evRef,
      action: "created_manual",
      actor,
      details: { label: ev.label, photo_refs: ev.photo_refs },
    });
    return ev;
  }

  updateEvidence(
    caseId: string,
    evRef: string,
    params: { label?: string; description?: string; add_photo_ref?: string; remove_photo_ref?: string; actor?: string }
  ): EvidenceRecord {
    const caseRec = this.requireCase(caseId);
    const ev = caseRec.evidence.find((e) => e.ref === evRef);
    if (!ev) throw new SpatialValidationError(`Evidence '${evRef}' not found.`, 404);

    if (params.label !== undefined) {
      const safeLabel = validateConceptDisplayLabel(params.label);
      ev.label = safeLabel;
    }
    if (params.description !== undefined) {
      ev.description = String(params.description).trim() || ev.description;
    }
    if (params.add_photo_ref) {
      const refStr = params.add_photo_ref.startsWith("photo.") ? params.add_photo_ref : `photo.${params.add_photo_ref}`;
      const ph = caseRec.photos.find((p) => p.ref === refStr || p.photo_id === params.add_photo_ref);
      if (!ph) throw new SpatialValidationError(`Photo '${params.add_photo_ref}' not found in case.`, 404);
      if (!ev.photo_refs.includes(ph.ref)) {
        ev.photo_refs.push(ph.ref);
      }
    }
    if (params.remove_photo_ref) {
      ev.photo_refs = ev.photo_refs.filter((r) => r !== params.remove_photo_ref);
    }

    const actor = params.actor ?? caseRec.investigator;
    ev.updated_at = new Date().toISOString();
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "evidence",
      entity_ref: ev.ref,
      action: "updated",
      actor,
      details: { label: ev.label, photo_refs: ev.photo_refs },
    });
    return ev;
  }

  deletePhoto(caseId: string, photoId: string): { deleted_photo_id: string } {
    const caseRec = this.requireCase(caseId);
    const photo = this.getPhoto(caseRec, photoId);

    // 1. Remove photo & its detections
    caseRec.photos = caseRec.photos.filter((p) => p.photo_id !== photo.photo_id);
    const removedDetRefs = new Set(
      caseRec.detections.filter((d) => d.photo_id === photo.photo_id).map((d) => d.ref)
    );
    caseRec.detections = caseRec.detections.filter((d) => d.photo_id !== photo.photo_id);

    // 2. Unlink photo/detection references on existing confirmed evidence; remove evidence exclusive to this photo
    const orphanedEvidenceRefs = new Set<string>();
    const keptEvidence: typeof caseRec.evidence = [];
    for (const ev of caseRec.evidence) {
      const hadThisPhoto = ev.photo_refs.includes(photo.ref) || ev.photo_refs.includes(photo.photo_id);
      const sourcedFromRemovedDet = Boolean(ev.source_det_ref && removedDetRefs.has(ev.source_det_ref));
      ev.photo_refs = ev.photo_refs.filter((r) => r !== photo.ref && r !== photo.photo_id);
      if (sourcedFromRemovedDet) {
        ev.source_det_ref = null;
      }
      if ((sourcedFromRemovedDet || hadThisPhoto) && ev.photo_refs.length === 0) {
        orphanedEvidenceRefs.add(ev.ref);
      } else {
        keptEvidence.push(ev);
      }
    }
    caseRec.evidence = keptEvidence;

    // 3. Remove position revisions & calibrations tied to this photo (or removed evidence)
    const removedPosRevIds = new Set<string>();
    const nextPositions: PositionEntry[] = [];
    for (const pe of caseRec.positions) {
      if (orphanedEvidenceRefs.has(pe.position.evidence_id)) {
        for (const r of pe.revisions) removedPosRevIds.add(r.position_revision_id);
        continue;
      }
      const keptRevs = pe.revisions.filter((r) => {
        if (r.photo_id === photo.photo_id) {
          removedPosRevIds.add(r.position_revision_id);
          return false;
        }
        return true;
      });
      if (keptRevs.length > 0) {
        if (!keptRevs.some((r) => r.position_revision_id === pe.position.current_revision_id)) {
          pe.position.current_revision_id = keptRevs[keptRevs.length - 1].position_revision_id;
        }
        nextPositions.push({ position: pe.position, revisions: keptRevs });
      }
    }
    caseRec.positions = nextPositions;

    for (const [evId, sel] of Array.from(caseRec.exportSelections.entries())) {
      if (removedPosRevIds.has(sel.position_revision_id) || orphanedEvidenceRefs.has(evId)) {
        caseRec.exportSelections.delete(evId);
      }
    }

    const removedPlaneIds = new Set<string>();
    const remainingCalibrations: CalibrationEntry[] = [];
    for (const cal of caseRec.calibrations) {
      if (cal.calibration.photo_id === photo.photo_id) {
        for (const revWrap of cal.revisions) {
          caseRec.draftRectifiedPngs.delete(revWrap.revision.calibration_revision_id);
          if (revWrap.revision.asset_id) {
            caseRec.spatialAssets.delete(revWrap.revision.asset_id);
            this.db.deleteManagedAsset(caseId, `${caseId}::${revWrap.revision.asset_id}`);
          }
        }
        removedPlaneIds.add(cal.calibration.plane_id);
      } else {
        remainingCalibrations.push(cal);
      }
    }
    caseRec.calibrations = remainingCalibrations;

    // Remove auto-generated planes tied directly to this photo or orphaned by calibration removal
    for (const [planeId, meta] of Object.entries(caseRec.autoSpatialMetadata)) {
      if (meta.photo_id === photo.photo_id) {
        removedPlaneIds.add(planeId);
        delete caseRec.autoSpatialMetadata[planeId];
      }
    }
    const stillReferencedPlanes = new Set(caseRec.calibrations.map((c) => c.calibration.plane_id));
    const orphanedAutoPlanes = new Set(
      Array.from(removedPlaneIds).filter((pid) => !stillReferencedPlanes.has(pid))
    );
    caseRec.planes = caseRec.planes.filter((p) => !orphanedAutoPlanes.has(p.plane.plane_id));

    caseRec.measurements = caseRec.measurements.filter(
      ({ measurement: m }) =>
        !removedPosRevIds.has(m.position_revision_id_a) &&
        !removedPosRevIds.has(m.position_revision_id_b) &&
        !orphanedAutoPlanes.has(m.plane_id)
    );

    this.db.deleteManagedAsset(caseId, `${caseId}::${photo.photo_id}`);
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "photo",
      entity_ref: photo.ref,
      action: "deleted",
      actor: caseRec.investigator,
      details: { photo_id: photo.photo_id, removed_detections: removedDetRefs.size },
    });
    return { deleted_photo_id: photo.photo_id };
  }

  deleteEvidence(caseId: string, evRef: string): { deleted_evidence_ref: string } {
    const caseRec = this.requireCase(caseId);
    const idx = caseRec.evidence.findIndex((e) => e.ref === evRef);
    if (idx < 0) throw new SpatialValidationError(`Evidence '${evRef}' not found.`, 404);
    const [removed] = caseRec.evidence.splice(idx, 1);

    // Unlink automated detections back to unreviewed, and delete manual mark detections created solely for this exhibit
    const nextDetections = [];
    for (const det of caseRec.detections) {
      const matches =
        det.evidence_ref === evRef || (removed.source_det_ref && det.ref === removed.source_det_ref);
      if (matches) {
        if (
          det.source_model === "investigator_manual_annotation" ||
          det.source_model === "manual"
        ) {
          continue;
        }
        det.evidence_ref = null;
        det.disposition = "unreviewed";
        det.reviewed_by = null;
        det.reviewed_at = null;
      }
      nextDetections.push(det);
    }
    caseRec.detections = nextDetections;

    // Remove spatial positions & measurements referencing this evidence
    const removedPosRevIds = new Set<string>();
    caseRec.positions = caseRec.positions.filter((pe) => {
      if (pe.position.evidence_id === evRef) {
        for (const r of pe.revisions) removedPosRevIds.add(r.position_revision_id);
        return false;
      }
      return true;
    });
    caseRec.measurements = caseRec.measurements.filter(
      ({ measurement: m }) =>
        !removedPosRevIds.has(m.position_revision_id_a) &&
        !removedPosRevIds.has(m.position_revision_id_b)
    );
    caseRec.exportSelections.delete(evRef);

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "evidence",
      entity_ref: evRef,
      action: "deleted",
      actor: caseRec.investigator,
      details: { label: removed.label },
    });
    return { deleted_evidence_ref: evRef };
  }

  /**
   * Executes live Roboflow Serverless SAM 3 concept segmentation against a canonical scene photo.
   * All returned machine detections enter strictly as `disposition: "unreviewed"` behind the
   * Module 2 authority firewall.
   */
  async runSam3Detection(
    caseId: string,
    photoId: string,
    params?: {
      include_contextual?: boolean;
      custom_prompts?: string[];
      confidence_threshold?: number;
      actor?: string;
      fetchImpl?: typeof fetch;
    }
  ): Promise<{
    detections: DetectionRecord[];
    run_summary: {
      backend: string;
      endpoint_host: string;
      vocabulary_version: string;
      prompts_sent: number;
      batch_count: number;
      raw_count: number;
      retained_count: number;
      suppressed_count: number;
      latency_ms: number;
    };
  }> {
    const caseRec = this.requireCase(caseId);
    const photo = this.getPhoto(caseRec, photoId);

    // Send canonical upright PNG when EXIF rotated so returned coordinates align 1:1 with canonical_width/height
    const payloadBytes =
      photo.exif_orientation !== 1 && photo.rgb
        ? encodePngRgb(photo.rgb, photo.canonical_width, photo.canonical_height)
        : photo.pngBytes;

    const result = await runRoboflowSam3Detection({
      imageBytes: payloadBytes,
      imageWidth: photo.canonical_width,
      imageHeight: photo.canonical_height,
      includeContextual: Boolean(params?.include_contextual),
      customPrompts: params?.custom_prompts ?? [],
      confidenceThreshold: params?.confidence_threshold ?? 0.25,
      fetchImpl: params?.fetchImpl,
    });

    const created: DetectionRecord[] = [];
    for (const cand of result.retained) {
      caseRec.counters.detection += 1;
      const detRef = `det.D${String(caseRec.counters.detection).padStart(3, "0")}`;
      const maskPngBytes = cand.mask
        ? encodeMaskRgbaPng(cand.mask, photo.canonical_width, photo.canonical_height, [146, 64, 14, 110])
        : null;
      const det: DetectionRecord = {
        ref: detRef,
        photo_id: photo.photo_id,
        label: cand.display_label,
        canonical_label: cand.canonical_label,
        source_model: "facebook/sam3 (roboflow_serverless)",
        disposition: "unreviewed",
        dismissal_reason: null,
        confidence: cand.confidence,
        bbox_xyxy: cand.bbox_xyxy,
        anchor_uv: cand.anchor_uv,
        evidence_ref: null,
        mask_path: maskPngBytes ? `masks/${detRef}.png` : null,
        mask: cand.mask,
        maskPngBytes,
        reviewed_by: null,
        reviewed_at: null,
      };
      caseRec.detections.push(det);
      created.push(det);
    }

    const actor = params?.actor ?? caseRec.investigator;
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "detection",
      entity_ref: photo.ref,
      action: "sam3_concept_segment_run",
      actor,
      details: {
        backend: result.backend,
        vocabulary_version: result.vocabulary_version,
        prompts_sent: result.prompts_sent,
        batch_count: result.batch_count,
        raw_count: result.raw_count,
        retained_count: result.retained_count,
        suppressed_count: result.suppressed_count,
        latency_ms: result.latency_ms,
      },
    });

    return {
      detections: created,
      run_summary: {
        backend: result.backend,
        endpoint_host: result.endpoint_host,
        vocabulary_version: result.vocabulary_version,
        prompts_sent: result.prompts_sent,
        batch_count: result.batch_count,
        raw_count: result.raw_count,
        retained_count: result.retained_count,
        suppressed_count: result.suppressed_count,
        latency_ms: result.latency_ms,
      },
    };
  }

  /**
   * Allows an investigator to manually annotate a visual bounding region on any scene photo
   * (works fully offline, produces a real mask + exhibit crop + spatial anchor candidate).
   */
  createManualDetection(
    caseId: string,
    photoId: string,
    params: {
      label: string;
      bbox_xyxy: [number, number, number, number];
      anchor_uv?: [number, number];
      auto_confirm?: boolean;
      actor?: string;
    }
  ): DetectionRecord {
    const caseRec = this.requireCase(caseId);
    const photo = this.getPhoto(caseRec, photoId);
    const safeLabel = validateConceptDisplayLabel(params.label);

    const raw = params.bbox_xyxy;
    if (!Array.isArray(raw) || raw.length !== 4 || !raw.every((v) => Number.isFinite(Number(v)))) {
      throw new SpatialValidationError("bbox_xyxy must be a 4-number array [x1, y1, x2, y2].");
    }
    const x1 = Math.max(0, Math.min(photo.canonical_width - 1, Math.round(Math.min(Number(raw[0]), Number(raw[2])))));
    const y1 = Math.max(0, Math.min(photo.canonical_height - 1, Math.round(Math.min(Number(raw[1]), Number(raw[3])))));
    const x2 = Math.max(x1 + 4, Math.min(photo.canonical_width, Math.round(Math.max(Number(raw[0]), Number(raw[2])))));
    const y2 = Math.max(y1 + 4, Math.min(photo.canonical_height, Math.round(Math.max(Number(raw[1]), Number(raw[3])))));

    const anchor: [number, number] =
      Array.isArray(params.anchor_uv) && params.anchor_uv.length === 2
        ? [Number(params.anchor_uv[0]), Number(params.anchor_uv[1])]
        : [Math.round((x1 + x2) / 2), y2];

    const mask = new Uint8Array(photo.canonical_width * photo.canonical_height);
    for (let y = y1; y < y2; y++) {
      const rowOff = y * photo.canonical_width;
      for (let x = x1; x < x2; x++) {
        mask[rowOff + x] = 1;
      }
    }

    caseRec.counters.detection += 1;
    const detRef = `det.D${String(caseRec.counters.detection).padStart(3, "0")}`;
    const actor = params.actor ?? caseRec.investigator;
    const now = new Date().toISOString();
    const confirmed = Boolean(params.auto_confirm);

    const det: DetectionRecord = {
      ref: detRef,
      photo_id: photo.photo_id,
      label: safeLabel,
      canonical_label: safeLabel.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "manual_region",
      source_model: "investigator_manual_annotation",
      disposition: confirmed ? "confirmed" : "unreviewed",
      dismissal_reason: null,
      confidence: 1.0,
      bbox_xyxy: [x1, y1, x2, y2],
      anchor_uv: anchor,
      evidence_ref: null,
      mask_path: `masks/${detRef}.png`,
      mask,
      maskPngBytes: encodeMaskRgbaPng(
        mask,
        photo.canonical_width,
        photo.canonical_height,
        confirmed ? [30, 58, 95, 110] : [146, 64, 14, 110]
      ),
      reviewed_by: confirmed ? actor : null,
      reviewed_at: confirmed ? now : null,
    };

    caseRec.detections.push(det);
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "detection",
      entity_ref: det.ref,
      action: "created_manual_region",
      actor,
      details: { photo_id: photo.photo_id, label: det.label, bbox_xyxy: det.bbox_xyxy, disposition: det.disposition },
    });
    return det;
  }

  // -------------------------------------------------------------------------
  // Module 5 & 4: Versioned Notes, Extraction Firewall & Deterministic Timeline
  // -------------------------------------------------------------------------

  createNote(
    caseId: string,
    params: { text: string; note_type?: NoteRecord["note_type"]; author?: string }
  ): NoteRecord {
    const caseRec = this.requireCase(caseId);
    const text = String(params.text || "").trim();
    if (!text) throw new SpatialValidationError("Note text cannot be empty.");
    const now = new Date().toISOString();
    const author = String(params.author || caseRec.investigator).trim();
    caseRec.counters.note += 1;
    const ref = `note.N${caseRec.counters.note}`;
    const note: NoteRecord = {
      ref,
      revision: 1,
      note_type: params.note_type ?? "observation",
      author,
      text,
      created_at: now,
      updated_at: now,
      revisions: [
        {
          revision: 1,
          text,
          sha256: createHash("sha256").update(text).digest("hex"),
          edited_by: author,
          edited_at: now,
        },
      ],
    };
    caseRec.notes.push(note);
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "note",
      entity_ref: ref,
      action: "created",
      actor: author,
      details: { revision: 1, note_type: note.note_type },
    });
    return note;
  }

  editNote(
    caseId: string,
    noteRef: string,
    params: { text: string; author?: string }
  ): NoteRecord {
    const caseRec = this.requireCase(caseId);
    const note = caseRec.notes.find((n) => n.ref === noteRef);
    if (!note) throw new SpatialValidationError(`Note '${noteRef}' not found.`, 404);
    const newText = String(params.text || "").trim();
    if (!newText) throw new SpatialValidationError("Updated note text cannot be empty.");
    if (newText === note.text) return note;

    const now = new Date().toISOString();
    const actor = String(params.author || caseRec.investigator).trim();
    note.revision += 1;
    note.text = newText;
    note.updated_at = now;
    // Append immutable revision — prior revisions are NEVER altered
    note.revisions.push({
      revision: note.revision,
      text: newText,
      sha256: createHash("sha256").update(newText).digest("hex"),
      edited_by: actor,
      edited_at: now,
    });

    // Mark pending extraction candidates derived from older note revision as stale
    for (const cand of caseRec.extractionCandidates) {
      if (cand.note_ref === note.ref && cand.status === "pending" && cand.note_revision < note.revision) {
        cand.status = "stale";
      }
    }

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "note",
      entity_ref: note.ref,
      action: "edited_new_revision",
      actor,
      details: { revision: note.revision },
    });
    return note;
  }

  extractCandidatesForNote(caseId: string, noteRef: string, actor?: string): ExtractionCandidateRecord[] {
    const caseRec = this.requireCase(caseId);
    const note = caseRec.notes.find((n) => n.ref === noteRef);
    if (!note) throw new SpatialValidationError(`Note '${noteRef}' not found.`, 404);

    const drafts = extractGroundedCandidatesFromNote(note.text, note.note_type, note.author);
    const existingExcerpts = new Set(
      caseRec.extractionCandidates
        .filter((c) => c.note_ref === note.ref && c.note_revision === note.revision && c.status !== "rejected")
        .map((c) => c.source_excerpt)
    );
    const confirmedExcerpts = new Set(
      caseRec.confirmedContext.filter((c) => c.source_ref === note.ref && c.status === "active").map((c) => c.source_excerpt)
    );

    const created: ExtractionCandidateRecord[] = [];
    const now = new Date().toISOString();
    for (const d of drafts) {
      if (existingExcerpts.has(d.source_excerpt) || confirmedExcerpts.has(d.source_excerpt)) continue;
      caseRec.counters.candidate += 1;
      const cand: ExtractionCandidateRecord = {
        candidate_id: `CAND${String(caseRec.counters.candidate).padStart(3, "0")}`,
        note_ref: note.ref,
        note_revision: note.revision,
        category: d.category,
        content: d.content,
        source_excerpt: d.source_excerpt,
        attribution: d.attribution,
        temporal_expression: d.temporal_expression,
        status: "pending",
        rejection_reason: null,
        promoted_context_id: null,
        extraction_engine: "deterministic_offline_extractor_v1",
        created_at: now,
        reviewed_by: null,
        reviewed_at: null,
      };
      caseRec.extractionCandidates.push(cand);
      created.push(cand);
    }

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "extraction",
      entity_ref: note.ref,
      action: "extracted_candidates",
      actor: actor ?? caseRec.investigator,
      details: { count: created.length },
    });
    return created;
  }

  async extractCandidatesForNoteAsync(
    caseId: string,
    noteRef: string,
    opts?: { use_groq?: boolean; actor?: string; fetchImpl?: typeof fetch; stage_only?: boolean }
  ): Promise<{
    candidates: ExtractionCandidateRecord[];
    confirmed_context: ConfirmedContextRecord[];
    entities: CaseEntityRecord[];
    timeline: TimelineRecord[];
    coverage: ExtractionCoverageReport;
    auto_populated_count: number;
    flagged_count: number;
    engine: string;
    model: string | null;
    rejected_ungrounded: number;
    fallback_reason: string | null;
  }> {
    const caseRec = this.requireCase(caseId);
    const note = caseRec.notes.find((n) => n.ref === noteRef);
    if (!note) throw new SpatialValidationError(`Note '${noteRef}' not found.`, 404);

    const actor = opts?.actor ?? caseRec.investigator;
    const result = await runCoordinatedNoteExtraction({
      noteText: note.text,
      noteType: note.note_type,
      author: note.author,
      investigator: caseRec.investigator,
      useGroq: opts?.use_groq !== false,
      fetchImpl: opts?.fetchImpl,
    });

    const now = new Date().toISOString();

    // 1. Merge extracted entities cleanly into caseRec.entities (idempotent by canonical name, excluding investigator/author)
    const entityByKey = new Map<string, CaseEntityRecord>(
      caseRec.entities
        .filter(
          (e) =>
            !isInvestigatorOrAuthor(e.canonical_name, e.aliases, e.role, note.author, caseRec.investigator)
        )
        .map((e) => [e.canonical_name.toLowerCase(), e])
    );
    let entSeq = caseRec.entities.length;
    for (const ent of result.entities) {
      if (isInvestigatorOrAuthor(ent.canonical_name, ent.aliases, ent.role, note.author, caseRec.investigator)) {
        continue;
      }
      const key = ent.canonical_name.trim().toLowerCase();
      if (!key) continue;
      const existing = entityByKey.get(key);
      if (existing) {
        existing.aliases = Array.from(new Set([...existing.aliases, ...ent.aliases]));
        existing.attributes = Array.from(new Set([...existing.attributes, ...ent.attributes]));
        if (existing.role === "involved_individual" && ent.role && ent.role !== "involved_individual") {
          existing.role = ent.role;
        }
      } else {
        entSeq += 1;
        entityByKey.set(key, {
          entity_id: `ENT${String(entSeq).padStart(3, "0")}`,
          canonical_name: ent.canonical_name.trim(),
          aliases: ent.aliases,
          role: ent.role || "involved_individual",
          attributes: ent.attributes,
          source_ref: note.ref,
          source_excerpt: ent.source_excerpt,
          created_at: now,
        });
      }
    }
    caseRec.entities = Array.from(entityByKey.values());
    this.db.replaceCaseEntities(caseId, caseRec.entities);

    // 2. Idempotency: remove previous auto_extracted (unreviewed) entries from this exact note_ref
    // while strictly preserving any investigator_reviewed / corroborated / manually edited records!
    caseRec.confirmedContext = caseRec.confirmedContext.filter(
      (c) =>
        !(
          c.source_ref === note.ref &&
          c.status === "active" &&
          c.verification_status === "auto_extracted"
        )
    );
    // Clear stale pending candidates for this note revision so re-running is cleanly idempotent
    caseRec.extractionCandidates = caseRec.extractionCandidates.filter(
      (c) => !(c.note_ref === note.ref && c.status === "pending")
    );

    // Build set of already investigator-reviewed excerpts from this note so we never duplicate human edits
    const reviewedNormalized = new Set(
      caseRec.confirmedContext
        .filter((c) => c.source_ref === note.ref && c.status === "active" && c.verification_status !== "auto_extracted")
        .map((c) => c.content.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim())
    );

    const createdContext: ConfirmedContextRecord[] = [];
    const flaggedCandidates: ExtractionCandidateRecord[] = [];

    for (const item of result.records) {
      const norm = item.content.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (reviewedNormalized.has(norm)) continue;

      if (opts?.stage_only || item.needs_review) {
        // Stage genuinely ambiguous/ungrounded items for optional investigator verification
        caseRec.counters.candidate += 1;
        const cand: ExtractionCandidateRecord = {
          candidate_id: `CAND${String(caseRec.counters.candidate).padStart(3, "0")}`,
          note_ref: note.ref,
          note_revision: note.revision,
          category: item.category,
          content: item.content,
          source_excerpt: item.source_excerpt,
          attribution: item.attribution,
          temporal_expression: item.temporal_expression,
          status: "pending",
          rejection_reason: null,
          promoted_context_id: null,
          extraction_engine: result.engine,
          created_at: now,
          reviewed_by: null,
          reviewed_at: null,
        };
        caseRec.extractionCandidates.push(cand);
        flaggedCandidates.push(cand);
        if (opts?.stage_only) continue;
      }

      // Auto-populate grounded records directly into active Case Context (`auto_extracted`)
      // so investigators get immediate Case Context + People + Timeline without clicking Approve 100 times!
      if (!item.needs_review) {
        caseRec.counters.context += 1;
        const ctx: ConfirmedContextRecord = {
          context_id: `context.C${caseRec.counters.context}`,
          category: item.category,
          content: item.content,
          source_ref: note.ref,
          source_excerpt: item.source_excerpt,
          attribution: item.attribution,
          temporal_expression: item.temporal_expression,
          status: "active",
          created_by: actor,
          created_at: now,
          verification_status: "auto_extracted",
          source_kind: item.source_kind,
          section_heading: item.section_heading,
          temporal_precision: item.temporal_precision,
          is_timeline_event: item.is_timeline_event,
          event_time_role: item.event_time_role,
          needs_review: false,
          review_flag_reason: null,
          note_revision: note.revision,
        };
        caseRec.confirmedContext.push(ctx);
        createdContext.push(ctx);
      }
    }

    // 3. Rebuild unified chronological timeline immediately!
    const unified = buildUnifiedTimeline(caseRec.confirmedContext);
    caseRec.timeline = unified.events;
    caseRec.overlappingTimelinePairs = unified.overlapping_pairs;
    caseRec.extractionCoverageByNote[note.ref] = result.coverage;

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "extraction",
      entity_ref: note.ref,
      action: "coordinated_extraction_populated",
      actor,
      details: {
        auto_populated: createdContext.length,
        flagged_for_review: flaggedCandidates.length,
        entities: caseRec.entities.length,
        timeline_events: caseRec.timeline.length,
        engine: result.engine,
        coverage_complete: result.coverage.is_complete,
        recovery_attempted: result.coverage.recovery_attempted,
      },
    });

    return {
      candidates: flaggedCandidates,
      confirmed_context: createdContext,
      entities: caseRec.entities,
      timeline: caseRec.timeline,
      coverage: result.coverage,
      auto_populated_count: createdContext.length,
      flagged_count: flaggedCandidates.length,
      engine: result.engine,
      model: result.model,
      rejected_ungrounded: result.coverage.ungrounded_flagged,
      fallback_reason: result.fallback_reason,
    };
  }

  updateContextEntry(
    caseId: string,
    contextId: string,
    params: {
      content?: string;
      category?: ContextCategory;
      attribution?: string;
      temporal_expression?: string | null;
      verification_status?: VerificationStatus;
      is_timeline_event?: boolean;
      actor?: string;
    }
  ): ConfirmedContextRecord {
    const caseRec = this.requireCase(caseId);
    const ctx = caseRec.confirmedContext.find((c) => c.context_id === contextId);
    if (!ctx) throw new SpatialValidationError(`Context entry '${contextId}' not found.`, 404);
    if (typeof params.content === "string" && params.content.trim()) {
      ctx.content = params.content.trim();
    }
    if (params.category && CONTEXT_CATEGORIES.includes(params.category)) {
      ctx.category = params.category;
    }
    if (typeof params.attribution === "string" && params.attribution.trim()) {
      ctx.attribution = params.attribution.trim();
    }
    if (params.temporal_expression !== undefined) {
      ctx.temporal_expression = params.temporal_expression ? String(params.temporal_expression).trim() : null;
    }
    if (params.is_timeline_event !== undefined) {
      ctx.is_timeline_event = Boolean(params.is_timeline_event);
    }
    ctx.verification_status = params.verification_status ?? "investigator_reviewed";
    ctx.needs_review = false;

    const unified = buildUnifiedTimeline(caseRec.confirmedContext);
    caseRec.timeline = unified.events;
    caseRec.overlappingTimelinePairs = unified.overlapping_pairs;

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "confirmed_context",
      entity_ref: contextId,
      action: "updated_or_verified",
      actor: params.actor ?? caseRec.investigator,
      details: { verification_status: ctx.verification_status },
    });
    return ctx;
  }

  verifyAllContextEntries(
    caseId: string,
    actor?: string
  ): { verified_count: number; confirmed_context: ConfirmedContextRecord[] } {
    const caseRec = this.requireCase(caseId);
    let verifiedCount = 0;
    for (const ctx of caseRec.confirmedContext) {
      if (
        ctx.status === "active" &&
        ctx.verification_status !== "investigator_reviewed" &&
        ctx.verification_status !== "corroborated"
      ) {
        ctx.verification_status = "investigator_reviewed";
        ctx.needs_review = false;
        verifiedCount += 1;
      }
    }
    if (verifiedCount > 0) {
      const unified = buildUnifiedTimeline(caseRec.confirmedContext);
      caseRec.timeline = unified.events;
      caseRec.overlappingTimelinePairs = unified.overlapping_pairs;
      this.persistCase(caseRec);
      this.db.appendAuditEvent({
        case_id: caseId,
        entity_type: "confirmed_context",
        entity_ref: "all_active",
        action: "verified_all_context",
        actor: actor ?? caseRec.investigator,
        details: { verified_count: verifiedCount },
      });
    }
    return { verified_count: verifiedCount, confirmed_context: caseRec.confirmedContext };
  }

  reviewExtractionCandidate(
    caseId: string,
    candidateId: string,
    params: {
      decision: "accept" | "correct" | "reject";
      corrected_content?: string;
      corrected_category?: ContextCategory;
      corrected_attribution?: string;
      rejection_reason?: string;
      actor?: string;
    }
  ): { candidate: ExtractionCandidateRecord; confirmed_context: ConfirmedContextRecord | null } {
    const caseRec = this.requireCase(caseId);
    const cand = caseRec.extractionCandidates.find((c) => c.candidate_id === candidateId);
    if (!cand) throw new SpatialValidationError(`Extraction candidate '${candidateId}' not found.`, 404);
    if (cand.status !== "pending") {
      throw new SpatialValidationError(`Candidate '${candidateId}' is already '${cand.status}'.`, 409);
    }

    const now = new Date().toISOString();
    const actor = params.actor ?? caseRec.investigator;
    let promoted: ConfirmedContextRecord | null = null;

    if (params.decision === "reject") {
      const reason = String(params.rejection_reason || "").trim();
      if (!reason) throw new SpatialValidationError("A rejection reason is required.");
      cand.status = "rejected";
      cand.rejection_reason = reason;
      cand.reviewed_by = actor;
      cand.reviewed_at = now;
    } else {
      const finalContent =
        params.decision === "correct" && params.corrected_content?.trim()
          ? params.corrected_content.trim()
          : cand.content;
      const finalCategory =
        params.decision === "correct" && params.corrected_category && CONTEXT_CATEGORIES.includes(params.corrected_category)
          ? params.corrected_category
          : cand.category;
      const finalAttribution =
        params.decision === "correct" && params.corrected_attribution?.trim()
          ? params.corrected_attribution.trim()
          : cand.attribution;

      caseRec.counters.context += 1;
      const ctxId = `context.C${caseRec.counters.context}`;
      promoted = {
        context_id: ctxId,
        category: finalCategory,
        content: finalContent,
        source_ref: cand.note_ref,
        source_excerpt: cand.source_excerpt,
        attribution: finalAttribution,
        temporal_expression: cand.temporal_expression,
        status: "active",
        verification_status: "investigator_reviewed",
        created_by: actor,
        created_at: now,
      };
      caseRec.confirmedContext.push(promoted);
      cand.status = params.decision === "correct" ? "corrected" : "accepted";
      cand.promoted_context_id = ctxId;
      cand.reviewed_by = actor;
      cand.reviewed_at = now;

      // Regenerate deterministic timeline immediately from confirmed context
      const recon = reconstructTimelineFromContext(caseRec.confirmedContext);
      caseRec.timeline = recon.events;
      caseRec.overlappingTimelinePairs = recon.overlapping_pairs;
    }

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "extraction_candidate",
      entity_ref: cand.candidate_id,
      action: params.decision,
      actor,
      details: { promoted_context_id: promoted?.context_id ?? null },
    });
    return { candidate: cand, confirmed_context: promoted };
  }

  addManualContext(
    caseId: string,
    params: {
      category: ContextCategory;
      content: string;
      source_ref: string;
      attribution: string;
      temporal_expression?: string | null;
      actor?: string;
    }
  ): ConfirmedContextRecord {
    const caseRec = this.requireCase(caseId);
    const content = String(params.content || "").trim();
    if (!content) throw new SpatialValidationError("Context content is required.");
    const category = CONTEXT_CATEGORIES.includes(params.category) ? params.category : "observation";
    const now = new Date().toISOString();
    const actor = params.actor ?? caseRec.investigator;
    caseRec.counters.context += 1;
    const ctx: ConfirmedContextRecord = {
      context_id: `context.C${caseRec.counters.context}`,
      category,
      content,
      source_ref: String(params.source_ref || "manual").trim(),
      source_excerpt: content,
      attribution: String(params.attribution || actor).trim(),
      temporal_expression: params.temporal_expression ?? null,
      status: "active",
      verification_status: "investigator_reviewed",
      created_by: actor,
      created_at: now,
    };
    caseRec.confirmedContext.push(ctx);
    const recon = reconstructTimelineFromContext(caseRec.confirmedContext);
    caseRec.timeline = recon.events;
    caseRec.overlappingTimelinePairs = recon.overlapping_pairs;
    this.persistCase(caseRec);
    return ctx;
  }

  withdrawContextEntry(
    caseId: string,
    contextId: string,
    params?: { reason?: string; actor?: string }
  ): ConfirmedContextRecord {
    const caseRec = this.requireCase(caseId);
    const ctx = caseRec.confirmedContext.find((c) => c.context_id === contextId);
    if (!ctx) throw new SpatialValidationError(`Confirmed context '${contextId}' not found.`, 404);
    ctx.status = "withdrawn";
    const recon = reconstructTimelineFromContext(caseRec.confirmedContext);
    caseRec.timeline = recon.events;
    caseRec.overlappingTimelinePairs = recon.overlapping_pairs;
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "confirmed_context",
      entity_ref: contextId,
      action: "withdrawn",
      actor: params?.actor ?? caseRec.investigator,
      details: { reason: params?.reason ?? "Withdrawn by investigator" },
    });
    return ctx;
  }

  regenerateTimeline(caseId: string): { events: TimelineRecord[]; overlapping_pairs: Array<[string, string]> } {
    const caseRec = this.requireCase(caseId);
    const recon = buildUnifiedTimeline(caseRec.confirmedContext);
    caseRec.timeline = recon.events;
    caseRec.overlappingTimelinePairs = recon.overlapping_pairs;
    this.persistCase(caseRec);
    return recon;
  }

  // -------------------------------------------------------------------------
  // Module 1: Deterministic Tier A Analysis & Segregated Advisory Review
  // -------------------------------------------------------------------------

  computeCaseSourceFingerprint(caseRec: CaseRecord): string {
    const canonical = {
      case_id: caseRec.case_id,
      title: caseRec.title,
      status: caseRec.status,
      photos: caseRec.photos.map((p) => ({ id: p.photo_id, sha: p.sha256 })),
      detections: caseRec.detections.map((d) => ({
        ref: d.ref,
        disp: d.disposition,
        ev: d.evidence_ref,
      })),
      evidence: caseRec.evidence.map((e) => ({ ref: e.ref, label: e.label, desc: e.description })),
      notes: caseRec.notes.map((n) => ({ ref: n.ref, rev: n.revision, text: n.text })),
      confirmedContext: caseRec.confirmedContext.map((c) => ({
        id: c.context_id,
        status: c.status,
        content: c.content,
      })),
      timeline: caseRec.timeline.map((t) => ({ ref: t.ref, time: t.time_label, desc: t.description })),
      planes: caseRec.planes.map((p) => ({ id: p.plane.plane_id, rev: p.plane.current_revision_id })),
      calibrations: caseRec.calibrations.map((c) => ({
        id: c.calibration.calibration_id,
        rev: c.calibration.current_revision_id,
      })),
      positions: caseRec.positions.map((p) => ({
        id: p.position.position_id,
        rev: p.position.current_revision_id,
      })),
      measurements: caseRec.measurements.map((m) => m.measurement.measurement_id),
      openQuestions: caseRec.openQuestions.map((q) => ({ id: q.question_id, res: q.resolved })),
    };
    return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
  }

  runCaseAnalysis(
    caseId: string,
    opts?: { actor?: string; seedDemoAdvisory?: AdvisoryFindingRecord[] }
  ): AnalysisSnapshotRecord {
    const caseRec = this.requireCase(caseId);
    const confirmedPositions = caseRec.positions.flatMap((pe) =>
      pe.revisions
        .filter((r) => r.confirmation_status === "confirmed")
        .map((r) => ({
          position_revision_id: r.position_revision_id,
          evidence_id: r.evidence_id,
          photo_id: r.photo_id,
          off_plane_flag: r.off_plane_flag,
          is_current: this.isPositionCurrent(caseRec, r),
        }))
    );

    const tierA = runDeterministicTierA({
      photos: caseRec.photos.map((p) => ({ photo_id: p.photo_id, ref: p.ref, room: p.room })),
      detections: caseRec.detections.map((d) => ({
        ref: d.ref,
        photo_id: d.photo_id,
        label: d.label,
        disposition: d.disposition,
        dismissal_reason: d.dismissal_reason,
      })),
      evidence: caseRec.evidence.map((e) => ({
        ref: e.ref,
        label: e.label,
        photo_refs: e.photo_refs,
        source_det_ref: e.source_det_ref,
      })),
      notes: caseRec.notes.map((n) => ({ ref: n.ref, note_type: n.note_type, text: n.text })),
      timeline: caseRec.timeline.map((t) => ({
        ref: t.ref,
        time_label: t.time_label,
        precision: t.precision,
        description: t.description,
        source_ref: t.source_ref,
        attribution: t.attribution,
        start_minutes: t.start_minutes,
        end_minutes: t.end_minutes,
      })),
      confirmed_positions: confirmedPositions,
    });

    // Carry forward existing reviewed advisory findings if not overwritten by seed
    const prevSnapshot = caseRec.analysisSnapshots[caseRec.analysisSnapshots.length - 1];
    const advisory = opts?.seedDemoAdvisory ?? prevSnapshot?.advisory_findings ?? [];

    caseRec.counters.analysis += 1;
    const analysisId = `ANL${String(caseRec.counters.analysis).padStart(3, "0")}`;
    const snap: AnalysisSnapshotRecord = {
      analysis_id: analysisId,
      created_at: new Date().toISOString(),
      created_by: opts?.actor ?? caseRec.investigator,
      source_fingerprint_sha256: this.computeCaseSourceFingerprint(caseRec),
      tier_a_flags: tierA,
      advisory_findings: advisory.map((a) => ({ ...a })),
      tier_b_mode: advisory.length > 0 ? "offline_seeded_reference" : "tier_a_only",
    };

    caseRec.analysisSnapshots.push(snap);
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "analysis",
      entity_ref: analysisId,
      action: "executed_tier_a",
      actor: snap.created_by,
      details: { tier_a_count: tierA.length, advisory_count: advisory.length },
    });
    return snap;
  }

  private buildSemanticGateContext(caseRec: CaseRecord): SemanticGateCaseContext {
    const validRefs = new Set<string>();
    const photos = caseRec.photos.map((p) => {
      validRefs.add(p.ref);
      return { ref: p.ref, room: p.room, standpoint: p.standpoint };
    });
    const detections = caseRec.detections
      .filter((d) => d.disposition === "confirmed")
      .map((d) => {
        validRefs.add(d.ref);
        return { ref: d.ref, photo_id: d.photo_id, label: d.label, disposition: d.disposition };
      });
    const evidence = caseRec.evidence.map((e) => {
      validRefs.add(e.ref);
      return { ref: e.ref, label: e.label, description: e.description, photo_refs: e.photo_refs };
    });
    const notes = caseRec.notes.map((n) => {
      validRefs.add(n.ref);
      return { ref: n.ref, note_type: n.note_type, author: n.author, text: n.text };
    });
    const timeline = caseRec.timeline.map((t) => {
      validRefs.add(t.ref);
      return {
        ref: t.ref,
        time_label: t.time_label,
        precision: t.precision,
        description: t.description,
        source_ref: t.source_ref,
      };
    });

    const spatialSummary: string[] = [];
    for (const pl of caseRec.planes) {
      const curRev = pl.revisions[pl.revisions.length - 1];
      if (!curRev || curRev.status !== "confirmed") continue;
      validRefs.add(pl.plane.plane_id);
      spatialSummary.push(
        `Plane ${pl.plane.plane_id} (${pl.plane.name}, room=${pl.plane.room ?? "scene"}): ${
          curRev.width_m && curRev.length_m
            ? `${curRev.width_m.toFixed(2)}m x ${curRev.length_m.toFixed(2)}m`
            : "rectified_unscaled"
        }`
      );
    }
    for (const pe of caseRec.positions) {
      for (const r of pe.revisions) {
        if (r.confirmation_status === "confirmed" && this.isPositionCurrent(caseRec, r)) {
          validRefs.add(r.position_revision_id);
          spatialSummary.push(
            r.off_plane_flag
              ? `${r.evidence_id} (${r.position_revision_id}) on photo.${r.photo_id}: OFF-PLANE (${r.off_plane_reason ?? "elevated"})`
              : `${r.evidence_id} (${r.position_revision_id}) on ${r.plane_id} via photo.${r.photo_id}: (${r.plane_x.toFixed(2)}, ${r.plane_y.toFixed(2)}) ${r.unit}`
          );
        }
      }
    }
    for (const m of caseRec.measurements) {
      validRefs.add(m.measurement.measurement_id);
      spatialSummary.push(
        `Measurement ${m.measurement.measurement_id}: ${m.measurement.position_revision_id_a} to ${m.measurement.position_revision_id_b} = ${m.measurement.distance_m.toFixed(3)} m (${m.measurement.axis_direction_label})`
      );
    }

    return {
      case: { id: caseRec.case_id, title: caseRec.title, type: caseRec.case_type, location: caseRec.location },
      photos,
      detections,
      evidence,
      notes,
      timeline,
      spatial_summary: spatialSummary,
      valid_refs: validRefs,
    };
  }

  async runCaseAnalysisAsync(
    caseId: string,
    opts?: {
      run_tier_b?: boolean;
      categories?: AnalysisCategory[];
      actor?: string;
      fetchImpl?: typeof fetch;
    }
  ): Promise<AnalysisSnapshotRecord> {
    const caseRec = this.requireCase(caseId);
    const confirmedPositions = caseRec.positions.flatMap((pe) =>
      pe.revisions
        .filter((r) => r.confirmation_status === "confirmed")
        .map((r) => ({
          position_revision_id: r.position_revision_id,
          evidence_id: r.evidence_id,
          photo_id: r.photo_id,
          off_plane_flag: r.off_plane_flag,
          is_current: this.isPositionCurrent(caseRec, r),
        }))
    );

    const tierA = runDeterministicTierA({
      photos: caseRec.photos.map((p) => ({ photo_id: p.photo_id, ref: p.ref, room: p.room })),
      detections: caseRec.detections.map((d) => ({
        ref: d.ref,
        photo_id: d.photo_id,
        label: d.label,
        disposition: d.disposition,
        dismissal_reason: d.dismissal_reason,
      })),
      evidence: caseRec.evidence.map((e) => ({
        ref: e.ref,
        label: e.label,
        photo_refs: e.photo_refs,
        source_det_ref: e.source_det_ref,
      })),
      notes: caseRec.notes.map((n) => ({ ref: n.ref, note_type: n.note_type, text: n.text })),
      timeline: caseRec.timeline.map((t) => ({
        ref: t.ref,
        time_label: t.time_label,
        precision: t.precision,
        description: t.description,
        source_ref: t.source_ref,
        attribution: t.attribution,
        start_minutes: t.start_minutes,
        end_minutes: t.end_minutes,
      })),
      confirmed_positions: confirmedPositions,
    });

    const prevSnapshot = caseRec.analysisSnapshots[caseRec.analysisSnapshots.length - 1];
    let advisory: AdvisoryFindingRecord[] = prevSnapshot?.advisory_findings.map((a) => ({ ...a })) ?? [];
    let tierBMode: AnalysisSnapshotRecord["tier_b_mode"] =
      advisory.length > 0 ? prevSnapshot.tier_b_mode : "tier_a_only";
    let tierBDiagnostics: TierBDiagnostics | undefined;

    const shouldRunTierB = opts?.run_tier_b !== false && isGroqConfigured();
    if (shouldRunTierB) {
      const requestedCats: AnalysisCategory[] = Array.isArray(opts?.categories) && opts.categories.length > 0
        ? opts.categories.filter((c): c is AnalysisCategory => ALL_ANALYSIS_CATEGORIES.includes(c))
        : ALL_ANALYSIS_CATEGORIES;

      const gateCtx = this.buildSemanticGateContext(caseRec);
      const outcome = await runLiveGroqTierB({
        context: gateCtx,
        categories: requestedCats,
        fetchImpl: opts?.fetchImpl,
      });

      const prevByKey = new Map(
        (prevSnapshot?.advisory_findings ?? []).map((f) => [`${f.type}|${f.title.toLowerCase()}`, f])
      );

      advisory = outcome.suggestions.map((s) => {
        const prev = prevByKey.get(`${s.type}|${s.title.toLowerCase()}`);
        return {
          ...s,
          review_status: prev?.review_status ?? "pending",
          review_comment: prev?.review_comment ?? null,
          reviewed_by: prev?.reviewed_by ?? null,
          reviewed_at: prev?.reviewed_at ?? null,
        };
      });
      tierBMode = "live_groq";
      tierBDiagnostics = {
        model: outcome.model,
        completed_categories: outcome.completed_categories,
        ineligible_categories: outcome.ineligible_categories,
        failed_categories: outcome.failed_categories,
        rejected_by_validator: outcome.rejected_by_validator,
      };
    }

    caseRec.counters.analysis += 1;
    const analysisId = `ANL${String(caseRec.counters.analysis).padStart(3, "0")}`;
    const snap: AnalysisSnapshotRecord = {
      analysis_id: analysisId,
      created_at: new Date().toISOString(),
      created_by: opts?.actor ?? caseRec.investigator,
      source_fingerprint_sha256: this.computeCaseSourceFingerprint(caseRec),
      tier_a_flags: tierA,
      advisory_findings: advisory,
      tier_b_mode: tierBMode,
      tier_b_diagnostics: tierBDiagnostics,
    };

    caseRec.analysisSnapshots.push(snap);
    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "analysis",
      entity_ref: analysisId,
      action: tierBMode === "live_groq" ? "executed_tier_a_and_live_groq_tier_b" : "executed_tier_a",
      actor: snap.created_by,
      details: {
        tier_a_count: tierA.length,
        advisory_count: advisory.length,
        tier_b_mode: tierBMode,
        completed_categories: tierBDiagnostics?.completed_categories ?? [],
        rejected_by_validator: tierBDiagnostics?.rejected_by_validator ?? 0,
      },
    });
    return snap;
  }

  reviewAdvisoryFinding(
    caseId: string,
    suggestionId: string,
    params: {
      review_status: "pending" | "acknowledged" | "not_relevant" | "deferred";
      comment?: string;
      actor?: string;
    }
  ): AdvisoryFindingRecord {
    const caseRec = this.requireCase(caseId);
    const snap = caseRec.analysisSnapshots[caseRec.analysisSnapshots.length - 1];
    if (!snap) throw new SpatialValidationError("No analysis snapshot found for this case.", 404);
    const item = snap.advisory_findings.find((f) => f.suggestion_id === suggestionId);
    if (!item) throw new SpatialValidationError(`Advisory finding '${suggestionId}' not found.`, 404);

    if (params.review_status === "not_relevant") {
      const comment = String(params.comment || "").trim();
      if (!comment) {
        throw new SpatialValidationError(
          "A non-empty explanation comment is mandatory when marking an advisory finding as 'not_relevant'."
        );
      }
      item.review_comment = comment;
    } else {
      item.review_comment = params.comment?.trim() || item.review_comment;
    }

    const actor = params.actor ?? caseRec.investigator;
    item.review_status = params.review_status;
    item.reviewed_by = actor;
    item.reviewed_at = new Date().toISOString();

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "advisory_finding",
      entity_ref: suggestionId,
      action: `review_${params.review_status}`,
      actor,
      details: { comment: item.review_comment, notice: "Acknowledgement does not establish factual truth." },
    });
    return item;
  }

  // -------------------------------------------------------------------------
  // Unresolved Questions & Field Verification Checklist
  // -------------------------------------------------------------------------

  addOpenQuestion(
    caseId: string,
    params: { title: string; current_gap: string; recommended_step: string; related_refs?: string[]; actor?: string }
  ): OpenQuestionRecord {
    const caseRec = this.requireCase(caseId);
    const title = String(params.title || "").trim();
    if (!title) throw new SpatialValidationError("Question title is required.");
    caseRec.counters.question += 1;
    const uq: OpenQuestionRecord = {
      question_id: `UQ-${String(caseRec.counters.question).padStart(2, "0")}`,
      title,
      current_gap: String(params.current_gap || "").trim() || "Gap pending investigation.",
      recommended_step: String(params.recommended_step || "").trim() || "Field follow-up required.",
      related_refs: params.related_refs ?? [],
      resolved: false,
      resolved_initials: null,
      resolved_date: null,
      created_at: new Date().toISOString(),
    };
    caseRec.openQuestions.push(uq);
    this.persistCase(caseRec);
    return uq;
  }

  toggleOpenQuestion(
    caseId: string,
    questionId: string,
    params: { resolved: boolean; initials?: string; date?: string }
  ): OpenQuestionRecord {
    const caseRec = this.requireCase(caseId);
    const q = caseRec.openQuestions.find((x) => x.question_id === questionId);
    if (!q) throw new SpatialValidationError(`Open question '${questionId}' not found.`, 404);
    q.resolved = Boolean(params.resolved);
    if (q.resolved) {
      q.resolved_initials = (params.initials || "INV").trim().slice(0, 8);
      q.resolved_date = params.date || new Date().toISOString().slice(0, 10);
    } else {
      q.resolved_initials = null;
      q.resolved_date = null;
    }
    this.persistCase(caseRec);
    return q;
  }

  // -------------------------------------------------------------------------
  // Dotted Reference Traceability Inspector (Global Cross-Navigation)
  // -------------------------------------------------------------------------

  resolveCaseReference(caseId: string, ref: string): Record<string, unknown> {
    const caseRec = this.requireCase(caseId);
    const cleaned = String(ref || "").trim();

    const ev = caseRec.evidence.find((e) => e.ref === cleaned || e.ref === `evidence.${cleaned}`);
    if (ev) {
      const pos = caseRec.positions
        .flatMap((p) => p.revisions)
        .find((r) => r.evidence_id === ev.ref && r.confirmation_status === "confirmed" && this.isPositionCurrent(caseRec, r));
      return {
        kind: "evidence",
        ref: ev.ref,
        title: ev.label,
        authority: "Investigator Confirmed",
        tab: "plates",
        summary: ev.description,
        fields: {
          "Creation Source": ev.creation_source,
          "Source Detection": ev.source_det_ref ?? "Manual entry",
          "Linked Photos": ev.photo_refs.join(", ") || "None",
          "Mapped Coordinate": pos
            ? pos.off_plane_flag
              ? `OFF-PLANE (${pos.off_plane_reason})`
              : `(${pos.plane_x.toFixed(2)}, ${pos.plane_y.toFixed(2)}) ${pos.unit} [${pos.position_revision_id}]`
            : "Unmapped",
          "Recorded By": ev.created_by,
        },
      };
    }

    const note = caseRec.notes.find(
      (n) =>
        n.ref === cleaned ||
        n.ref === cleaned.replace(/^notes\./, "note.") ||
        n.ref === `note.${cleaned}`
    );
    if (note) {
      return {
        kind: "note",
        ref: note.ref,
        title: `Field Note ${note.ref} (Revision ${note.revision})`,
        authority: "Immutable Revision Record",
        tab: "chronology",
        summary: note.text,
        fields: {
          "Note Type": note.note_type.replace(/_/g, " "),
          "Author": note.author,
          "Revision Count": `${note.revisions.length} stored revision(s)`,
          "Latest SHA-256": note.revisions[note.revisions.length - 1]?.sha256.slice(0, 20) + "...",
        },
      };
    }

    const ph = caseRec.photos.find((p) => p.ref === cleaned || p.photo_id === cleaned || `photos.${p.photo_id}` === cleaned);
    if (ph) {
      return {
        kind: "photo",
        ref: ph.ref,
        title: `Scene Plate ${ph.photo_id} (${ph.room})`,
        authority: ph.integrity_ok ? "Original Immutable · SHA-256 Verified" : "Integrity Warning",
        tab: "plates",
        summary: ph.standpoint,
        image_url: `/api/cases/${encodeURIComponent(caseId)}/photos/${encodeURIComponent(ph.photo_id)}/image.png`,
        fields: {
          "Dimensions": `${ph.width} × ${ph.height} px (EXIF ${ph.exif_orientation})`,
          "SHA-256 Digest": ph.sha256,
          "Ingested By": ph.ingested_by,
        },
      };
    }

    const det = caseRec.detections.find((d) => d.ref === cleaned || d.ref === `det.${cleaned}`);
    if (det) {
      return {
        kind: "detection",
        ref: det.ref,
        title: `Candidate Detection ${det.ref} — ${det.label}`,
        authority: `Machine Detection · Disposition: ${det.disposition.toUpperCase()}`,
        tab: "plates",
        summary: det.dismissal_reason ? `Dismissal reason: ${det.dismissal_reason}` : `Confidence ${(det.confidence * 100).toFixed(1)}% on photo.${det.photo_id}.`,
        fields: {
          "Model": det.source_model,
          "Disposition": det.disposition,
          "Linked Evidence": det.evidence_ref ?? "Not promoted",
          "Bounding Box": `[${det.bbox_xyxy.join(", ")}]`,
        },
      };
    }

    const tl = caseRec.timeline.find((t) => t.ref === cleaned || t.ref === `timeline.${cleaned}`);
    if (tl) {
      return {
        kind: "timeline",
        ref: tl.ref,
        title: `Timeline Entry ${tl.ref} (${tl.time_label})`,
        authority: `Deterministic Reconstruction · Precision: ${tl.precision}`,
        tab: "chronology",
        summary: tl.description,
        fields: {
          "Source Ref": tl.source_ref ?? "Unattributed",
          "Attribution": tl.attribution ?? "Unknown",
          "Unresolved Window": tl.is_unresolved_window ? "Yes" : "No",
        },
      };
    }

    const ctx = caseRec.confirmedContext.find((c) => {
      const normalized = c.context_id.startsWith("context.") ? c.context_id : `context.${c.context_id}`;
      return c.context_id === cleaned || normalized === cleaned || normalized === `context.${cleaned}`;
    });
    if (ctx) {
      const ctxRef = ctx.context_id.startsWith("context.") ? ctx.context_id : `context.${ctx.context_id}`;
      return {
        kind: "context",
        ref: ctxRef,
        title: `Case Record ${ctx.context_id} (${ctx.category.replace(/_/g, " ")})`,
        authority: `${ctx.attribution || "Recorded Entry"} · ${(ctx.verification_status ?? "auto_extracted").replace(/_/g, " ")}`,
        tab: "chronology",
        summary: ctx.content,
        fields: {
          "Source Ref": ctx.source_ref || "Unknown",
          "Attribution": ctx.attribution || "Unspecified",
          "Time Mention": ctx.temporal_expression ?? "None",
          "Excerpt": ctx.source_excerpt || "—",
        },
      };
    }

    const pl = caseRec.planes.find(
      (p) => p.plane.plane_id === cleaned || `plane.${p.plane.plane_id}` === cleaned
    );
    if (pl) {
      const curRev = pl.revisions[pl.revisions.length - 1];
      return {
        kind: "plane",
        ref: `plane.${pl.plane.plane_id}`,
        title: `Spatial Plane ${pl.plane.name}`,
        authority: `Plane Revision ${curRev.plane_revision_id} (${curRev.status})`,
        tab: "spatial",
        summary: `Surface type: ${pl.plane.surface_type} · Calibration state: ${curRev.calibration_state}`,
        fields: {
          "Dimensions":
            curRev.width_m && curRev.length_m
              ? `${curRev.width_m.toFixed(2)} m × ${curRev.length_m.toFixed(2)} m`
              : `Aspect ratio ${curRev.aspect_ratio?.toFixed(3) ?? "N/A"} (unscaled)`,
          "Room": pl.plane.room ?? "Unspecified",
        },
      };
    }

    for (const pEntry of caseRec.positions) {
      const rev = pEntry.revisions.find((r) => r.position_revision_id === cleaned || r.position_id === cleaned);
      if (rev) {
        return {
          kind: "position",
          ref: rev.position_revision_id,
          title: `Spatial Position ${rev.position_revision_id} (${rev.evidence_id})`,
          authority: `Status: ${rev.confirmation_status.toUpperCase()}`,
          tab: "spatial",
          summary: rev.off_plane_flag
            ? `Marked off-plane: ${rev.off_plane_reason}`
            : `Projected at (${rev.plane_x.toFixed(3)}, ${rev.plane_y.toFixed(3)}) ${rev.unit} on ${rev.plane_id}.`,
          fields: {
            "Evidence": rev.evidence_id,
            "Photo": `photo.${rev.photo_id}`,
            "Method": rev.positioning_method,
            "Calibration": rev.calibration_revision_id,
          },
        };
      }
    }

    const meas = caseRec.measurements.find(
      (m) => m.measurement.measurement_id === cleaned || `measurement.${m.measurement.measurement_id}` === cleaned
    );
    if (meas) {
      const m = meas.measurement;
      return {
        kind: "measurement",
        ref: `measurement.${m.measurement_id}`,
        title: `Planar Distance ${m.measurement_id} (${m.distance_m.toFixed(3)} m)`,
        authority: "Calibrated Metric Measurement",
        tab: "spatial",
        summary: `${m.position_revision_id_a} to ${m.position_revision_id_b} along ${m.axis_direction_label}.`,
        fields: {
          "Nominal Distance": `${m.distance_m.toFixed(4)} m`,
          "95% MC CI":
            m.uncertainty && m.uncertainty.lower_p2_5 !== null && m.uncertainty.upper_p97_5 !== null
              ? `[${m.uncertainty.lower_p2_5.toFixed(4)}, ${m.uncertainty.upper_p97_5.toFixed(4)}] m (${m.uncertainty.reliability_state})`
              : "Not computed",
          "Plane": m.plane_id,
        },
      };
    }

    throw new SpatialValidationError(`Reference '${cleaned}' could not be resolved in case '${caseId}'.`, 404);
  }

  // -------------------------------------------------------------------------
  // Module 3: Spatial Planes, Calibrations, Checkpoints, Positions & MC
  // -------------------------------------------------------------------------

  createPlane(
    caseId: string,
    params: {
      name: string;
      surface_type?: string;
      room?: string | null;
      description?: string | null;
      calibration_state?: string;
      width?: unknown;
      length?: unknown;
      width_m?: unknown;
      length_m?: unknown;
      unit?: string;
      aspect_ratio?: unknown;
      confirm?: boolean;
      actor?: string;
    }
  ): { plane: PlaneEntry["plane"]; revision: PlaneRevisionRecord } {
    const caseRec = this.requireCase(caseId);
    const calState = params.calibration_state === "rectified_unscaled" ? "rectified_unscaled" : "metric_calibrated";
    let widthM: number | null = null;
    let lengthM: number | null = null;
    let aspectRatio: number | null = null;

    if (calState === "metric_calibrated") {
      const unit = params.unit ?? "m";
      const wRaw = params.width ?? params.width_m;
      const lRaw = params.length ?? params.length_m;
      widthM = normalizeLengthToMeters(wRaw, unit);
      lengthM = normalizeLengthToMeters(lRaw, unit);
    } else {
      const ar = Number(params.aspect_ratio);
      if (!Number.isFinite(ar) || ar <= 0) {
        throw new SpatialValidationError("rectified_unscaled requires positive finite aspect_ratio.");
      }
      aspectRatio = ar;
    }

    caseRec.counters.plane += 1;
    const planeId = `PL${String(caseRec.counters.plane).padStart(3, "0")}`;
    const revId = `${planeId}.R1`;
    const rev: PlaneRevisionRecord = {
      plane_revision_id: revId,
      plane_id: planeId,
      revision_number: 1,
      status: params.confirm ? "confirmed" : "draft",
      calibration_state: calState,
      width_m: widthM,
      length_m: lengthM,
      aspect_ratio: aspectRatio,
      unit: calState === "metric_calibrated" ? "meters" : "relative",
      created_by: params.actor ?? caseRec.investigator,
      created_at: new Date().toISOString(),
    };
    const entry: PlaneEntry = {
      plane: {
        plane_id: planeId,
        case_id: caseId,
        name: String(params.name || "Primary Floor").trim(),
        surface_type: params.surface_type ?? "floor",
        room: params.room ?? null,
        description: params.description ?? null,
        current_revision_id: revId,
      },
      revisions: [rev],
    };
    caseRec.planes.push(entry);
    this.persistCase(caseRec);
    return { plane: entry.plane, revision: rev };
  }

  confirmPlaneRevision(caseId: string, revId: string): PlaneRevisionRecord {
    const caseRec = this.requireCase(caseId);
    for (const pl of caseRec.planes) {
      const rev = pl.revisions.find((r) => r.plane_revision_id === revId);
      if (rev) {
        rev.status = "confirmed";
        this.persistCase(caseRec);
        return rev;
      }
    }
    throw new SpatialValidationError(`Plane revision '${revId}' not found.`, 404);
  }

  private getCurrentPlaneRevision(caseRec: CaseRecord, planeId: string): { entry: PlaneEntry; rev: PlaneRevisionRecord } {
    const entry = caseRec.planes.find((p) => p.plane.plane_id === planeId);
    if (!entry) throw new SpatialValidationError(`Plane '${planeId}' not found.`, 404);
    const rev =
      entry.revisions.find((r) => r.plane_revision_id === entry.plane.current_revision_id) ??
      entry.revisions[entry.revisions.length - 1];
    return { entry, rev };
  }

  createCalibrationDraft(
    caseId: string,
    params: {
      photo_id: string;
      plane_id: string;
      correspondences: Array<{
        u?: number;
        v?: number;
        image_u?: number;
        image_v?: number;
        x?: number;
        y?: number;
        plane_x?: number;
        plane_y?: number;
        label?: string;
      }>;
      method?: string;
      pixels_per_unit?: number;
      actor?: string;
    }
  ) {
    const caseRec = this.requireCase(caseId);
    const photo = this.getPhoto(caseRec, params.photo_id);
    if (!photo.integrity_ok) {
      throw new SpatialValidationError(`Photo '${photo.photo_id}' failed SHA-256 integrity check.`, 409);
    }
    const { rev: planeRev } = this.getCurrentPlaneRevision(caseRec, params.plane_id);
    if (planeRev.status !== "confirmed") {
      throw new SpatialValidationError(`Plane '${params.plane_id}' must be confirmed before calibrating.`, 409);
    }

    const pw = planeRev.calibration_state === "metric_calibrated" ? (planeRev.width_m ?? 4.0) : (planeRev.aspect_ratio ?? 1.0);
    const plLen = planeRev.calibration_state === "metric_calibrated" ? (planeRev.length_m ?? 3.0) : 1.0;
    const defaultRectCorners: Array<[number, number]> = [
      [0, 0],
      [pw, 0],
      [pw, plLen],
      [0, plLen],
    ];

    const rawMethod = params.method ?? "four_point";
    const method = rawMethod === "rectangle_corners" ? "four_point" : rawMethod;
    const corrs: Correspondence[] = (params.correspondences ?? []).map((c, idx) => {
      const u = Number(c.u ?? c.image_u);
      const v = Number(c.v ?? c.image_v);
      const fallbackCorner = defaultRectCorners[idx] ?? [0, 0];
      const rawX = c.x ?? c.plane_x;
      const rawY = c.y ?? c.plane_y;
      const x = rawX !== undefined && rawX !== null ? Number(rawX) : fallbackCorner[0];
      const y = rawY !== undefined && rawY !== null ? Number(rawY) : fallbackCorner[1];
      return {
        imagePoint: { u, v },
        planePoint: { x, y, unit: planeRev.unit },
        label: String(c.label || CORNER_LABELS[idx] || `P${idx + 1}`),
      };
    });

    const sol = estimateHomography(corrs, photo.canonical_width, photo.canonical_height, {
      method,
      calibrationState: planeRev.calibration_state,
      planeWidth: pw,
      planeLength: plLen,
      aspectRatio: planeRev.aspect_ratio,
    });

    const ppu = Number(params.pixels_per_unit) || DEFAULT_RENDER_PX_PER_UNIT;
    const rectPng = photo.rgb
      ? rectifyPlanarImage(photo.rgb, photo.canonical_width, photo.canonical_height, sol.H, pw, plLen, planeRev.unit, ppu)
      : { pngBytes: photo.pngBytes, effectivePixelsPerUnit: ppu, outputWidth: Math.round(pw * ppu), outputHeight: Math.round(plLen * ppu) };

    let calEntry = caseRec.calibrations.find(
      (c) => c.calibration.photo_id === photo.photo_id && c.calibration.plane_id === params.plane_id
    );
    if (!calEntry) {
      caseRec.counters.calibration += 1;
      const calId = `CAL${String(caseRec.counters.calibration).padStart(3, "0")}`;
      calEntry = {
        calibration: {
          calibration_id: calId,
          case_id: caseId,
          photo_id: photo.photo_id,
          plane_id: params.plane_id,
          current_revision_id: `${calId}.R1`,
        },
        revisions: [],
      };
      caseRec.calibrations.push(calEntry);
    }

    const revNum = calEntry.revisions.length + 1;
    const calRevId = `${calEntry.calibration.calibration_id}.R${revNum}`;
    calEntry.calibration.current_revision_id = calRevId;

    const draftUrl = `/api/cases/${encodeURIComponent(caseId)}/calibrations/${encodeURIComponent(calRevId)}/draft-rectified.png`;
    caseRec.draftRectifiedPngs.set(calRevId, rectPng.pngBytes);

    const diagnostics: Record<string, unknown> = {
      normalized_condition_number: sol.normalizedConditionNumber,
      inverse_consistency_error: sol.inverseConsistencyError,
      round_trip_corner_error_px: sol.roundTripCornerErrorPx,
      denominator_ratio: sol.denominatorRatio,
      perturbation_max_shift: sol.perturbationMaxShift,
      independent_accuracy_established: sol.checkpointEvaluation.independent_accuracy_established,
      checkpoint_rmse: null,
      checkpoint_max_error: null,
      warnings: sol.warnings,
    };

    const wrap: CalibrationRevisionWrap = {
      revision: {
        calibration_revision_id: calRevId,
        calibration_id: calEntry.calibration.calibration_id,
        photo_id: photo.photo_id,
        plane_id: params.plane_id,
        plane_revision_id: planeRev.plane_revision_id,
        method,
        calibration_state: planeRev.calibration_state,
        unit: planeRev.unit,
        confirmation_status: "draft",
        quality_state: sol.qualityState,
        pixels_per_unit: rectPng.effectivePixelsPerUnit,
        H: sol.H,
        H_inv: sol.HInv,
        diagnostics,
        asset_id: null,
        asset_url: null,
        draft_rectified_url: draftUrl,
        created_by: params.actor ?? caseRec.investigator,
        created_at: new Date().toISOString(),
      },
      control_points: corrs.map((c) => ({
        image_u: c.imagePoint.u,
        image_v: c.imagePoint.v,
        plane_x: c.planePoint.x,
        plane_y: c.planePoint.y,
        label: c.label,
      })),
      checkpoints: [],
      solution: sol,
    };

    calEntry.revisions.push(wrap);
    this.persistCase(caseRec);
    return {
      calibration: calEntry.calibration,
      revision: wrap.revision,
      diagnostics,
      draft_rectified_url: draftUrl,
    };
  }

  private findCalibrationRevision(caseRec: CaseRecord, calRevId: string): { entry: CalibrationEntry; wrap: CalibrationRevisionWrap } {
    for (const entry of caseRec.calibrations) {
      const wrap = entry.revisions.find((r) => r.revision.calibration_revision_id === calRevId);
      if (wrap) return { entry, wrap };
    }
    throw new SpatialValidationError(`Calibration revision '${calRevId}' not found.`, 404);
  }

  addCheckpoint(
    caseId: string,
    calRevId: string,
    params: {
      u?: number;
      v?: number;
      x?: number;
      y?: number;
      image_u?: number;
      image_v?: number;
      plane_x?: number;
      plane_y?: number;
      label?: string;
    }
  ) {
    const caseRec = this.requireCase(caseId);
    const { wrap } = this.findCalibrationRevision(caseRec, calRevId);
    if (wrap.revision.confirmation_status === "confirmed") {
      throw new SpatialValidationError("Cannot modify checkpoints on an already confirmed calibration.", 409);
    }
    const u = Number(params.u ?? params.image_u);
    const v = Number(params.v ?? params.image_v);
    const x = Number(params.x ?? params.plane_x);
    const y = Number(params.y ?? params.plane_y);
    if (![u, v, x, y].every(Number.isFinite)) {
      throw new SpatialValidationError("Checkpoint coordinates (u, v, x, y) must be finite numbers.");
    }
    const proj = imageToPlane(wrap.solution.H, { u, v }, wrap.revision.unit);
    const residual = Math.hypot(proj.x - x, proj.y - y);
    wrap.checkpoints.push({
      image_u: u,
      image_v: v,
      plane_x: x,
      plane_y: y,
      label: params.label || `CP${wrap.checkpoints.length + 1}`,
      residual_error: residual,
    });

    const ckEval = evaluateCheckpoints(
      wrap.solution.H,
      wrap.checkpoints.map((ck) => ({
        imagePoint: { u: ck.image_u, v: ck.image_v },
        planePoint: { x: ck.plane_x, y: ck.plane_y, unit: wrap.revision.unit },
        label: ck.label,
      })),
      wrap.revision.unit
    );
    wrap.revision.diagnostics.independent_accuracy_established = ckEval.independent_accuracy_established;
    wrap.revision.diagnostics.checkpoint_rmse = ckEval.rmse;
    wrap.revision.diagnostics.checkpoint_max_error = ckEval.max_error;
    if (wrap.solution.warnings.length === 0) {
      wrap.revision.quality_state = ckEval.rmse !== null && ckEval.rmse > 0.05 ? "warning" : "checkpoint_verified";
    }
    this.persistCase(caseRec);
    return {
      revision: wrap.revision,
      checkpoints: wrap.checkpoints,
      control_points_count: wrap.control_points.length,
    };
  }

  confirmCalibration(caseId: string, calRevId: string, params: { actor?: string; pixels_per_unit?: number }) {
    const caseRec = this.requireCase(caseId);
    const { wrap } = this.findCalibrationRevision(caseRec, calRevId);
    const photo = this.getPhoto(caseRec, wrap.revision.photo_id);
    const { rev: planeRev } = this.getCurrentPlaneRevision(caseRec, wrap.revision.plane_id);
    const pw = planeRev.calibration_state === "metric_calibrated" ? (planeRev.width_m ?? 4.0) : (planeRev.aspect_ratio ?? 1.0);
    const plLen = planeRev.calibration_state === "metric_calibrated" ? (planeRev.length_m ?? 3.0) : 1.0;

    const ppu = Number(params.pixels_per_unit) || DEFAULT_RENDER_PX_PER_UNIT;
    const rect = photo.rgb
      ? rectifyPlanarImage(photo.rgb, photo.canonical_width, photo.canonical_height, wrap.solution.H, pw, plLen, planeRev.unit, ppu)
      : { pngBytes: photo.pngBytes, effectivePixelsPerUnit: ppu, outputWidth: Math.round(pw * ppu), outputHeight: Math.round(plLen * ppu) };

    const assetId = `ASSET_${calRevId.replace(/\./g, "_")}`;
    const relPath = `cases/${caseId}/spatial/rectified/${assetId}.png`;
    const { sha256 } = this.db.persistBinaryAsset({
      asset_key: `${caseId}::${assetId}`,
      case_id: caseId,
      category: "spatial_rectified",
      relative_path: relPath,
      bytes: rect.pngBytes,
      mime_type: "image/png",
      immutable: false,
    });

    const asset: SpatialAsset = {
      asset_id: assetId,
      case_id: caseId,
      calibration_revision_id: calRevId,
      width: rect.outputWidth,
      height: rect.outputHeight,
      sha256,
      asset_rel_path: relPath,
      pngBytes: rect.pngBytes,
    };
    caseRec.spatialAssets.set(assetId, asset);

    const assetUrl = `/api/cases/${encodeURIComponent(caseId)}/assets/${encodeURIComponent(assetId)}.png`;
    wrap.revision.confirmation_status = "confirmed";
    wrap.revision.pixels_per_unit = rect.effectivePixelsPerUnit;
    wrap.revision.asset_id = assetId;
    wrap.revision.asset_url = assetUrl;

    this.persistCase(caseRec);
    const { pngBytes: _omit, ...assetMeta } = asset;
    return { revision: wrap.revision, asset: assetMeta, asset_url: assetUrl };
  }

  suggestPosition(
    caseId: string,
    params: {
      photo_id: string;
      calibration_revision_id: string;
      evidence_id?: string | null;
      det_ref?: string | null;
      method?: string;
    }
  ) {
    const caseRec = this.requireCase(caseId);
    const photo = this.getPhoto(caseRec, params.photo_id);
    const { wrap } = this.findCalibrationRevision(caseRec, params.calibration_revision_id);
    const method = params.method ?? "contact_point";

    let det: DetectionRecord | undefined;
    if (params.det_ref) {
      det = caseRec.detections.find((d) => d.photo_id === photo.photo_id && d.ref === params.det_ref);
    } else if (params.evidence_id) {
      det = caseRec.detections.find((d) => d.photo_id === photo.photo_id && d.evidence_ref === params.evidence_id);
    }

    if (det && det.disposition === "dismissed") {
      throw new SpatialValidationError("Dismissed detections cannot be suggested for spatial positioning.", 409);
    }

    let u = photo.canonical_width / 2;
    let v = photo.canonical_height / 2;
    let maskUsed = false;
    if (det) {
      const [x1, y1, x2, y2] = det.bbox_xyxy;
      u = (x1 + x2) / 2;
      v = method === "contact_point" ? y2 : (y1 + y2) / 2;
      maskUsed = Boolean(det.mask);
    }

    const planePt = imageToPlane(wrap.solution.H, { u, v }, wrap.revision.unit);
    const inRegion = isPointInPolygon({ u, v }, wrap.solution.supportedPolygonPx);
    const warnings: string[] = [];
    if (!inRegion) warnings.push("Suggested point lies outside the calibrated planar quadrilateral.");
    if (det && det.disposition === "unreviewed") {
      warnings.push("Preview only: unreviewed detection cannot be confirmed until reviewed in Plates & Evidence.");
    }

    return {
      evidence_id: params.evidence_id ?? null,
      photo_id: photo.photo_id,
      calibration_revision_id: params.calibration_revision_id,
      eligible_for_confirmation:
        inRegion && wrap.revision.confirmation_status === "confirmed" && (!det || det.disposition === "confirmed"),
      warnings,
      in_supported_region: inRegion,
      plane_point: { x: planePt.x, y: planePt.y, unit: planePt.unit },
      suggestion: {
        u,
        v,
        plane_x: planePt.x,
        plane_y: planePt.y,
        method,
        source_det_ref: det?.ref ?? null,
        mask_used: maskUsed,
        disclaimer: "Suggested anchor requires investigator verification of physical plane contact before confirmation.",
      },
    };
  }

  createPositionDraft(
    caseId: string,
    params: {
      evidence_id: string;
      calibration_revision_id: string;
      image_u: number;
      image_v: number;
      det_ref?: string | null;
      positioning_method?: string;
      plane_membership_confirmed?: boolean;
      off_plane_flag?: boolean;
      notes?: string | null;
      actor?: string;
    }
  ): { position: PositionEntry["position"]; revision: PositionRevisionRecord } {
    const caseRec = this.requireCase(caseId);
    const { wrap } = this.findCalibrationRevision(caseRec, params.calibration_revision_id);
    const u = Number(params.image_u);
    const v = Number(params.image_v);
    if (!Number.isFinite(u) || !Number.isFinite(v)) {
      throw new SpatialValidationError("image_u and image_v must be finite numbers.");
    }
    const planePt = imageToPlane(wrap.solution.H, { u, v }, wrap.revision.unit);

    let posEntry = caseRec.positions.find(
      (p) => p.position.evidence_id === params.evidence_id && p.position.photo_id === wrap.revision.photo_id
    );
    if (!posEntry) {
      caseRec.counters.position += 1;
      const posId = `POS${String(caseRec.counters.position).padStart(3, "0")}`;
      posEntry = {
        position: {
          position_id: posId,
          case_id: caseId,
          evidence_id: params.evidence_id,
          photo_id: wrap.revision.photo_id,
          current_revision_id: `${posId}.R1`,
        },
        revisions: [],
      };
      caseRec.positions.push(posEntry);
    }

    const revNum = posEntry.revisions.length + 1;
    const revId = `${posEntry.position.position_id}.R${revNum}`;
    posEntry.position.current_revision_id = revId;

    const rev: PositionRevisionRecord = {
      position_revision_id: revId,
      position_id: posEntry.position.position_id,
      evidence_id: params.evidence_id,
      photo_id: wrap.revision.photo_id,
      plane_id: wrap.revision.plane_id,
      calibration_revision_id: wrap.revision.calibration_revision_id,
      image_u: u,
      image_v: v,
      plane_x: planePt.x,
      plane_y: planePt.y,
      unit: wrap.revision.unit,
      det_ref: params.det_ref ?? null,
      positioning_method: params.positioning_method ?? "manual",
      plane_membership_confirmed: Boolean(params.plane_membership_confirmed),
      off_plane_flag: Boolean(params.off_plane_flag),
      off_plane_reason: null,
      confirmation_status: "draft",
      notes: params.notes ?? null,
      created_by: params.actor ?? caseRec.investigator,
      created_at: new Date().toISOString(),
    };
    posEntry.revisions.push(rev);
    this.persistCase(caseRec);
    return { position: posEntry.position, revision: rev };
  }

  private findPositionRevision(caseRec: CaseRecord, posRevId: string): { entry: PositionEntry; rev: PositionRevisionRecord } {
    for (const entry of caseRec.positions) {
      const rev = entry.revisions.find((r) => r.position_revision_id === posRevId);
      if (rev) return { entry, rev };
    }
    throw new SpatialValidationError(`Position revision '${posRevId}' not found.`, 404);
  }

  confirmPosition(caseId: string, posRevId: string, planeMembershipConfirmed: boolean): PositionRevisionRecord {
    const caseRec = this.requireCase(caseId);
    const { rev } = this.findPositionRevision(caseRec, posRevId);
    if (!planeMembershipConfirmed && !rev.plane_membership_confirmed) {
      throw new SpatialValidationError(
        "Investigator must explicitly verify 'On-Plane Confirmed' before confirming a spatial position.",
        409
      );
    }
    const { wrap: calWrap } = this.findCalibrationRevision(caseRec, rev.calibration_revision_id);
    if (calWrap.revision.confirmation_status !== "confirmed") {
      throw new SpatialValidationError("Calibration must be confirmed before confirming an evidence position.", 409);
    }
    rev.plane_membership_confirmed = true;
    rev.confirmation_status = "confirmed";
    this.persistCase(caseRec);
    return rev;
  }

  markOffPlane(
    caseId: string,
    params: {
      evidence_id: string;
      photo_id: string;
      calibration_revision_id: string;
      reason?: string;
      off_plane_reason?: string;
      det_ref?: string | null;
      actor?: string;
    }
  ): PositionRevisionRecord {
    const reason = String(params.reason ?? params.off_plane_reason ?? "").trim();
    if (!reason) throw new SpatialValidationError("An explicit reason is required to mark an item off-plane.");
    const caseRec = this.requireCase(caseId);
    const photo = this.getPhoto(caseRec, params.photo_id);
    const { revision } = this.createPositionDraft(caseId, {
      evidence_id: params.evidence_id,
      calibration_revision_id: params.calibration_revision_id,
      image_u: photo.canonical_width / 2,
      image_v: photo.canonical_height / 2,
      det_ref: params.det_ref ?? null,
      positioning_method: "manual",
      plane_membership_confirmed: false,
      off_plane_flag: true,
      actor: params.actor,
    });
    revision.off_plane_reason = reason;
    revision.confirmation_status = "confirmed";
    this.persistCase(this.requireCase(caseId));
    return revision;
  }

  selectExportPosition(caseId: string, evidenceId: string, posRevId: string, actor = "investigator") {
    const caseRec = this.requireCase(caseId);
    const { rev } = this.findPositionRevision(caseRec, posRevId);
    if (rev.confirmation_status !== "confirmed" || rev.off_plane_flag) {
      throw new SpatialValidationError("Only confirmed on-plane positions may be selected for export.", 409);
    }
    const sel = {
      evidence_id: evidenceId,
      position_revision_id: posRevId,
      selected_by: actor,
      selected_at: new Date().toISOString(),
    };
    caseRec.exportSelections.set(evidenceId, sel);
    this.persistCase(caseRec);
    return sel;
  }

  isCalibrationCurrent(caseRec: CaseRecord, wrap: CalibrationRevisionWrap): boolean {
    const entry = caseRec.calibrations.find((c) => c.calibration.calibration_id === wrap.revision.calibration_id);
    if (!entry || entry.calibration.current_revision_id !== wrap.revision.calibration_revision_id) return false;
    const plane = caseRec.planes.find((p) => p.plane.plane_id === wrap.revision.plane_id);
    if (!plane || plane.plane.current_revision_id !== wrap.revision.plane_revision_id) return false;
    return true;
  }

  isPositionCurrent(caseRec: CaseRecord, rev: PositionRevisionRecord): boolean {
    const entry = caseRec.positions.find((p) => p.position.position_id === rev.position_id);
    if (!entry || entry.position.current_revision_id !== rev.position_revision_id) return false;
    try {
      const { wrap } = this.findCalibrationRevision(caseRec, rev.calibration_revision_id);
      return this.isCalibrationCurrent(caseRec, wrap);
    } catch {
      return false;
    }
  }

  measurePositions(
    caseId: string,
    params: {
      position_revision_id_a: string;
      position_revision_id_b: string;
      measurement_type?: string;
      include_uncertainty?: boolean;
      uncertainty_config?: Partial<UncertaintyConfig>;
      sigma_control_px?: number;
      sigma_position_px?: number;
      n_samples?: number;
      seed?: number;
      save?: boolean;
      actor?: string;
    }
  ) {
    const caseRec = this.requireCase(caseId);
    const { rev: revA } = this.findPositionRevision(caseRec, params.position_revision_id_a);
    const { rev: revB } = this.findPositionRevision(caseRec, params.position_revision_id_b);

    if (revA.confirmation_status !== "confirmed" || revB.confirmation_status !== "confirmed") {
      throw new SpatialValidationError("Both positions must be confirmed before measuring.", 409);
    }
    if (revA.off_plane_flag || revB.off_plane_flag) {
      throw new SpatialValidationError("Cannot measure planar distance for off-plane items.", 409);
    }
    if (revA.plane_id !== revB.plane_id) {
      throw new SpatialValidationError("Both positions must belong to the same calibrated plane.", 400);
    }

    const { wrap: calA } = this.findCalibrationRevision(caseRec, revA.calibration_revision_id);
    const { wrap: calB } = this.findCalibrationRevision(caseRec, revB.calibration_revision_id);
    if (calA.revision.calibration_state !== "metric_calibrated" || calB.revision.calibration_state !== "metric_calibrated") {
      throw new SpatialValidationError("Metric distance measurement requires metric_calibrated planes.", 400);
    }

    const { rev: planeRev } = this.getCurrentPlaneRevision(caseRec, revA.plane_id);
    const dx = revB.plane_x - revA.plane_x;
    const dy = revB.plane_y - revA.plane_y;
    const dist = Math.hypot(dx, dy);
    const dirLabel = axisDirectionLabel(dx, dy);

    let uncertainty: DistanceUncertaintyResult | null = null;
    if (params.include_uncertainty !== false) {
      const phA = this.getPhoto(caseRec, revA.photo_id);
      const phB = this.getPhoto(caseRec, revB.photo_id);
      const ucfg = params.uncertainty_config as
        | (Partial<UncertaintyConfig> & { sigma_control_px?: number; sigma_position_px?: number })
        | undefined;
      const sigmaCtrl = ucfg?.sigma_control_px ?? params.sigma_control_px;
      const sigmaPos = ucfg?.sigma_position_px ?? params.sigma_position_px;
      const resolvedClickError =
        ucfg?.click_error_px ??
        (sigmaCtrl !== undefined || sigmaPos !== undefined
          ? Math.max(Number(sigmaCtrl ?? 0), Number(sigmaPos ?? 0), 0.5)
          : undefined);
      const mergedConfig: Partial<UncertaintyConfig> = {
        ...ucfg,
        n_samples: ucfg?.n_samples ?? params.n_samples ?? 200,
        seed: ucfg?.seed ?? params.seed ?? 42,
        ...(resolvedClickError !== undefined ? { click_error_px: resolvedClickError } : {}),
      };
      uncertainty = simulateDistanceUncertainty(
        {
          calibration_id: calA.revision.calibration_id,
          photo_id: phA.photo_id,
          image_width: phA.canonical_width,
          image_height: phA.canonical_height,
          method: calA.revision.method,
          plane_width_m: planeRev.width_m ?? 4.0,
          plane_length_m: planeRev.length_m ?? 3.0,
          control_correspondences: calA.control_points.map((cp) => ({
            imagePoint: { u: cp.image_u, v: cp.image_v },
            planePoint: { x: cp.plane_x, y: cp.plane_y, unit: "meters" },
            label: cp.label,
          })),
          image_point: { u: revA.image_u, v: revA.image_v },
        },
        {
          calibration_id: calB.revision.calibration_id,
          photo_id: phB.photo_id,
          image_width: phB.canonical_width,
          image_height: phB.canonical_height,
          method: calB.revision.method,
          plane_width_m: planeRev.width_m ?? 4.0,
          plane_length_m: planeRev.length_m ?? 3.0,
          control_correspondences: calB.control_points.map((cp) => ({
            imagePoint: { u: cp.image_u, v: cp.image_v },
            planePoint: { x: cp.plane_x, y: cp.plane_y, unit: "meters" },
            label: cp.label,
          })),
          image_point: { u: revB.image_u, v: revB.image_v },
        },
        mergedConfig
      );
    }

    let persisted: MeasurementRecord | null = null;
    if (params.save !== false) {
      // Deduplicate by canonical unordered pair of exhibits on the same plane so re-measuring updates instead of duplicating!
      const pairKey = [revA.evidence_id, revB.evidence_id].sort().join("::");
      const existingIdx = caseRec.measurements.findIndex((m) => {
        if (m.measurement.plane_id !== revA.plane_id) return false;
        try {
          const { rev: eA } = this.findPositionRevision(caseRec, m.measurement.position_revision_id_a);
          const { rev: eB } = this.findPositionRevision(caseRec, m.measurement.position_revision_id_b);
          return [eA.evidence_id, eB.evidence_id].sort().join("::") === pairKey;
        } catch {
          return (
            [m.measurement.position_revision_id_a, m.measurement.position_revision_id_b].sort().join("::") ===
            [revA.position_revision_id, revB.position_revision_id].sort().join("::")
          );
        }
      });

      if (existingIdx >= 0) {
        const existingId = caseRec.measurements[existingIdx].measurement.measurement_id;
        persisted = {
          measurement_id: existingId,
          case_id: caseId,
          plane_id: revA.plane_id,
          position_revision_id_a: revA.position_revision_id,
          position_revision_id_b: revB.position_revision_id,
          measurement_type: params.measurement_type ?? "planar_distance",
          nominal_value: dist,
          distance_m: dist,
          dx_m: dx,
          dy_m: dy,
          axis_direction_label: dirLabel,
          unit: "meters",
          uncertainty,
          created_by: params.actor ?? caseRec.investigator,
          created_at: new Date().toISOString(),
        };
        caseRec.measurements[existingIdx] = { measurement: persisted };
      } else {
        caseRec.counters.measurement += 1;
        persisted = {
          measurement_id: `MEAS${String(caseRec.counters.measurement).padStart(3, "0")}`,
          case_id: caseId,
          plane_id: revA.plane_id,
          position_revision_id_a: revA.position_revision_id,
          position_revision_id_b: revB.position_revision_id,
          measurement_type: params.measurement_type ?? "planar_distance",
          nominal_value: dist,
          distance_m: dist,
          dx_m: dx,
          dy_m: dy,
          axis_direction_label: dirLabel,
          unit: "meters",
          uncertainty,
          created_by: params.actor ?? caseRec.investigator,
          created_at: new Date().toISOString(),
        };
        caseRec.measurements.push({ measurement: persisted });
      }
      this.persistCase(caseRec);
    }

    return {
      measurement: {
        distance_m: dist,
        dx_m: dx,
        dy_m: dy,
        axis_direction_label: dirLabel,
        unit: "meters",
      },
      uncertainty,
      persisted_record: persisted,
    };
  }

  /**
   * One-Click Automatic 2D Spatial Map Generation (Pillar 2):
   * Select scene photograph -> automatically isolate floor surface (SAM 3 + deterministic
   * fallback), estimate perspective horizon & coplanar floor quad, rectify the plane,
   * project all confirmed exhibits using physical geometry typing (point/line/polygon/footprint),
   * and flag off-plane items honestly without requiring manual corner clicking!
   */
  async generateAutoSpatialMapAsync(
    caseId: string,
    photoId: string,
    opts?: {
      plane_name?: string;
      known_width_m?: number | null;
      known_length_m?: number | null;
      require_dimensions?: boolean;
      use_sam3_surfaces?: boolean;
      actor?: string;
      fetchImpl?: typeof fetch;
    }
  ) {
    const caseRec = this.requireCase(caseId);
    const photo = this.getPhoto(caseRec, photoId);
    const actor = opts?.actor ?? caseRec.investigator;

    if (opts?.require_dimensions) {
      const w = opts.known_width_m;
      const l = opts.known_length_m;
      if (w == null || l == null || !Number.isFinite(w) || !Number.isFinite(l) || w <= 0 || l <= 0) {
        throw new SpatialValidationError(
          "Floor plan width and length in meters are required and must be positive numbers.",
          400
        );
      }
    }

    // Ensure canonical RGB pixels are available
    let rgb = photo.rgb;
    if (!rgb && photo.pngBytes.length >= 24) {
      const decoded = decodeImageToCanonicalRgb(photo.pngBytes, photo.mime_type, photo.exif_orientation);
      rgb = decoded.rgb;
      photo.rgb = rgb;
      photo.canonical_width = decoded.width;
      photo.canonical_height = decoded.height;
    }
    if (!rgb) {
      throw new SpatialValidationError("Photograph pixel buffer unavailable for automatic spatial analysis.", 400);
    }

    // 1. Optional single-batch SAM 3 surface segmentation (graceful fallback if unavailable)
    let surfaceSegments: Awaited<ReturnType<typeof segmentSceneSurfacesWithSam3>>["segments"] = [];
    if (opts?.use_sam3_surfaces !== false && isRoboflowConfigured()) {
      const surfRes = await segmentSceneSurfacesWithSam3({
        imageBytes: photo.pngBytes,
        imageWidth: photo.canonical_width,
        imageHeight: photo.canonical_height,
        fetchImpl: opts?.fetchImpl,
      });
      surfaceSegments = surfRes.segments;
    }

    // 2. Collect ONLY detected and approved (confirmed) exhibits linked to this photograph
    const detByRef = new Map(caseRec.detections.map((d) => [d.ref, d]));
    const photoExhibits = caseRec.evidence
      .filter((ev) => ev.photo_refs.includes(photo.ref) || (ev.source_det_ref && detByRef.get(ev.source_det_ref)?.photo_id === photo.photo_id))
      .map((ev) => {
        const det =
          (ev.source_det_ref ? detByRef.get(ev.source_det_ref) : null) ??
          caseRec.detections.find((d) => d.photo_id === photo.photo_id && d.evidence_ref === ev.ref) ??
          null;
        if (!det || det.photo_id !== photo.photo_id || det.disposition !== "confirmed") return null;
        return {
          evidence_id: ev.ref,
          evidence_ref: ev.ref,
          label: ev.label,
          category: ev.creation_source,
          bbox_xyxy: det.bbox_xyxy,
          anchor_uv: det.anchor_uv,
          mask: det.mask,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    // 3. Compute automatic coplanar floor quad + perspective homography + exhibit geometry projections
    const proposal = computeAutoSpatialMapProposal({
      rgb,
      width: photo.canonical_width,
      height: photo.canonical_height,
      surfaceSegments,
      exhibits: photoExhibits,
      knownWidthM: opts?.known_width_m ?? null,
      knownLengthM: opts?.known_length_m ?? null,
    });

    // 4. Create or update the confirmed Plane for this specific source photo
    const planeLabel =
      opts?.plane_name?.trim() ||
      `${photo.room ? `${photo.room.replace(/_/g, " ")} ` : ""}Floor Plan (${photo.photo_id})`;

    const existingAutoPlaneId =
      Object.entries(caseRec.autoSpatialMetadata).find(([, meta]) => meta.photo_id === photo.photo_id)?.[0] ?? null;
    const existingPlaneEntry = existingAutoPlaneId
      ? caseRec.planes.find((p) => p.plane.plane_id === existingAutoPlaneId)
      : undefined;

    let planeId: string;
    if (existingPlaneEntry) {
      planeId = existingPlaneEntry.plane.plane_id;
      const revNum = existingPlaneEntry.revisions.length + 1;
      const revId = `${planeId}.R${revNum}`;
      const rev: PlaneRevisionRecord = {
        plane_revision_id: revId,
        plane_id: planeId,
        revision_number: revNum,
        status: "confirmed",
        calibration_state: proposal.calibration_state,
        width_m: proposal.calibration_state === "metric_calibrated" ? proposal.plane_width : null,
        length_m: proposal.calibration_state === "metric_calibrated" ? proposal.plane_length : null,
        aspect_ratio:
          proposal.calibration_state === "rectified_unscaled"
            ? proposal.plane_width / Math.max(0.01, proposal.plane_length)
            : null,
        unit: proposal.calibration_state === "metric_calibrated" ? "meters" : "relative",
        created_by: actor,
        created_at: new Date().toISOString(),
      };
      existingPlaneEntry.plane.name = planeLabel;
      existingPlaneEntry.plane.room = photo.room || null;
      existingPlaneEntry.plane.description =
        proposal.calibration_state === "metric_calibrated"
          ? `Automatically generated 2D floor plan (${proposal.plane_width} m × ${proposal.plane_length} m metric scale).`
          : `Automatically generated unscaled 2D floor plan from ${photo.ref}.`;
      existingPlaneEntry.plane.current_revision_id = revId;
      existingPlaneEntry.revisions.push(rev);

      // Clear prior positions & measurements on this plane so regeneration produces clean updated coordinates & distances
      const stalePosRevIds = new Set<string>();
      const nextPositions: PositionEntry[] = [];
      for (const pe of caseRec.positions) {
        const keptRevs = pe.revisions.filter((r) => {
          if (r.plane_id === planeId) {
            stalePosRevIds.add(r.position_revision_id);
            return false;
          }
          return true;
        });
        if (keptRevs.length > 0) {
          if (!keptRevs.some((r) => r.position_revision_id === pe.position.current_revision_id)) {
            pe.position.current_revision_id = keptRevs[keptRevs.length - 1].position_revision_id;
          }
          nextPositions.push({ position: pe.position, revisions: keptRevs });
        }
      }
      caseRec.positions = nextPositions;
      caseRec.measurements = caseRec.measurements.filter(
        ({ measurement: m }) =>
          m.plane_id !== planeId &&
          !stalePosRevIds.has(m.position_revision_id_a) &&
          !stalePosRevIds.has(m.position_revision_id_b)
      );
      for (const [evId, sel] of Array.from(caseRec.exportSelections.entries())) {
        if (stalePosRevIds.has(sel.position_revision_id)) {
          caseRec.exportSelections.delete(evId);
        }
      }
    } else {
      const createdPlane = this.createPlane(caseId, {
        name: planeLabel,
        surface_type: "floor",
        room: photo.room || null,
        description:
          proposal.calibration_state === "metric_calibrated"
            ? `Automatically generated 2D floor plan (${proposal.plane_width} m × ${proposal.plane_length} m metric scale).`
            : `Automatically generated unscaled 2D floor plan from ${photo.ref}.`,
        calibration_state: proposal.calibration_state,
        width_m: proposal.calibration_state === "metric_calibrated" ? proposal.plane_width : null,
        length_m: proposal.calibration_state === "metric_calibrated" ? proposal.plane_length : null,
        aspect_ratio:
          proposal.calibration_state === "rectified_unscaled"
            ? proposal.plane_width / Math.max(0.01, proposal.plane_length)
            : null,
        confirm: true,
        actor,
      });
      planeId = createdPlane.plane.plane_id;
    }

    // 5. Create and confirm the perspective calibration revision
    const draftCal = this.createCalibrationDraft(caseId, {
      photo_id: photo.photo_id,
      plane_id: planeId,
      method: "four_point",
      correspondences: proposal.correspondences.map((c) => ({
        u: c.imagePoint.u,
        v: c.imagePoint.v,
        plane_x: c.planePoint.x,
        plane_y: c.planePoint.y,
        label: c.label,
      })),
      actor,
    });
    const confirmedCal = this.confirmCalibration(caseId, draftCal.revision.calibration_revision_id, { actor });
    const calRevId = confirmedCal.revision.calibration_revision_id;

    // 6. Automatically place each confirmed exhibit with physical geometry metadata
    const mappedRevisions: PositionRevisionRecord[] = [];
    for (const ex of proposal.mapped_exhibits) {
      const det = caseRec.detections.find((d) => d.photo_id === photo.photo_id && d.evidence_ref === ex.evidence_ref);
      if (ex.placement_status === "off_plane" || !ex.plane_xy) {
        const offRev = this.markOffPlane(caseId, {
          evidence_id: ex.evidence_ref,
          photo_id: photo.photo_id,
          calibration_revision_id: calRevId,
          reason: ex.limitation_note ?? "Off floor plane (wall or elevated surface).",
          det_ref: det?.ref ?? null,
          actor,
        });
        offRev.geometry_type = ex.geometry_type;
        offRev.plane_geometry = [];
        offRev.placement_status = "off_plane";
        offRev.limitation_note = ex.limitation_note;
        mappedRevisions.push(offRev);
        continue;
      }

      const posDraft = this.createPositionDraft(caseId, {
        evidence_id: ex.evidence_ref,
        calibration_revision_id: calRevId,
        image_u: ex.image_anchor_uv[0],
        image_v: ex.image_anchor_uv[1],
        det_ref: det?.ref ?? null,
        positioning_method: "auto_ground_contact",
        plane_membership_confirmed: true,
        off_plane_flag: false,
        notes: ex.limitation_note,
        actor,
      });
      const posConfirmed = this.confirmPosition(caseId, posDraft.revision.position_revision_id, true);
      posConfirmed.geometry_type = ex.geometry_type;
      posConfirmed.plane_geometry = ex.plane_geometry;
      posConfirmed.placement_status = ex.placement_status;
      posConfirmed.limitation_note = ex.limitation_note;
      mappedRevisions.push(posConfirmed);
    }

    // 7. If metric-calibrated AND >= 2 floor exhibits are mapped, automatically compute estimated pairwise distances
    const autoMeasurements: MeasurementRecord[] = [];
    if (proposal.calibration_state === "metric_calibrated") {
      const validOnPlane = mappedRevisions.filter((r) => !r.off_plane_flag && r.placement_status === "mapped");
      if (validOnPlane.length >= 2 && validOnPlane.length <= 20) {
        for (let i = 0; i < validOnPlane.length; i++) {
          for (let j = i + 1; j < validOnPlane.length; j++) {
            try {
              const m = this.measurePositions(caseId, {
                position_revision_id_a: validOnPlane[i].position_revision_id,
                position_revision_id_b: validOnPlane[j].position_revision_id,
                include_uncertainty: true,
                save: true,
                actor,
              });
              if (m.persisted_record) autoMeasurements.push(m.persisted_record);
            } catch {
              // Skip pairs that cannot be measured
            }
          }
        }
      }
    }

    caseRec.autoSpatialMetadata[planeId] = {
      plane_id: planeId,
      photo_id: photo.photo_id,
      confidence_level: proposal.confidence_level,
      horizon_v: proposal.horizon_v,
      floor_coverage_ratio: proposal.floor_coverage_ratio,
      surface_source: proposal.surface_source,
      observed_floor_polygon_plane: proposal.observed_floor_polygon_plane,
      architectural_features: proposal.architectural_features,
      warnings: proposal.warnings,
      limitations: proposal.limitations,
      generated_at: new Date().toISOString(),
    };

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "spatial_map",
      entity_ref: planeId,
      action: "auto_generated_2d_map",
      actor,
      details: {
        photo_id: photo.photo_id,
        calibration_state: proposal.calibration_state,
        confidence_level: proposal.confidence_level,
        surface_source: proposal.surface_source,
        mapped_exhibits: mappedRevisions.length,
        architectural_features: proposal.architectural_features.length,
      },
    });

    return {
      plane_id: planeId,
      calibration_revision_id: calRevId,
      calibration_state: proposal.calibration_state,
      confidence_level: proposal.confidence_level,
      surface_source: proposal.surface_source,
      mapped_exhibits: mappedRevisions,
      architectural_features: proposal.architectural_features,
      auto_measurements: autoMeasurements,
      warnings: proposal.warnings,
      limitations: proposal.limitations,
    };
  }

  // -------------------------------------------------------------------------
  // Pillar 3: Case-Aware Investigative Agent (Persistent Case-Isolated Chat)
  // -------------------------------------------------------------------------

  buildAgentCaseSnapshot(caseId: string): AgentCaseSnapshot {
    const caseRec = this.requireCase(caseId);
    const validRefs = new Set<string>();

    for (const n of caseRec.notes) {
      validRefs.add(n.ref);
      if (n.ref.includes(".")) validRefs.add(n.ref.split(".")[1]);
    }
    for (const c of caseRec.confirmedContext) {
      validRefs.add(c.context_id);
      if (c.context_id.startsWith("context.")) {
        validRefs.add(c.context_id.slice("context.".length));
      } else {
        validRefs.add(`context.${c.context_id}`);
      }
    }
    for (const t of caseRec.timeline) {
      validRefs.add(t.ref);
      if (t.ref.includes(".")) validRefs.add(t.ref.split(".")[1]);
    }
    for (const p of caseRec.photos) {
      validRefs.add(p.ref);
      validRefs.add(p.photo_id);
    }
    for (const d of caseRec.detections) {
      validRefs.add(d.ref);
      if (d.ref.includes(".")) validRefs.add(d.ref.split(".")[1]);
    }
    for (const e of caseRec.evidence) {
      validRefs.add(e.ref);
      if (e.ref.includes(".")) validRefs.add(e.ref.split(".")[1]);
    }
    for (const pl of caseRec.planes) {
      validRefs.add(pl.plane.plane_id);
      validRefs.add(`plane.${pl.plane.plane_id}`);
    }
    for (const m of caseRec.measurements) {
      validRefs.add(m.measurement.measurement_id);
      validRefs.add(`measurement.${m.measurement.measurement_id}`);
    }

    const evLabelByRef = new Map(caseRec.evidence.map((e) => [e.ref, e.label]));
    const posRevById = new Map<string, PositionRevisionRecord>();
    for (const pe of caseRec.positions) {
      for (const r of pe.revisions) posRevById.set(r.position_revision_id, r);
    }

    const spatialPlanes = caseRec.planes.map((pl) => {
      const planeRev =
        pl.revisions.find((r) => r.plane_revision_id === pl.plane.current_revision_id) ??
        pl.revisions[pl.revisions.length - 1];
      const planePositions = caseRec.positions
        .map((pe) => pe.revisions.find((r) => r.position_revision_id === pe.position.current_revision_id))
        .filter((r): r is PositionRevisionRecord => Boolean(r && r.plane_id === pl.plane.plane_id && r.confirmation_status === "confirmed"));
      const planeMeas = caseRec.measurements
        .map((m) => m.measurement)
        .filter((m) => m.plane_id === pl.plane.plane_id);

      return {
        plane_id: pl.plane.plane_id,
        plane_ref: `plane.${pl.plane.plane_id}`,
        name: pl.plane.name,
        calibration_state: planeRev?.calibration_state ?? "rectified_unscaled",
        unit: planeRev?.unit ?? "relative",
        plane_width: planeRev?.width_m ?? null,
        plane_length: planeRev?.length_m ?? null,
        positions: planePositions.map((pos) => ({
          position_id: pos.position_id,
          evidence_ref: pos.evidence_id,
          label: evLabelByRef.get(pos.evidence_id) ?? pos.evidence_id,
          geometry_type: pos.geometry_type ?? "point",
          plane_xy: pos.off_plane_flag ? null : ([pos.plane_x, pos.plane_y] as [number, number]),
          unit: pos.unit,
          in_supported_region: !pos.off_plane_flag && pos.placement_status !== "outside_floor_region",
          placement_status: pos.placement_status ?? (pos.off_plane_flag ? "off_plane" : "mapped"),
          limitation_note: pos.limitation_note ?? pos.off_plane_reason,
        })),
        measurements: planeMeas.map((m) => {
          const revA = posRevById.get(m.position_revision_id_a);
          const revB = posRevById.get(m.position_revision_id_b);
          return {
            measurement_id: m.measurement_id,
            ref: `measurement.${m.measurement_id}`,
            from_label: revA ? evLabelByRef.get(revA.evidence_id) ?? revA.evidence_id : m.position_revision_id_a,
            to_label: revB ? evLabelByRef.get(revB.evidence_id) ?? revB.evidence_id : m.position_revision_id_b,
            distance_m: m.distance_m,
            direction_label: m.axis_direction_label,
            reliability_state: m.uncertainty?.reliability_state ?? null,
            lower_p2_5: m.uncertainty?.lower_p2_5 ?? null,
            upper_p97_5: m.uncertainty?.upper_p97_5 ?? null,
          };
        }),
      };
    });

    return {
      case_id: caseRec.case_id,
      title: caseRec.title,
      lead_investigator: caseRec.investigator,
      summary: caseRec.description,
      notes: caseRec.notes.map((n) => ({
        note_id: n.ref,
        ref: n.ref,
        title: `${n.note_type.replace(/_/g, " ")} (${n.ref})`,
        note_type: n.note_type,
        author: n.author,
        content: n.text,
        created_at: n.created_at,
      })),
      entities: caseRec.entities,
      context_entries: caseRec.confirmedContext.map((c) => ({
        context_id: c.context_id,
        ref: c.context_id.startsWith("context.") ? c.context_id : `context.${c.context_id}`,
        category: c.category,
        content: c.content,
        source_ref: c.source_ref,
        source_excerpt: c.source_excerpt,
        attribution: c.attribution,
        status: c.status,
        verification_status: c.verification_status,
        temporal_expression: c.temporal_expression,
        temporal_precision: c.temporal_precision,
        event_time_role: c.event_time_role,
      })),
      timeline_events: caseRec.timeline.map((t) => ({
        ...t,
        source_ref: t.source_ref ?? "",
        attribution: t.attribution ?? "",
      })),
      overlapping_timeline_pairs: caseRec.overlappingTimelinePairs,
      photos: caseRec.photos.map((p) => ({
        photo_id: p.photo_id,
        ref: p.ref,
        label: p.original_filename || p.room || p.photo_id,
        room: p.room,
        standpoint: p.standpoint,
        width: p.canonical_width,
        height: p.canonical_height,
      })),
      detections: caseRec.detections.map((d) => ({
        ref: d.ref,
        photo_ref: `photo.${d.photo_id}`,
        label: d.label,
        confidence: d.confidence,
        disposition: d.disposition,
        evidence_ref: d.evidence_ref,
      })),
      evidence_items: caseRec.evidence.map((e) => ({
        evidence_id: e.ref,
        ref: e.ref,
        label: e.label,
        category: e.creation_source,
        disposition: "confirmed",
        photo_ref: e.photo_refs[0] ?? null,
        notes: e.description ?? "",
      })),
      spatial_planes: spatialPlanes,
      open_questions: caseRec.openQuestions.map((q) => ({
        question_id: q.question_id,
        question: `${q.title}: ${q.current_gap}${q.recommended_step ? ` (Next: ${q.recommended_step})` : ""}`,
        resolved: q.resolved,
        resolution_note: q.resolved_initials
          ? `Resolved by ${q.resolved_initials}${q.resolved_date ? ` on ${q.resolved_date}` : ""}`
          : null,
      })),
      valid_refs: validRefs,
    };
  }

  getAgentMessages(caseId: string): AgentMessageRecord[] {
    this.requireCase(caseId);
    return this.db.listAgentMessages(caseId, 500);
  }

  clearAgentMessages(caseId: string): void {
    this.requireCase(caseId);
    this.db.clearAgentMessages(caseId);
  }

  async sendAgentMessageAsync(
    caseId: string,
    userMessage: string,
    opts?: { use_llm?: boolean; fetchImpl?: typeof fetch; callbacks?: AgentStreamCallbacks }
  ): Promise<{
    user_message: AgentMessageRecord;
    assistant_message: AgentMessageRecord;
    used_fallback: boolean;
    fallback_reason: string | null;
  }> {
    this.requireCase(caseId);
    const trimmed = String(userMessage || "").trim();
    if (!trimmed) {
      throw new SpatialValidationError("Please enter a question for the investigative assistant.");
    }

    const existingHistory = this.db.listAgentMessages(caseId, 40);
    const userNow = new Date().toISOString();
    const userRec: AgentMessageRecord = {
      message_id: `MSG_U_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      case_id: caseId,
      role: "user",
      content: trimmed,
      cited_refs: [],
      tool_traces: [],
      model: null,
      created_at: userNow,
    };
    this.db.saveAgentMessage(userRec);

    const snapshot = this.buildAgentCaseSnapshot(caseId);
    const turn = await runInvestigativeAgentTurn({
      snapshot,
      history: existingHistory.map((m) => ({ role: m.role, content: m.content })),
      userMessage: trimmed,
      useLlm: opts?.use_llm !== false,
      fetchImpl: opts?.fetchImpl,
      callbacks: opts?.callbacks,
    });

    const assistantRec: AgentMessageRecord = {
      message_id: `MSG_A_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      case_id: caseId,
      role: "assistant",
      content: turn.reply,
      cited_refs: turn.cited_refs,
      tool_traces: turn.tool_traces,
      model: turn.model,
      created_at: new Date().toISOString(),
    };
    this.db.saveAgentMessage(assistantRec);

    return {
      user_message: userRec,
      assistant_message: assistantRec,
      used_fallback: turn.used_fallback,
      fallback_reason: turn.fallback_reason,
    };
  }

  getPlaneMultiphotoSummary(caseId: string, planeId: string) {
    const caseRec = this.requireCase(caseId);
    this.getCurrentPlaneRevision(caseRec, planeId);
    const calibratedPhotos = caseRec.calibrations
      .filter((c) => c.calibration.plane_id === planeId)
      .map((c) => c.calibration.photo_id);

    const obsByEv: Record<string, PositionRevisionRecord[]> = {};
    for (const pEntry of caseRec.positions) {
      for (const rev of pEntry.revisions) {
        if (rev.plane_id === planeId && rev.confirmation_status === "confirmed" && !rev.off_plane_flag) {
          if (!obsByEv[rev.evidence_id]) obsByEv[rev.evidence_id] = [];
          obsByEv[rev.evidence_id].push(rev);
        }
      }
    }

    const exportResolutions: Record<string, { status: string; selected_position_revision_id: string | null }> = {};
    for (const [evId, obs] of Object.entries(obsByEv)) {
      const explicit = caseRec.exportSelections.get(evId);
      if (explicit) {
        exportResolutions[evId] = { status: "explicit_selection", selected_position_revision_id: explicit.position_revision_id };
      } else if (obs.length === 1) {
        exportResolutions[evId] = { status: "single_observation", selected_position_revision_id: obs[0].position_revision_id };
      } else {
        exportResolutions[evId] = { status: "requires_selection", selected_position_revision_id: null };
      }
    }

    return {
      case_id: caseId,
      plane_id: planeId,
      calibrated_photos: calibratedPhotos,
      evidence_observations: obsByEv,
      export_resolutions: exportResolutions,
    };
  }

  // -------------------------------------------------------------------------
  // Module 6: Strictly Read-Only Dossier Collector & PDF Revision Generation
  // -------------------------------------------------------------------------

  buildReportRenderInput(
    caseRec: CaseRecord,
    reportRevisionId: string,
    config: ReportConfig
  ): { renderInput: ReportRenderInput; sourceFingerprint: string } {
    const sourceFingerprint = this.computeCaseSourceFingerprint(caseRec);
    const evLabelMap = new Map(caseRec.evidence.map((e) => [e.ref, e.label]));
    const posRevMap = new Map<string, PositionRevisionRecord>();
    for (const pe of caseRec.positions) {
      for (const r of pe.revisions) posRevMap.set(r.position_revision_id, r);
    }

    const photos = caseRec.photos.map((ph) => {
      const confirmedDets = caseRec.detections.filter(
        (d) => d.photo_id === ph.photo_id && d.disposition === "confirmed"
      );
      const annotatedPngBytes = ph.rgb
        ? renderAnnotatedPlatePng(
            ph.rgb,
            ph.canonical_width,
            ph.canonical_height,
            confirmedDets.map((d) => ({
              bbox_xyxy: d.bbox_xyxy,
              anchor_uv: d.anchor_uv,
              disposition: d.disposition,
              mask: d.mask,
            })),
            true
          )
        : ph.pngBytes;
      return {
        photo_id: ph.photo_id,
        ref: ph.ref,
        room: ph.room,
        standpoint: ph.standpoint,
        width: ph.width,
        height: ph.height,
        exif_orientation: ph.exif_orientation,
        sha256: ph.sha256,
        integrity_ok: ph.integrity_ok,
        originalPngBytes: ph.pngBytes,
        annotatedPngBytes,
        confirmedCallouts: confirmedDets.map((d) => ({
          ref: d.evidence_ref ?? d.ref,
          label: d.label,
          u: d.anchor_uv[0],
          v: d.anchor_uv[1],
        })),
      };
    });

    const spatial_planes = caseRec.planes
      .map((plEntry) => {
        const curPlaneRev =
          plEntry.revisions.find((r) => r.plane_revision_id === plEntry.plane.current_revision_id) ??
          plEntry.revisions[plEntry.revisions.length - 1];
        if (!curPlaneRev || curPlaneRev.status !== "confirmed") return null;

        const calWrap = caseRec.calibrations
          .filter((c) => c.calibration.plane_id === plEntry.plane.plane_id)
          .flatMap((c) => c.revisions)
          .filter((w) => w.revision.confirmation_status === "confirmed" && this.isCalibrationCurrent(caseRec, w))
          .pop();
        if (!calWrap) return null;

        const positions = caseRec.positions
          .flatMap((pe) => pe.revisions)
          .filter(
            (r) =>
              r.plane_id === plEntry.plane.plane_id &&
              r.confirmation_status === "confirmed" &&
              this.isPositionCurrent(caseRec, r)
          )
          .map((r) => ({
            position_revision_id: r.position_revision_id,
            evidence_id: r.evidence_id,
            evidence_label: evLabelMap.get(r.evidence_id) ?? r.evidence_id,
            plane_x: r.plane_x,
            plane_y: r.plane_y,
            unit: r.unit,
            off_plane_flag: r.off_plane_flag,
            off_plane_reason: r.off_plane_reason,
            uncertainty_radius_m: 0.04,
          }));

        const measurements = caseRec.measurements
          .map((m) => m.measurement)
          .filter((m) => m.plane_id === plEntry.plane.plane_id)
          .map((m) => {
            const pa = posRevMap.get(m.position_revision_id_a);
            const pb = posRevMap.get(m.position_revision_id_b);
            return {
              measurement_id: m.measurement_id,
              label_a: pa ? pa.evidence_id.replace("evidence.", "") : m.position_revision_id_a,
              label_b: pb ? pb.evidence_id.replace("evidence.", "") : m.position_revision_id_b,
              ax: pa?.plane_x ?? 0,
              ay: pa?.plane_y ?? 0,
              bx: pb?.plane_x ?? 0,
              by: pb?.plane_y ?? 0,
              distance_m: m.distance_m,
              axis_direction: m.axis_direction_label,
              ci_lower_m: m.uncertainty?.lower_p2_5 ?? null,
              ci_upper_m: m.uncertainty?.upper_p97_5 ?? null,
              reliability_state: m.uncertainty?.reliability_state ?? null,
              mc_samples: m.uncertainty?.total_samples ?? null,
            };
          });

        return {
          plane_id: plEntry.plane.plane_id,
          name: plEntry.plane.name,
          room: plEntry.plane.room ?? "scene",
          calibration_state: curPlaneRev.calibration_state,
          quality_state: calWrap.revision.quality_state,
          width_m: curPlaneRev.width_m,
          length_m: curPlaneRev.length_m,
          aspect_ratio: curPlaneRev.aspect_ratio,
          unit: curPlaneRev.unit,
          calibration_revision_id: calWrap.revision.calibration_revision_id,
          checkpoint_count: calWrap.checkpoints.length,
          checkpoint_rmse: (calWrap.revision.diagnostics.checkpoint_rmse as number | null) ?? null,
          condition_number: (calWrap.revision.diagnostics.normalized_condition_number as number | null) ?? null,
          independent_accuracy_established: Boolean(calWrap.revision.diagnostics.independent_accuracy_established),
          positions,
          measurements,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const evidence = caseRec.evidence.map((ev) => {
      const pos = caseRec.positions
        .flatMap((pe) => pe.revisions)
        .find((r) => r.evidence_id === ev.ref && r.confirmation_status === "confirmed" && this.isPositionCurrent(caseRec, r));
      const matchingNote = caseRec.notes.find((n) =>
        n.text.toLowerCase().includes(ev.label.toLowerCase().split(" ")[0])
      );
      return {
        ref: ev.ref,
        label: ev.label,
        description: ev.description,
        creation_source: ev.creation_source,
        source_det_ref: ev.source_det_ref,
        photo_refs: ev.photo_refs,
        field_note_excerpt: matchingNote ? `${matchingNote.ref}: ${matchingNote.text.slice(0, 140)}` : null,
        coordinate_label: pos
          ? pos.off_plane_flag
            ? `OFF-PLANE (${pos.off_plane_reason ?? "elevated"})`
            : `(${pos.plane_x.toFixed(2)}, ${pos.plane_y.toFixed(2)}) ${pos.unit === "meters" ? "m" : "rel"}`
          : "Not yet spatially mapped",
        cropPngBytes: this.getEvidenceCropBytes(caseRec.case_id, ev.ref),
      };
    });

    const latestAnalysis = caseRec.analysisSnapshots[caseRec.analysisSnapshots.length - 1] ?? null;
    const analysisIsCurrent = latestAnalysis
      ? latestAnalysis.source_fingerprint_sha256 === sourceFingerprint
      : true;

    const renderInput: ReportRenderInput = {
      case_id: caseRec.case_id,
      title: caseRec.title,
      subtitle: caseRec.subtitle,
      case_type: caseRec.case_type,
      description: caseRec.description,
      location: caseRec.location,
      incident_window_start: caseRec.incident_window_start,
      incident_window_end: caseRec.incident_window_end,
      status: caseRec.status,
      investigator: caseRec.investigator,
      report_revision_id: reportRevisionId,
      generated_at: new Date().toISOString(),
      source_fingerprint_sha256: sourceFingerprint,
      config,
      photos,
      evidence,
      notes: caseRec.notes.map((n) => ({
        ref: n.ref,
        revision: n.revision,
        note_type: n.note_type,
        author: n.author,
        created_at: n.created_at,
        text: n.text,
      })),
      confirmed_context: caseRec.confirmedContext
        .filter((c) => c.status === "active")
        .map((c) => ({
          context_id: c.context_id,
          category: c.category,
          content: c.content,
          source_ref: c.source_ref,
          attribution: c.attribution,
        })),
      entities: caseRec.entities
        .filter(
          (e) =>
            !isInvestigatorOrAuthor(
              e.canonical_name,
              e.aliases,
              e.role,
              caseRec.investigator,
              caseRec.investigator
            )
        )
        .map((e) => ({
          canonical_name: e.canonical_name,
          aliases: e.aliases,
          role: e.role,
          attributes: e.attributes,
        })),
      timeline: caseRec.timeline.map((t) => ({
        ref: t.ref,
        time_label: t.time_label,
        precision: t.precision,
        start_minutes: t.start_minutes,
        end_minutes: t.end_minutes,
        description: t.description,
        source_ref: t.source_ref,
        attribution: t.attribution,
        is_unresolved_window: t.is_unresolved_window,
      })),
      overlapping_timeline_pairs: caseRec.overlappingTimelinePairs,
      spatial_planes,
      tier_a_flags: latestAnalysis?.tier_a_flags ?? [],
      advisory_findings: latestAnalysis?.advisory_findings ?? [],
      open_questions: caseRec.openQuestions.map((q) => ({
        question_id: q.question_id,
        title: q.title,
        current_gap: q.current_gap,
        recommended_step: q.recommended_step,
        resolved: q.resolved,
        resolved_initials: q.resolved_initials,
        resolved_date: q.resolved_date,
      })),
      analysis_snapshot_id: latestAnalysis?.analysis_id ?? null,
      analysis_is_current: analysisIsCurrent,
      excluded_counts: {
        unreviewed_detections: caseRec.detections.filter((d) => d.disposition === "unreviewed").length,
        dismissed_detections: caseRec.detections.filter((d) => d.disposition === "dismissed").length,
        pending_extractions: caseRec.extractionCandidates.filter((c) => c.status === "pending").length,
        rejected_extractions: caseRec.extractionCandidates.filter((c) => c.status === "rejected").length,
      },
    };
    return { renderInput, sourceFingerprint };
  }

  async generateReport(
    caseId: string,
    params: { report_id?: string | null; title?: string | null; config?: Partial<ReportConfig>; actor?: string }
  ): Promise<{ report: ReportEntry; revision: ReportRevisionRecord }> {
    const caseRec = this.requireCase(caseId);
    const config: ReportConfig = {
      include_notes: params.config?.include_notes !== false,
      include_photos: params.config?.include_photos !== false,
      include_spatial: params.config?.include_spatial !== false,
      include_timeline: params.config?.include_timeline !== false,
      include_analysis: params.config?.include_analysis !== false,
      include_limitations_and_provenance: true,
    };

    let report: ReportEntry | undefined;
    if (params.report_id) {
      report = caseRec.reports.find((r) => r.report_id === params.report_id);
      if (!report) throw new SpatialValidationError(`Report '${params.report_id}' not found.`, 404);
    } else if (caseRec.reports.length > 0) {
      report = caseRec.reports[0];
    } else {
      caseRec.counters.report += 1;
      const rptId = `RPT${String(caseRec.counters.report).padStart(3, "0")}`;
      const now = new Date().toISOString();
      report = {
        case_id: caseId,
        report_id: rptId,
        title: params.title || `${caseRec.title} — Investigation Dossier`,
        current_revision_id: `${rptId}.R1`,
        created_by: params.actor ?? caseRec.investigator,
        created_at: now,
        updated_at: now,
        revisions: [],
      };
      caseRec.reports.push(report);
    }

    const revNum = report.revisions.length + 1;
    const revId = `${report.report_id}.R${revNum}`;
    const { renderInput, sourceFingerprint } = this.buildReportRenderInput(caseRec, revId, config);
    const { pdfBytes, pageCount } = await renderForensicReportPdf(renderInput);

    const relPath = `cases/${caseId}/reports/${report.report_id}/${revId}.pdf`;
    const { sha256 } = this.db.persistBinaryAsset({
      asset_key: `${caseId}::${revId}`,
      case_id: caseId,
      category: "report_pdf",
      relative_path: relPath,
      bytes: pdfBytes,
      mime_type: "application/pdf",
      immutable: true,
    });

    const now = new Date().toISOString();
    const actor = params.actor ?? caseRec.investigator;
    const rev: ReportRevisionRecord = {
      report_revision_id: revId,
      report_id: report.report_id,
      revision_number: revNum,
      source_fingerprint_sha256: sourceFingerprint,
      is_current_state: true,
      page_count: pageCount,
      pdf_size_bytes: pdfBytes.length,
      pdf_sha256: sha256,
      asset_rel_path: relPath,
      created_by: actor,
      created_at: now,
      config,
      pdfBytes,
    };

    report.revisions.push(rev);
    report.current_revision_id = revId;
    report.updated_at = now;

    this.db.persistReportRevisionRow({
      report_revision_id: revId,
      case_id: caseId,
      report_id: report.report_id,
      revision_number: revNum,
      title: report.title,
      source_fingerprint_sha256: sourceFingerprint,
      pdf_sha256: sha256,
      pdf_size_bytes: pdfBytes.length,
      page_count: pageCount,
      relative_path: relPath,
      config_json: JSON.stringify(config),
      created_by: actor,
      created_at: now,
    });

    this.persistCase(caseRec);
    this.db.appendAuditEvent({
      case_id: caseId,
      entity_type: "report",
      entity_ref: revId,
      action: "generated",
      actor,
      details: { page_count: pageCount, pdf_sha256: sha256, source_fingerprint_sha256: sourceFingerprint },
    });
    return { report, revision: rev };
  }

  findReportRevision(caseId: string, revId: string): ReportRevisionRecord {
    const caseRec = this.requireCase(caseId);
    for (const rpt of caseRec.reports) {
      const rev = rpt.revisions.find((r) => r.report_revision_id === revId);
      if (rev) return rev;
    }
    throw new SpatialValidationError(`Report revision '${revId}' not found.`, 404);
  }

  verifyCaseIntegrity(caseId: string) {
    const caseRec = this.requireCase(caseId);
    const liveFingerprint = this.computeCaseSourceFingerprint(caseRec);
    const dbAssets = this.db.verifyCaseAssetsIntegrity(caseId);
    const migrations = this.db.listMigrations();
    return {
      ok: dbAssets.ok && caseRec.photos.every((p) => p.integrity_ok),
      case_id: caseId,
      storage_engine: this.db.dbPath === ":memory:" ? "node:sqlite (in-memory)" : "node:sqlite (SQLite WAL)",
      migrations_applied: migrations.length,
      live_source_fingerprint_sha256: liveFingerprint,
      photos_checked: caseRec.photos.length,
      spatial_assets_checked: caseRec.spatialAssets.size,
      reports_checked: caseRec.reports.reduce((acc, r) => acc + r.revisions.length, 0),
      managed_assets_checked: dbAssets.checked,
      issues: dbAssets.issues,
    };
  }

  /**
   * Exports strict Draft-07 `case_context.json` matching schemas/case_context.schema.json.
   * Enforces the evidentiary authority firewall: ONLY confirmed/investigator-reviewed records
   * are emitted; zero raw mask arrays, zero unreviewed detections, and zero pending extractions leak.
   */
  exportDraft07CaseContext(caseId: string) {
    const caseRec = this.requireCase(caseId);
    const liveFingerprint = this.computeCaseSourceFingerprint(caseRec);

    const photos = caseRec.photos.map((p) => ({
      ref: p.ref,
      photo_id: p.photo_id,
      room: p.room,
      view: p.standpoint,
      canonical_dimensions: [p.canonical_width, p.canonical_height],
      exif_orientation: p.exif_orientation,
      sha256: p.sha256,
      detections: caseRec.detections
        .filter((d) => d.photo_id === p.photo_id && d.disposition === "confirmed")
        .map((d) => ({
          ref: d.ref,
          class: d.canonical_label,
          display_label: d.label,
          conf: d.confidence,
          bbox_xyxy: d.bbox_xyxy,
          anchor_uv: d.anchor_uv,
          disposition: d.disposition,
          evidence_ref: d.evidence_ref,
        })),
    }));

    const confirmedPositions = caseRec.positions.flatMap((pe) =>
      pe.revisions
        .filter((r) => r.confirmation_status === "confirmed" && this.isPositionCurrent(caseRec, r))
        .map((r) => ({
          position_revision_id: r.position_revision_id,
          evidence_ref: r.evidence_id,
          photo_ref: `photo.${r.photo_id}`,
          plane_id: r.plane_id,
          calibration_revision_id: r.calibration_revision_id,
          plane_xy: r.off_plane_flag ? null : [r.plane_x, r.plane_y],
          unit: r.unit,
          off_plane_flag: r.off_plane_flag,
          off_plane_reason: r.off_plane_reason,
          positioning_method: r.positioning_method,
        }))
    );

    const evidence = caseRec.evidence.map((e) => {
      const sel = caseRec.exportSelections.get(e.ref);
      const pos =
        confirmedPositions.find((p) => sel && p.position_revision_id === sel.position_revision_id) ??
        confirmedPositions.find((p) => p.evidence_ref === e.ref) ??
        null;
      return {
        ref: e.ref,
        label: e.label,
        description: e.description,
        creation_source: e.creation_source,
        det_ref: e.source_det_ref,
        photo_refs: e.photo_refs,
        map_ref: pos ? pos.position_revision_id : null,
        plane_xy: pos?.plane_xy ?? null,
      };
    });

    const notes = caseRec.notes.map((n) => ({
      ref: n.ref,
      revision: n.revision,
      type: n.note_type,
      author: n.author,
      text: n.text,
      created_at: n.created_at,
    }));

    const confirmed_context = caseRec.confirmedContext
      .filter((c) => c.status === "active")
      .map((c) => ({
        context_id: c.context_id,
        category: c.category,
        content: c.content,
        source_ref: c.source_ref,
        source_excerpt: c.source_excerpt,
        attribution: c.attribution,
        temporal_expression: c.temporal_expression,
      }));

    const timeline = caseRec.timeline.map((t) => ({
      ref: t.ref,
      time: t.time_label,
      precision: t.precision,
      description: t.description,
      source: t.source_ref,
      attribution: t.attribution,
    }));

    return {
      schema_version: "1.0.0",
      exported_at: new Date().toISOString(),
      source_fingerprint_sha256: liveFingerprint,
      case: {
        id: caseRec.case_id,
        title: caseRec.title,
        type: caseRec.case_type,
        status: caseRec.status,
        location: caseRec.location,
        investigator: caseRec.investigator,
        rooms_covered: Array.from(new Set(caseRec.photos.map((p) => p.room))),
        incident_window: {
          start: caseRec.incident_window_start,
          end: caseRec.incident_window_end,
        },
      },
      photos,
      evidence,
      notes,
      confirmed_context,
      timeline,
      spatial: {
        planes: caseRec.planes
          .map((p) => {
            const rev = p.revisions[p.revisions.length - 1];
            if (!rev || rev.status !== "confirmed") return null;
            return {
              plane_id: p.plane.plane_id,
              name: p.plane.name,
              surface_type: p.plane.surface_type,
              room: p.plane.room,
              calibration_state: rev.calibration_state,
              width_m: rev.width_m,
              length_m: rev.length_m,
              unit: rev.unit,
            };
          })
          .filter(Boolean),
        positions: confirmedPositions,
        measurements: caseRec.measurements.map(({ measurement: m }) => ({
          measurement_id: m.measurement_id,
          plane_id: m.plane_id,
          position_revision_id_a: m.position_revision_id_a,
          position_revision_id_b: m.position_revision_id_b,
          distance_m: m.distance_m,
          dx_m: m.dx_m,
          dy_m: m.dy_m,
          axis_direction_label: m.axis_direction_label,
          uncertainty_ci95:
            m.uncertainty && m.uncertainty.lower_p2_5 !== null && m.uncertainty.upper_p97_5 !== null
              ? [m.uncertainty.lower_p2_5, m.uncertainty.upper_p97_5]
              : null,
        })),
      },
      excluded_unreviewed_summary: {
        unreviewed_detections: caseRec.detections.filter((d) => d.disposition === "unreviewed").length,
        dismissed_detections: caseRec.detections.filter((d) => d.disposition === "dismissed").length,
        pending_extractions: caseRec.extractionCandidates.filter((c) => c.status === "pending").length,
        withdrawn_context: caseRec.confirmedContext.filter((c) => c.status === "withdrawn").length,
      },
    };
  }

  /**
   * Serializes a complete, frontend-ready investigation dossier payload for a case.
   */
  getFullCasePayload(caseId: string) {
    const caseRec = this.requireCase(caseId);
    const liveFingerprint = this.computeCaseSourceFingerprint(caseRec);
    const latestAnalysis = caseRec.analysisSnapshots[caseRec.analysisSnapshots.length - 1] ?? null;

    return {
      case: {
        case_id: caseRec.case_id,
        title: caseRec.title,
        subtitle: caseRec.subtitle,
        case_type: caseRec.case_type,
        description: caseRec.description,
        location: caseRec.location,
        incident_window_start: caseRec.incident_window_start,
        incident_window_end: caseRec.incident_window_end,
        status: caseRec.status,
        investigator: caseRec.investigator,
        created_at: caseRec.created_at,
        source_fingerprint_sha256: liveFingerprint,
      },
      integrations: {
        llm_configured: isAnyLlmConfigured(),
        configured_providers: getConfiguredProviders(),
        groq_configured: isGroqConfigured(),
        groq_model: getGroqModelName(),
        roboflow_configured: isRoboflowConfigured(),
      },
      photos: caseRec.photos.map((p) => ({
        photo_id: p.photo_id,
        ref: p.ref,
        room: p.room,
        standpoint: p.standpoint,
        original_filename: p.original_filename,
        width: p.width,
        height: p.height,
        canonical_width: p.canonical_width,
        canonical_height: p.canonical_height,
        exif_orientation: p.exif_orientation,
        sha256: p.sha256,
        integrity_ok: p.integrity_ok,
        ingested_by: p.ingested_by,
        ingested_at: p.ingested_at,
        image_url: `/api/cases/${encodeURIComponent(caseId)}/photos/${encodeURIComponent(p.photo_id)}/image.png`,
        annotated_confirmed_url: `/api/cases/${encodeURIComponent(caseId)}/photos/${encodeURIComponent(p.photo_id)}/annotated.png?confirmedOnly=1`,
        annotated_all_url: `/api/cases/${encodeURIComponent(caseId)}/photos/${encodeURIComponent(p.photo_id)}/annotated.png?confirmedOnly=0`,
      })),
      detections: caseRec.detections.map((d) => ({
        ref: d.ref,
        photo_id: d.photo_id,
        label: d.label,
        canonical_label: d.canonical_label,
        source_model: d.source_model,
        disposition: d.disposition,
        dismissal_reason: d.dismissal_reason,
        confidence: d.confidence,
        bbox_xyxy: d.bbox_xyxy,
        anchor_uv: d.anchor_uv,
        evidence_ref: d.evidence_ref,
        mask_path: d.mask_path,
        reviewed_by: d.reviewed_by,
        reviewed_at: d.reviewed_at,
      })),
      evidence: caseRec.evidence.map((e) => ({
        ...e,
        crop_url: e.source_det_ref
          ? `/api/cases/${encodeURIComponent(caseId)}/evidence/${encodeURIComponent(e.ref)}/crop.png`
          : null,
      })),
      notes: caseRec.notes,
      entities: caseRec.entities.filter(
        (e) =>
          !isInvestigatorOrAuthor(
            e.canonical_name,
            e.aliases,
            e.role,
            caseRec.investigator,
            caseRec.investigator
          )
      ),
      extraction_candidates: caseRec.extractionCandidates,
      confirmed_context: caseRec.confirmedContext,
      extraction_coverage: caseRec.extractionCoverageByNote,
      timeline: caseRec.timeline,
      overlapping_timeline_pairs: caseRec.overlappingTimelinePairs,
      auto_spatial_metadata: caseRec.autoSpatialMetadata,
      agent_messages: this.db.listAgentMessages(caseId, 500),
      analysis: {
        latest: latestAnalysis
          ? {
              ...latestAnalysis,
              is_current_state: latestAnalysis.source_fingerprint_sha256 === liveFingerprint,
            }
          : null,
        history_count: caseRec.analysisSnapshots.length,
        groq_configured: isGroqConfigured(),
        groq_model: getGroqModelName(),
      },
      open_questions: caseRec.openQuestions,
      planes: caseRec.planes,
      calibrations: caseRec.calibrations.map((c) => ({
        calibration: c.calibration,
        revisions: c.revisions.map((w) => ({
          revision: w.revision,
          status: { is_current: this.isCalibrationCurrent(caseRec, w) },
          control_points: w.control_points,
          checkpoints: w.checkpoints,
        })),
      })),
      positions: caseRec.positions.map((p) => ({
        position: p.position,
        revisions: p.revisions.map((r) => ({
          revision: r,
          status: { is_current: this.isPositionCurrent(caseRec, r) },
        })),
      })),
      measurements: caseRec.measurements.map((m) => ({
        measurement: m.measurement,
        status: { is_current: true },
      })),
      export_selections: Object.fromEntries(caseRec.exportSelections.entries()),
      reports: caseRec.reports.map((rpt) => ({
        case_id: rpt.case_id,
        report_id: rpt.report_id,
        title: rpt.title,
        current_revision_id: rpt.current_revision_id,
        created_by: rpt.created_by,
        created_at: rpt.created_at,
        updated_at: rpt.updated_at,
        revisions: rpt.revisions.map(({ pdfBytes: _omit, ...rev }) => ({
          ...rev,
          is_current_state: rev.source_fingerprint_sha256 === liveFingerprint,
          preview_url: `/api/cases/${encodeURIComponent(caseId)}/reports/${encodeURIComponent(rev.report_revision_id)}/pdf`,
          download_url: `/api/cases/${encodeURIComponent(caseId)}/reports/${encodeURIComponent(rev.report_revision_id)}/pdf?download=1`,
        })),
      })),
      audit_events: this.db.listAuditEvents(caseId, 40),
      integrity: this.verifyCaseIntegrity(caseId),
    };
  }
}
