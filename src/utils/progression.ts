/**
 * Pure Investigation Readiness & Contextual Progression Engine.
 * Inspects live case records without side effects to surface where an investigation
 * stands, what prerequisites are missing, and 1–3 context-aware next steps while
 * preserving full non-linear investigator freedom.
 */

import type {
  CaseListItem,
  CaseWorkspacePayload,
  WorkspaceActionCue,
  WorkspaceTab,
} from "../types.ts";

export type StageStatus = "not_started" | "in_progress" | "attention" | "complete";

export interface InvestigationStage {
  id: "photography" | "evidence" | "spatial" | "chronology" | "consistency" | "dossier";
  index: string;
  label: string;
  tab: WorkspaceTab;
  status: StageStatus;
  summary: string;
  attentionBadge?: string;
  prerequisiteHint?: string;
}

export interface RecommendedAction {
  id: string;
  priority: "primary" | "secondary";
  stageLabel: string;
  title: string;
  rationale: string;
  ctaLabel: string;
  tab: WorkspaceTab;
  actionCue: WorkspaceActionCue;
}

export interface InvestigationProgression {
  stages: InvestigationStage[];
  completedCount: number;
  totalStages: number;
  headline: string;
  subline: string;
  recommendedActions: RecommendedAction[];
  isBrandNewCase: boolean;
  semanticGateReadiness: {
    spatial: { ready: boolean; detail: string };
    timeline: { ready: boolean; detail: string };
    contextual: { ready: boolean; detail: string };
  };
}

export interface HubCaseProgressSummary {
  stageLabel: string;
  nextStepHint: string;
  completedStages: number;
  totalStages: number;
  hasPendingReview: boolean;
}

