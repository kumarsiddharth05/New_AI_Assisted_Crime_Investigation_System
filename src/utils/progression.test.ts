import assert from "node:assert/strict";
import test from "node:test";
import type { CaseListItem, CaseWorkspacePayload } from "../types.ts";
import {
  computeInvestigationProgression,
  summarizeHubCaseProgress,
} from "./progression.ts";

function makeBlankWorkspace(): CaseWorkspacePayload {
  return {
    case: {
      case_id: "CASE-001",
      title: "West Dock Storage Entry",
      subtitle: "",
      case_type: "burglary",
      description: "Initial intake record.",
      location: "Pier 7 Storage Unit 12",
      incident_window_start: null,
      incident_window_end: null,
      status: "open",
      investigator: "Det. M. Alvarez",
      created_at: "2026-12-14T10:00:00.000Z",
      source_fingerprint_sha256: "abc123def456",
    },
    integrations: {
      groq_configured: true,
      groq_model: "openai/gpt-oss-120b",
      roboflow_configured: true,
    },
    photos: [],
    detections: [],
    evidence: [],
    notes: [],
    extraction_candidates: [],
    confirmed_context: [],
    timeline: [],
    overlapping_timeline_pairs: [],
    analysis: {
      latest: null,
      history_count: 0,
      groq_configured: true,
      groq_model: "openai/gpt-oss-120b",
    },
    open_questions: [],
    planes: [],
    calibrations: [],
    positions: [],
    measurements: [],
    export_selections: {},
    reports: [],
    audit_events: [],
    integrity: {
      ok: true,
      case_id: "CASE-001",
      storage_engine: "node:sqlite",
      migrations_applied: 5,
      live_source_fingerprint_sha256: "abc123def456",
      photos_checked: 0,
      spatial_assets_checked: 0,
      reports_checked: 0,
      managed_assets_checked: 0,
      issues: [],
    },
  };
}

test("computeInvestigationProgression guides a brand-new empty case naturally from zero", () => {
  const ws = makeBlankWorkspace();
  const prog = computeInvestigationProgression(ws);

  assert.equal(prog.isBrandNewCase, true);
  assert.equal(prog.completedCount, 0);
  assert.equal(prog.recommendedActions.length, 2);
  assert.equal(prog.recommendedActions[0].id, "ingest-first-photo");
  assert.equal(prog.recommendedActions[0].tab, "plates");
  assert.equal(prog.recommendedActions[0].actionCue, "upload-photo");
  assert.equal(prog.recommendedActions[1].id, "log-first-note");
  assert.equal(prog.semanticGateReadiness.spatial.ready, false);
  assert.equal(prog.semanticGateReadiness.timeline.ready, false);
  assert.equal(prog.semanticGateReadiness.contextual.ready, false);
});