export function computeInvestigationProgression(
  ws: CaseWorkspacePayload
): InvestigationProgression {
  const photoCount = ws.photos.length;
  const detCount = ws.detections.length;
  const unreviewedDets = ws.detections.filter((d) => d.disposition === "unreviewed").length;
  const confirmedDets = ws.detections.filter((d) => d.disposition === "confirmed").length;
  const unpromotedConfirmedDets = ws.detections.filter(
    (d) => d.disposition === "confirmed" && !d.evidence_ref
  ).length;
  const evidenceCount = ws.evidence.length;

  const planeCount = ws.planes.length;
  const draftCalCount = ws.calibrations.filter((c) =>
    c.revisions.some((r) => r.status.is_current && r.revision.confirmation_status === "draft")
  ).length;
  const confirmedCalCount = ws.calibrations.filter((c) =>
    c.revisions.some((r) => r.status.is_current && r.revision.confirmation_status === "confirmed")
  ).length;
  const confirmedOnPlanePositions = ws.positions.filter((p) =>
    p.revisions.some(
      (r) =>
        r.status.is_current &&
        r.revision.confirmation_status === "confirmed" &&
        !r.revision.off_plane_flag
    )
  ).length;
  const measurementCount = ws.measurements.filter((m) => m.status.is_current).length;

  const noteCount = ws.notes.length;
  const pendingCandidates = ws.extraction_candidates.filter((c) => c.status === "pending").length;
  const activeContextCount = ws.confirmed_context.filter((c) => c.status === "active").length;
  const timelineCount = ws.timeline.length;

  const latestAnalysis = ws.analysis.latest;
  const analysisCurrent = Boolean(latestAnalysis?.is_current_state);
  const pendingAdvisory =
    latestAnalysis?.advisory_findings.filter((f) => f.review_status === "pending").length ?? 0;

  const reportRevisions = ws.reports.flatMap((r) => r.revisions);
  const currentDossier = reportRevisions.some((r) => r.is_current_state);

  // Stage 1: Scene Photography
  const photoStage: InvestigationStage = {
    id: "photography",
    index: "01",
    label: "Scene Plates",
    tab: "plates",
    status: photoCount > 0 ? "complete" : "not_started",
    summary:
      photoCount === 0
        ? "No photographs ingested"
        : `${photoCount} unmodified plate${photoCount === 1 ? "" : "s"} verified`,
  };

  // Stage 2: Visual Detection & Confirmed Evidence
  let evidenceStatus: StageStatus = "not_started";
  let evidenceSummary = "No exhibits logged";
  let evidenceAttention: string | undefined;
  if (unreviewedDets > 0) {
    evidenceStatus = "attention";
    evidenceSummary = `${evidenceCount} confirmed · ${unreviewedDets} unreviewed`;
    evidenceAttention = `${unreviewedDets} to review`;
  } else if (unpromotedConfirmedDets > 0) {
    evidenceStatus = "in_progress";
    evidenceSummary = `${unpromotedConfirmedDets} confirmed detection${unpromotedConfirmedDets === 1 ? "" : "s"} ready to promote`;
  } else if (evidenceCount > 0) {
    evidenceStatus = "complete";
    evidenceSummary = `${evidenceCount} confirmed exhibit${evidenceCount === 1 ? "" : "s"}`;
  } else if (detCount > 0) {
    evidenceStatus = "in_progress";
    evidenceSummary = `${detCount} detection${detCount === 1 ? "" : "s"} reviewed · 0 exhibits`;
  }
  const evidenceStage: InvestigationStage = {
    id: "evidence",
    index: "02",
    label: "Evidence Catalog",
    tab: "plates",
    status: evidenceStatus,
    summary: evidenceSummary,
    attentionBadge: evidenceAttention,
    prerequisiteHint:
      photoCount === 0
        ? "Upload a scene photo for visual detection, or log manual physical exhibits directly."
        : undefined,
  };

  // Stage 3: Spatial Reconstruction
  let spatialStatus: StageStatus = "not_started";
  let spatialSummary = "No reference plane";
  let spatialAttention: string | undefined;
  if (confirmedOnPlanePositions >= 2 && measurementCount > 0) {
    spatialStatus = "complete";
    spatialSummary = `${confirmedOnPlanePositions} mapped · ${measurementCount} distance${measurementCount === 1 ? "" : "s"}`;
  } else if (confirmedOnPlanePositions > 0) {
    spatialStatus = "in_progress";
    spatialSummary = `${confirmedOnPlanePositions} exhibit${confirmedOnPlanePositions === 1 ? "" : "s"} projected`;
  } else if (confirmedCalCount > 0) {
    spatialStatus = "in_progress";
    spatialSummary = `${confirmedCalCount} calibrated plane${confirmedCalCount === 1 ? "" : "s"} · awaiting exhibits`;
  } else if (draftCalCount > 0) {
    spatialStatus = "attention";
    spatialSummary = "Draft homography awaiting confirmation";
    spatialAttention = "Draft";
  } else if (planeCount > 0) {
    spatialStatus = "in_progress";
    spatialSummary = `${planeCount} plane${planeCount === 1 ? "" : "s"} defined · uncalibrated`;
  }
  const spatialStage: InvestigationStage = {
    id: "spatial",
    index: "03",
    label: "Spatial Map",
    tab: "spatial",
    status: spatialStatus,
    summary: spatialSummary,
    attentionBadge: spatialAttention,
    prerequisiteHint:
      photoCount === 0
        ? "Requires at least one scene photograph before defining a floorplan."
        : undefined,
  };

  // Stage 4: Field Notes, Context Review & Chronology
  let chronoStatus: StageStatus = "not_started";
  let chronoSummary = "No field notes yet";
  let chronoAttention: string | undefined;
  if (pendingCandidates > 0) {
    chronoStatus = "attention";
    chronoSummary = `${noteCount} note${noteCount === 1 ? "" : "s"} · ${pendingCandidates} pending review`;
    chronoAttention = `${pendingCandidates} pending`;
  } else if (timelineCount > 0) {
    chronoStatus = "complete";
    chronoSummary = `${noteCount} note${noteCount === 1 ? "" : "s"} · ${timelineCount} timeline event${timelineCount === 1 ? "" : "s"}`;
  } else if (activeContextCount > 0 || noteCount > 0) {
    chronoStatus = "in_progress";
    chronoSummary =
      activeContextCount > 0
        ? `${activeContextCount} confirmed fact${activeContextCount === 1 ? "" : "s"} · no dated events`
        : `${noteCount} note${noteCount === 1 ? "" : "s"} · awaiting extraction`;
  }
  const chronoStage: InvestigationStage = {
    id: "chronology",
    index: "04",
    label: "Notes & Timeline",
    tab: "chronology",
    status: chronoStatus,
    summary: chronoSummary,
    attentionBadge: chronoAttention,
  };

  // Stage 5: Case-Aware Investigative Assistant
  const agentMsgCount = ws.agent_messages?.length ?? 0;
  let analysisStatus: StageStatus = "not_started";
  let analysisSummary = "Ready on demand";
  let analysisAttention: string | undefined;
  if (latestAnalysis && !analysisCurrent) {
    analysisStatus = "attention";
    analysisSummary = "Records changed since last check";
    analysisAttention = "Stale";
  } else if (agentMsgCount > 0) {
    analysisStatus = "complete";
    const turns = Math.ceil(agentMsgCount / 2);
    analysisSummary = `${turns} inquiry exchange${turns === 1 ? "" : "s"} logged`;
  } else if (latestAnalysis) {
    analysisStatus = "complete";
    analysisSummary = `Current · ${latestAnalysis.tier_a_flags.length} check(s)`;
  }
  const analysisStage: InvestigationStage = {
    id: "consistency",
    index: "05",
    label: "Assistant",
    tab: "consistency",
    status: analysisStatus,
    summary: analysisSummary,
    attentionBadge: analysisAttention,
  };

  // Stage 6: Dossier Publication
  let dossierStatus: StageStatus = "not_started";
  let dossierSummary = "No revision published";
  let dossierAttention: string | undefined;
  if (reportRevisions.length > 0) {
    if (currentDossier) {
      dossierStatus = "complete";
      dossierSummary = `${reportRevisions.length} rev · matches current state`;
    } else {
      dossierStatus = "attention";
      dossierSummary = `${reportRevisions.length} historical rev · case updated`;
      dossierAttention = "Outdated";
    }
  }
  const dossierStage: InvestigationStage = {
    id: "dossier",
    index: "06",
    label: "Dossier PDF",
    tab: "dossier",
    status: dossierStatus,
    summary: dossierSummary,
    attentionBadge: dossierAttention,
  };

  const stages: InvestigationStage[] = [
    photoStage,
    evidenceStage,
    spatialStage,
    chronoStage,
    analysisStage,
    dossierStage,
  ];
  const completedCount = stages.filter((s) => s.status === "complete").length;
  const isBrandNewCase =
    photoCount === 0 && evidenceCount === 0 && noteCount === 0 && planeCount === 0;

  // Build prioritized contextual next steps (1–3 crisp actions, never overwhelming)
  const actions: RecommendedAction[] = [];

  if (photoCount === 0) {
    actions.push({
      id: "ingest-first-photo",
      priority: "primary",
      stageLabel: "01 · Scene Documentation",
      title: "Ingest your first scene photograph",
      rationale:
        "Unmodified PNG or JPEG plates are SHA-256 checksummed on ingest and unlock visual detection, exhibit crops, and planar floorplan mapping.",
      ctaLabel: "Upload Scene Photograph",
      tab: "plates",
      actionCue: "upload-photo",
    });
  }

  if (noteCount === 0) {
    actions.push({
      id: "log-first-note",
      priority: photoCount === 0 ? "secondary" : "primary",
      stageLabel: "04 · Field Documentation",
      title: "Record initial field observations or witness statements",
      rationale:
        "Versioned notes capture what happened at the scene and feed grounded context extraction and deterministic timeline reconstruction.",
      ctaLabel: "Write Field Note",
      tab: "chronology",
      actionCue: "new-note",
    });
  }

  if (photoCount > 0 && detCount === 0 && evidenceCount === 0) {
    actions.push({
      id: "detect-or-mark",
      priority: "primary",
      stageLabel: "02 · Visual Intelligence",
      title: "Identify items of interest on your scene photograph",
      rationale:
        "Run Roboflow SAM 3 concept segmentation to stage candidates automatically, or draw a visual region directly on the plate.",
      ctaLabel: "Run SAM 3 or Mark Region",
      tab: "plates",
      actionCue: "run-sam3",
    });
  }

  if (unreviewedDets > 0) {
    actions.push({
      id: "review-detections",
      priority: "primary",
      stageLabel: "02 · Human Review Required",
      title: `Review ${unreviewedDets} unreviewed visual detection${unreviewedDets === 1 ? "" : "s"}`,
      rationale:
        "Machine detections stay quarantined outside evidence records and dossiers until you explicitly confirm or dismiss them with a rationale.",
      ctaLabel: "Review Candidates",
      tab: "plates",
      actionCue: null,
    });
  } else if (unpromotedConfirmedDets > 0) {
    actions.push({
      id: "promote-confirmed",
      priority: "primary",
      stageLabel: "02 · Evidence Catalog",
      title: `Promote ${unpromotedConfirmedDets} confirmed detection${unpromotedConfirmedDets === 1 ? "" : "s"} to official exhibits`,
      rationale:
        "Promoting confirmed detections creates numbered evidence records (evidence.E1…) with exhibit crops ready for spatial placement.",
      ctaLabel: "Promote to Evidence",
      tab: "plates",
      actionCue: null,
    });
  }

  if (noteCount > 0 && pendingCandidates > 0) {
    actions.push({
      id: "review-extractions",
      priority: "primary",
      stageLabel: "04 · Context Authority Firewall",
      title: `Review ${pendingCandidates} pending extracted claim${pendingCandidates === 1 ? "" : "s"}`,
      rationale:
        "Accept, correct, or reject extracted note statements so verified facts flow into confirmed context and the deterministic timeline.",
      ctaLabel: "Review Extraction Queue",
      tab: "chronology",
      actionCue: null,
    });
  } else if (noteCount > 0 && activeContextCount === 0 && ws.extraction_candidates.length === 0) {
    actions.push({
      id: "extract-note-context",
      priority: "primary",
      stageLabel: "04 · Chronology & Context",
      title: "Extract structured context, people, and timeline from your notes",
      rationale:
        "One-click holistic extraction automatically populates involved individuals, case context, and a unified chronological timeline while preserving verbatim provenance.",
      ctaLabel: "Open Notes & Extract",
      tab: "chronology",
      actionCue: null,
    });
  }

  if (photoCount > 0 && planeCount === 0) {
    actions.push({
      id: "define-plane",
      priority: evidenceCount > 0 ? "primary" : "secondary",
      stageLabel: "03 · Spatial Reconstruction",
      title: "Generate an automatic 2D floorplan from your scene photograph",
      rationale:
        "Automatically detects the floor surface and projects confirmed floor-resting exhibits onto a clean 2D map, with optional metric scale.",
      ctaLabel: "Generate 2D Map",
      tab: "spatial",
      actionCue: null,
    });
  } else if (planeCount > 0 && confirmedCalCount === 0) {
    actions.push({
      id: "calibrate-plane",
      priority: "primary",
      stageLabel: "03 · Spatial Calibration",
      title:
        draftCalCount > 0
          ? "Confirm your draft planar calibration"
          : "Generate or calibrate a 2D floorplan on your scene photograph",
      rationale:
        draftCalCount > 0
          ? "Confirming archives an immutable orthorectified surface and unlocks evidence projection."
          : "Use one-click automatic floorplan generation or fine-tune reference corners manually.",
      ctaLabel: "Open Spatial Map",
      tab: "spatial",
      actionCue: null,
    });
  } else if (confirmedCalCount > 0 && evidenceCount > 0 && confirmedOnPlanePositions < Math.min(2, evidenceCount)) {
    actions.push({
      id: "place-exhibits",
      priority: "primary",
      stageLabel: "03 · Spatial Placement",
      title: "Project confirmed exhibits onto the 2D floorplan",
      rationale:
        "Re-run automatic 2D mapping or place floor-resting exhibits manually to complete the room layout.",
      ctaLabel: "Open Spatial Map",
      tab: "spatial",
      actionCue: null,
    });
  } else if (confirmedOnPlanePositions >= 2 && measurementCount === 0) {
    actions.push({
      id: "measure-distance",
      priority: "secondary",
      stageLabel: "03 · Spatial Metrology",
      title: "Optionally add known room dimensions for metric measurements",
      rationale:
        "Supply a known room width and length to unlock calibrated pairwise distances with 95% confidence bounds.",
      ctaLabel: "Open Spatial Map",
      tab: "spatial",
      actionCue: null,
    });
  }

  const hasAnalyticalMaterial =
    evidenceCount > 0 || noteCount > 0 || timelineCount > 0 || confirmedOnPlanePositions > 0;
  if (hasAnalyticalMaterial && agentMsgCount === 0) {
    actions.push({
      id: "consult-assistant",
      priority: actions.length === 0 ? "primary" : "secondary",
      stageLabel: "05 · Investigative Assistant",
      title: "Query the case-aware investigative assistant",
      rationale:
        "Ask targeted questions about involved individuals, witness accounts, timeline reliability, or physical evidence grounded in live records.",
      ctaLabel: "Open Assistant",
      tab: "consistency",
      actionCue: null,
    });
  }

  if (
    (evidenceCount > 0 || noteCount > 0 || photoCount > 0) &&
    (!currentDossier || reportRevisions.length === 0)
  ) {
    actions.push({
      id: "publish-dossier",
      priority: actions.length === 0 ? "primary" : "secondary",
      stageLabel: "06 · Dossier Publication",
      title:
        reportRevisions.length === 0
          ? "Generate your first immutable PDF investigation dossier"
          : "Publish an updated dossier revision for current records",
      rationale:
        "Produces a read-only, SHA-256 archived PDF dossier over confirmed records while honestly noting any sections still incomplete.",
      ctaLabel: "Open Dossier Studio",
      tab: "dossier",
      actionCue: "generate-dossier",
    });
  }

  // Keep top 3 actions so the investigator is never overwhelmed
  const recommendedActions = actions.slice(0, 3);

  // Contextual headline
  let headline = "Investigation in progress";
  let subline = `${completedCount} of ${stages.length} core documentation milestones populated. Work in any order—unfinished sections remain clearly marked.`;
  if (isBrandNewCase) {
    headline = "New case file opened — begin documenting the scene";
    subline =
      "Start by uploading unmodified scene photographs or recording initial field observations. Every step remains editable and non-linear.";
  } else if (completedCount === stages.length) {
    headline = "All core investigation modules populated and current";
    subline =
      "You can add new photographs, revise field notes, repeat analytical checks, or publish additional dossier revisions at any time.";
  } else if (recommendedActions[0]) {
    headline = recommendedActions[0].title;
    subline = recommendedActions[0].rationale;
  }

  // Semantic Gate readiness preview (mirrors src/backend/groq.ts rules)
  const spatialReady = photoCount >= 1 && (evidenceCount >= 1 || confirmedOnPlanePositions >= 1 || noteCount >= 1);
  const timelineReady = timelineCount >= 2 || noteCount >= 2;
  const contextualReady = noteCount >= 2 || (noteCount >= 1 && evidenceCount >= 1);

  return {
    stages,
    completedCount,
    totalStages: stages.length,
    headline,
    subline,
    recommendedActions,
    isBrandNewCase,
    semanticGateReadiness: {
      spatial: {
        ready: spatialReady,
        detail: spatialReady
          ? `${photoCount} plate(s), ${evidenceCount} exhibit(s), ${confirmedOnPlanePositions} mapped`
          : "Needs at least 1 scene photograph plus 1 exhibit, note, or mapped coordinate",
      },
      timeline: {
        ready: timelineReady,
        detail: timelineReady
          ? `${timelineCount} timeline event(s), ${noteCount} note(s)`
          : "Needs at least 2 timeline events or 2 field notes to compare sequence",
      },
      contextual: {
        ready: contextualReady,
        detail: contextualReady
          ? `${noteCount} note(s), ${evidenceCount} exhibit(s)`
          : "Needs at least 2 field notes, or 1 note paired with confirmed evidence",
      },
    },
  };
}

export function summarizeHubCaseProgress(item: CaseListItem): HubCaseProgressSummary {
  let completedStages = 0;
  if (item.photo_count > 0) completedStages += 1;
  if (item.evidence_count > 0 && item.unreviewed_detection_count === 0) completedStages += 1;
  if (item.confirmed_position_count >= 2 && item.measurement_count > 0) completedStages += 1;
  if (item.timeline_count > 0 && item.pending_extraction_count === 0) completedStages += 1;
  if (item.analysis_count > 0 && item.analysis_is_current) completedStages += 1;
  if (item.report_count > 0) completedStages += 1;

  const hasPendingReview =
    item.unreviewed_detection_count > 0 || item.pending_extraction_count > 0;

  let stageLabel = "Intake Opened";
  let nextStepHint = "Upload scene photographs or record initial notes";

  if (item.photo_count === 0 && item.note_count === 0 && item.evidence_count === 0) {
    stageLabel = "Intake Opened";
    nextStepHint = "Upload scene photographs or log initial field notes";
  } else if (item.unreviewed_detection_count > 0) {
    stageLabel = "Evidence Review";
    nextStepHint = `${item.unreviewed_detection_count} unreviewed detection(s) awaiting disposition`;
  } else if (item.pending_extraction_count > 0) {
    stageLabel = "Context Review";
    nextStepHint = `${item.pending_extraction_count} extracted note claim(s) awaiting review`;
  } else if (item.report_count > 0 && item.analysis_is_current) {
    stageLabel = "Dossier Published";
    nextStepHint = `${item.report_count} archived PDF revision(s) · ready for updates`;
  } else if (item.analysis_count > 0) {
    stageLabel = item.analysis_is_current ? "Analysis Complete" : "Analysis Stale";
    nextStepHint = item.analysis_is_current
      ? "Ready to publish or update PDF dossier"
      : "Re-run consistency audit after recent edits";
  } else if (item.confirmed_calibration_count > 0 || item.timeline_count > 0) {
    stageLabel = "Reconstruction Active";
    nextStepHint =
      item.timeline_count === 0
        ? "Extract field notes to build chronology"
        : "Run Tier A & Tier B consistency audit";
  } else if (item.photo_count > 0 || item.note_count > 0) {
    stageLabel = "Scene Documentation";
    nextStepHint =
      item.photo_count === 0
        ? "Upload scene photographs or extract written notes"
        : item.evidence_count === 0
          ? "Detect or mark evidence on ingested photographs"
          : "Calibrate floorplan or extract notes into chronology";
  }

  return {
    stageLabel,
    nextStepHint,
    completedStages,
    totalStages: 6,
    hasPendingReview,
  };
}