test("computeInvestigationProgression adapts as photos, detections, notes, spatial calibration, analysis, and dossier progress", () => {
  const ws = makeBlankWorkspace();

  // 1) Upload photo -> should recommend SAM 3 / marking region + writing note
  ws.photos.push({
    photo_id: "IMG_001",
    ref: "photo.IMG_001",
    room: "Unit 12",
    standpoint: "Doorway looking north",
    original_filename: "unit12.png",
    width: 640,
    height: 480,
    canonical_width: 640,
    canonical_height: 480,
    exif_orientation: 1,
    sha256: "aaa",
    integrity_ok: true,
    ingested_by: "Det. M. Alvarez",
    ingested_at: "2026-12-14T10:05:00.000Z",
    image_url: "/img.png",
    annotated_confirmed_url: "/ann.png",
    annotated_all_url: "/ann_all.png",
  });
  let prog = computeInvestigationProgression(ws);
  assert.equal(prog.isBrandNewCase, false);
  assert.equal(prog.stages[0].status, "complete");
  assert.ok(prog.recommendedActions.some((a) => a.id === "detect-or-mark"));

  // 2) Add unreviewed detection -> should flag Evidence stage as attention
  ws.detections.push({
    ref: "det.D001",
    photo_id: "IMG_001",
    label: "Crowbar",
    canonical_label: "crowbar",
    source_model: "sam3",
    disposition: "unreviewed",
    dismissal_reason: null,
    confidence: 0.86,
    bbox_xyxy: [10, 10, 80, 80],
    anchor_uv: [45, 80],
    evidence_ref: null,
    mask_path: null,
    reviewed_by: null,
    reviewed_at: null,
  });
  prog = computeInvestigationProgression(ws);
  assert.equal(prog.stages[1].status, "attention");
  assert.ok(prog.recommendedActions.some((a) => a.id === "review-detections"));

  // 3) Confirm & promote detection + add 2 notes with pending extraction
  ws.detections[0].disposition = "confirmed";
  ws.detections[0].evidence_ref = "evidence.E1";
  ws.evidence.push({
    ref: "evidence.E1",
    label: "Steel Crowbar",
    description: "Found near door frame",
    creation_source: "promoted_detection",
    source_det_ref: "det.D001",
    photo_refs: ["photo.IMG_001"],
    created_by: "Det. M. Alvarez",
    created_at: "2026-12-14T10:10:00.000Z",
    updated_at: "2026-12-14T10:10:00.000Z",
    crop_url: "/crop.png",
  });
  ws.notes.push(
    {
      ref: "note.N1",
      revision: 1,
      note_type: "observation",
      author: "Det. M. Alvarez",
      text: "At 21:15 security camera logged movement at Unit 12.",
      created_at: "2026-12-14T10:12:00.000Z",
      updated_at: "2026-12-14T10:12:00.000Z",
      revisions: [],
    },
    {
      ref: "note.N2",
      revision: 1,
      note_type: "witness_statement",
      author: "Det. M. Alvarez",
      text: "At 21:20 guard reported Unit 12 padlock intact.",
      created_at: "2026-12-14T10:14:00.000Z",
      updated_at: "2026-12-14T10:14:00.000Z",
      revisions: [],
    }
  );
  ws.extraction_candidates.push({
    candidate_id: "EXT1",
    note_ref: "note.N1",
    note_revision: 1,
    category: "temporal_information",
    content: "Camera logged movement at 21:15",
    source_excerpt: "At 21:15 security camera logged movement",
    attribution: "Det. M. Alvarez",
    temporal_expression: "21:15",
    status: "pending",
    rejection_reason: null,
    promoted_context_id: null,
    extraction_engine: "groq",
    created_at: "2026-12-14T10:15:00.000Z",
    reviewed_by: null,
    reviewed_at: null,
  });

  prog = computeInvestigationProgression(ws);
  assert.equal(prog.stages[1].status, "complete");
  assert.equal(prog.stages[3].status, "attention");
  assert.equal(prog.semanticGateReadiness.spatial.ready, true);
  assert.equal(prog.semanticGateReadiness.timeline.ready, true);
  assert.equal(prog.semanticGateReadiness.contextual.ready, true);
  assert.ok(prog.recommendedActions.some((a) => a.id === "review-extractions"));

  // 4) Stale analysis triggers attention badge
  ws.extraction_candidates[0].status = "accepted";
  ws.confirmed_context.push({
    context_id: "CTX1",
    category: "temporal_information",
    content: "Camera logged movement at 21:15",
    source_ref: "note.N1",
    source_excerpt: "At 21:15 security camera logged movement",
    attribution: "Det. M. Alvarez",
    temporal_expression: "21:15",
    status: "active",
    verification_status: "investigator_reviewed",
    created_by: "Det. M. Alvarez",
    created_at: "2026-12-14T10:16:00.000Z",
  });
  ws.timeline.push({
    ref: "timeline.T1",
    time_label: "21:15",
    precision: "exact",
    sort_key: "21:15",
    start_minutes: 1275,
    end_minutes: null,
    description: "Camera logged movement",
    source_ref: "note.N1",
    attribution: "Det. M. Alvarez",
    context_id: "CTX1",
    is_unresolved_window: false,
  });
  ws.analysis.latest = {
    analysis_id: "AN-1",
    created_at: "2026-12-14T10:20:00.000Z",
    created_by: "Det. M. Alvarez",
    source_fingerprint_sha256: "older_fp",
    is_current_state: false,
    tier_a_flags: [],
    advisory_findings: [],
    tier_b_mode: "live_groq",
  };
  prog = computeInvestigationProgression(ws);
  assert.equal(prog.stages[4].status, "attention");
  assert.equal(prog.stages[4].attentionBadge, "Stale");
});

test("summarizeHubCaseProgress computes clear stage labels for Casebook Hub cards", () => {
  const base: CaseListItem = {
    case_id: "CASE-001",
    title: "New Case",
    subtitle: "",
    case_type: "general",
    status: "open",
    investigator: "Det. Alvarez",
    location: "Pier 7",
    created_at: "2026-12-14T10:00:00.000Z",
    updated_at: "2026-12-14T10:00:00.000Z",
    photo_count: 0,
    detection_count: 0,
    unreviewed_detection_count: 0,
    evidence_count: 0,
    plane_count: 0,
    confirmed_calibration_count: 0,
    confirmed_position_count: 0,
    measurement_count: 0,
    note_count: 0,
    pending_extraction_count: 0,
    confirmed_context_count: 0,
    timeline_count: 0,
    analysis_count: 0,
    analysis_is_current: false,
    report_count: 0,
    open_question_count: 0,
    is_demo_case: false,
  };

  const intake = summarizeHubCaseProgress(base);
  assert.equal(intake.stageLabel, "Intake Opened");
  assert.equal(intake.completedStages, 0);

  const review = summarizeHubCaseProgress({
    ...base,
    photo_count: 1,
    unreviewed_detection_count: 3,
  });
  assert.equal(review.stageLabel, "Evidence Review");
  assert.equal(review.hasPendingReview, true);

  const published = summarizeHubCaseProgress({
    ...base,
    photo_count: 2,
    evidence_count: 2,
    confirmed_calibration_count: 1,
    confirmed_position_count: 2,
    measurement_count: 1,
    note_count: 2,
    timeline_count: 2,
    analysis_count: 1,
    analysis_is_current: true,
    report_count: 1,
  });
  assert.equal(published.stageLabel, "Dossier Published");
  assert.equal(published.completedStages, 6);

  const pendingFacts = summarizeHubCaseProgress({
    ...base,
    photo_count: 1,
    note_count: 1,
    timeline_count: 1,
    unverified_context_count: 2,
  });
  assert.equal(pendingFacts.stageLabel, "Key Facts Verification");
  assert.equal(pendingFacts.hasPendingReview, true);
  assert.equal(pendingFacts.nextStepHint, "2 key facts to verify");
});

test("computeInvestigationProgression marks Notes & Timeline as attention until extracted key facts are verified", () => {
  const ws = makeBlankWorkspace();
  ws.notes.push({
    ref: "note.N1",
    revision: 1,
    note_type: "observation",
    author: "Det. M. Alvarez",
    text: "At 21:15 witness heard glass shatter.",
    created_at: "2026-12-14T10:12:00.000Z",
    updated_at: "2026-12-14T10:12:00.000Z",
    revisions: [],
  });
  ws.confirmed_context.push({
    context_id: "CTX1",
    category: "witness_statement",
    content: "Witness heard glass shatter at 21:15",
    source_ref: "note.N1",
    source_excerpt: "At 21:15 witness heard glass shatter.",
    attribution: "Det. M. Alvarez",
    temporal_expression: "21:15",
    status: "active",
    verification_status: "auto_extracted",
    created_by: "Det. M. Alvarez",
    created_at: "2026-12-14T10:13:00.000Z",
  });
  ws.timeline.push({
    ref: "timeline.T1",
    time_label: "21:15",
    precision: "exact",
    sort_key: "21:15",
    start_minutes: 1275,
    end_minutes: null,
    description: "Witness heard glass shatter",
    source_ref: "note.N1",
    attribution: "Det. M. Alvarez",
    context_id: "CTX1",
    is_unresolved_window: false,
  });

  const pendingProg = computeInvestigationProgression(ws);
  assert.equal(pendingProg.stages[3].status, "attention");
  assert.equal(pendingProg.stages[3].attentionBadge, "1 to verify");
  assert.ok(pendingProg.recommendedActions.some((a) => a.id === "verify-key-facts"));

  ws.confirmed_context[0].verification_status = "investigator_reviewed";
  const verifiedProg = computeInvestigationProgression(ws);
  assert.equal(verifiedProg.stages[3].status, "complete");
  assert.equal(verifiedProg.stages[3].attentionBadge, undefined);
});
