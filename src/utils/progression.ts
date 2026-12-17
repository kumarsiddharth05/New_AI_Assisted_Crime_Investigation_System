/**
 * Pure Investigation Readiness & Contextual Progression Engine.
 * Inspects live case records without side effects to surface where an investigation
 * stands and suggest 1–3 helpful next steps while preserving full non-linear freedom.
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
  const activeContext = ws.confirmed_context.filter((c) => c.status === "active");
  const activeContextCount = activeContext.length;
  const unverifiedContextCount = activeContext.filter(
    (c) =>
      c.verification_status !== "investigator_reviewed" &&
      c.verification_status !== "corroborated"
  ).length;
  const timelineCount = ws.timeline.length;

  const latestAnalysis = ws.analysis.latest;
  const analysisCurrent = Boolean(latestAnalysis?.is_current_state);

  const reportRevisions = ws.reports.flatMap((r) => r.revisions);
  const currentDossier = reportRevisions.some((r) => r.is_current_state);

  // Stage 1: Scene Photos
  const photoStage: InvestigationStage = {
    id: "photography",
    index: "01",
    label: "Scene Photos",
    tab: "plates",
    status: photoCount > 0 ? "complete" : "not_started",
    summary:
      photoCount === 0
        ? "No photos added"
        : `${photoCount} photo${photoCount === 1 ? "" : "s"}`,
  };

  // Stage 2: Evidence
  let evidenceStatus: StageStatus = "not_started";
  let evidenceSummary = "No exhibits logged";
  let evidenceAttention: string | undefined;
  if (unreviewedDets > 0) {
    evidenceStatus = "attention";
    evidenceSummary = `${evidenceCount} exhibit${evidenceCount === 1 ? "" : "s"} · ${unreviewedDets} to review`;
    evidenceAttention = `${unreviewedDets} to review`;
  } else if (unpromotedConfirmedDets > 0) {
    evidenceStatus = "in_progress";
    evidenceSummary = `${unpromotedConfirmedDets} item${unpromotedConfirmedDets === 1 ? "" : "s"} ready to add`;
  } else if (evidenceCount > 0) {
    evidenceStatus = "complete";
    evidenceSummary = `${evidenceCount} confirmed exhibit${evidenceCount === 1 ? "" : "s"}`;
  } else if (detCount > 0) {
    evidenceStatus = "in_progress";
    evidenceSummary = `${detCount} reviewed · 0 exhibits`;
  }
  const evidenceStage: InvestigationStage = {
    id: "evidence",
    index: "02",
    label: "Evidence",
    tab: "plates",
    status: evidenceStatus,
    summary: evidenceSummary,
    attentionBadge: evidenceAttention,
    prerequisiteHint:
      photoCount === 0
        ? "Add a scene photo to detect items, or log physical exhibits directly."
        : undefined,
  };

  // Stage 3: Floor Plan
  let spatialStatus: StageStatus = "not_started";
  let spatialSummary = "Not created";
  let spatialAttention: string | undefined;
  if (confirmedOnPlanePositions >= 2 && measurementCount > 0) {
    spatialStatus = "complete";
    spatialSummary = `${confirmedOnPlanePositions} mapped · ${measurementCount} distance${measurementCount === 1 ? "" : "s"}`;
  } else if (confirmedOnPlanePositions > 0) {
    spatialStatus = "in_progress";
    spatialSummary = `${confirmedOnPlanePositions} exhibit${confirmedOnPlanePositions === 1 ? "" : "s"} mapped`;
  } else if (confirmedCalCount > 0) {
    spatialStatus = "in_progress";
    spatialSummary = "Floor plan created · no exhibits mapped";
  } else if (draftCalCount > 0) {
    spatialStatus = "attention";
    spatialSummary = "Draft floor plan awaiting confirmation";
    spatialAttention = "Draft";
  } else if (planeCount > 0) {
    spatialStatus = "in_progress";
    spatialSummary = "Floor plan started";
  }
  const spatialStage: InvestigationStage = {
    id: "spatial",
    index: "03",
    label: "Floor Plan",
    tab: "spatial",
    status: spatialStatus,
    summary: spatialSummary,
    attentionBadge: spatialAttention,
    prerequisiteHint:
      photoCount === 0 ? "Add at least one scene photo first." : undefined,
  };

  // Stage 4: Notes & Timeline (pending until flagged items AND all extracted key facts are verified)
  let chronoStatus: StageStatus = "not_started";
  let chronoSummary = "No notes yet";
  let chronoAttention: string | undefined;
  if (pendingCandidates > 0 && unverifiedContextCount > 0) {
    const totalPending = pendingCandidates + unverifiedContextCount;
    chronoStatus = "attention";
    chronoSummary = `${noteCount} note${noteCount === 1 ? "" : "s"} · ${totalPending} to verify`;
    chronoAttention = `${totalPending} to verify`;
  } else if (pendingCandidates > 0) {
    chronoStatus = "attention";
    chronoSummary = `${noteCount} note${noteCount === 1 ? "" : "s"} · ${pendingCandidates} flagged`;
    chronoAttention = `${pendingCandidates} flagged`;
  } else if (unverifiedContextCount > 0) {
    chronoStatus = "attention";
    chronoSummary = `${activeContextCount} fact${activeContextCount === 1 ? "" : "s"} · ${unverifiedContextCount} to verify`;
    chronoAttention = `${unverifiedContextCount} to verify`;
  } else if (timelineCount > 0) {
    chronoStatus = "complete";
    chronoSummary = `${noteCount} note${noteCount === 1 ? "" : "s"} · ${timelineCount} event${timelineCount === 1 ? "" : "s"}`;
  } else if (activeContextCount > 0 || noteCount > 0) {
    chronoStatus = "in_progress";
    chronoSummary =
      activeContextCount > 0
        ? `${activeContextCount} fact${activeContextCount === 1 ? "" : "s"} · no dated events`
        : `${noteCount} note${noteCount === 1 ? "" : "s"}`;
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

  // Stage 5: Assistant
  const agentMsgCount = ws.agent_messages?.length ?? 0;
  let analysisStatus: StageStatus = "not_started";
  let analysisSummary = "Ready";
  let analysisAttention: string | undefined;
  if (latestAnalysis && !analysisCurrent) {
    analysisStatus = "attention";
    analysisSummary = "Case updated since last review";
    analysisAttention = "Stale";
  } else if (agentMsgCount > 0) {
    analysisStatus = "complete";
    const turns = Math.ceil(agentMsgCount / 2);
    analysisSummary = `${turns} question${turns === 1 ? "" : "s"} answered`;
  } else if (latestAnalysis) {
    analysisStatus = "complete";
    analysisSummary = "Reviewed";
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

  // Stage 6: Report
  let dossierStatus: StageStatus = "not_started";
  let dossierSummary = "No report generated";
  let dossierAttention: string | undefined;
  if (reportRevisions.length > 0) {
    if (currentDossier) {
      dossierStatus = "complete";
      dossierSummary = `Version ${reportRevisions.length} · up to date`;
    } else {
      dossierStatus = "attention";
      dossierSummary = `Version ${reportRevisions.length} · case updated`;
      dossierAttention = "Outdated";
    }
  }
  const dossierStage: InvestigationStage = {
    id: "dossier",
    index: "06",
    label: "Report",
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

  // Build prioritized contextual next steps (keep clean & concise)
  const actions: RecommendedAction[] = [];

  if (photoCount === 0) {
    actions.push({
      id: "ingest-first-photo",
      priority: "primary",
      stageLabel: "Photos & Evidence",
      title: "Add your first scene photograph",
      rationale:
        "Upload a scene photo to identify items of interest and generate a 2D floor plan.",
      ctaLabel: "Upload Photo",
      tab: "plates",
      actionCue: "upload-photo",
    });
  }

  if (noteCount === 0) {
    actions.push({
      id: "log-first-note",
      priority: photoCount === 0 ? "secondary" : "primary",
      stageLabel: "Notes & Timeline",
      title: "Add field notes or witness statements",
      rationale:
        "Saving a note automatically extracts involved people, key facts, and a chronological timeline.",
      ctaLabel: "Write Note",
      tab: "chronology",
      actionCue: "new-note",
    });
  }

  if (photoCount > 0 && detCount === 0 && evidenceCount === 0) {
    actions.push({
      id: "detect-or-mark",
      priority: "primary",
      stageLabel: "Photos & Evidence",
      title: "Identify items on your scene photo",
      rationale:
        "Run automatic object detection or draw boxes directly on the photo to catalog evidence.",
      ctaLabel: "Detect Objects",
      tab: "plates",
      actionCue: "run-sam3",
    });
  }

  if (unreviewedDets > 0) {
    actions.push({
      id: "review-detections",
      priority: "primary",
      stageLabel: "Photos & Evidence",
      title: `Review ${unreviewedDets} detected item${unreviewedDets === 1 ? "" : "s"}`,
      rationale:
        "Add relevant detections to the evidence list or dismiss items that are not relevant.",
      ctaLabel: "Review Items",
      tab: "plates",
      actionCue: null,
    });
  } else if (unpromotedConfirmedDets > 0) {
    actions.push({
      id: "promote-confirmed",
      priority: "primary",
      stageLabel: "Photos & Evidence",
      title: `Add ${unpromotedConfirmedDets} confirmed item${unpromotedConfirmedDets === 1 ? "" : "s"} to evidence`,
      rationale:
        "Catalog confirmed detections as numbered exhibits so they can be mapped on the floor plan.",
      ctaLabel: "Add to Evidence",
      tab: "plates",
      actionCue: null,
    });
  }

  if (noteCount > 0 && pendingCandidates > 0) {
    actions.push({
      id: "review-extractions",
      priority: "primary",
      stageLabel: "Notes & Timeline",
      title: `Review ${pendingCandidates} flagged note item${pendingCandidates === 1 ? "" : "s"}`,
      rationale:
        "A few extracted items need a quick confirmation before joining the timeline.",
      ctaLabel: "Review Flagged Items",
      tab: "chronology",
      actionCue: null,
    });
  } else if (unverifiedContextCount > 0) {
    actions.push({
      id: "verify-key-facts",
      priority: "primary",
      stageLabel: "Notes & Timeline",
      title: `Verify ${unverifiedContextCount} extracted key fact${unverifiedContextCount === 1 ? "" : "s"}`,
      rationale:
        "Confirm extracted key facts and witness statements to finalize Notes & Timeline.",
      ctaLabel: "Verify Key Facts",
      tab: "chronology",
      actionCue: null,
    });
  } else if (noteCount > 0 && activeContextCount === 0 && ws.extraction_candidates.length === 0) {
    actions.push({
      id: "extract-note-context",
      priority: "primary",
      stageLabel: "Notes & Timeline",
      title: "Extract people and timeline from your notes",
      rationale:
        "Pull involved individuals, witness accounts, and timed events from your saved field notes.",
      ctaLabel: "Open Notes & Timeline",
      tab: "chronology",
      actionCue: null,
    });
  }

  if (photoCount > 0 && planeCount === 0) {
    actions.push({
      id: "define-plane",
      priority: evidenceCount > 0 ? "primary" : "secondary",
      stageLabel: "Floor Plan",
      title: "Generate a 2D floor plan from your photo",
      rationale:
        "Maps floor-level exhibits onto a top-down layout, with optional room dimensions for distances.",
      ctaLabel: "Generate Floor Plan",
      tab: "spatial",
      actionCue: null,
    });
  } else if (planeCount > 0 && confirmedCalCount === 0) {
    actions.push({
      id: "calibrate-plane",
      priority: "primary",
      stageLabel: "Floor Plan",
      title: "Finish setting up your 2D floor plan",
      rationale:
        "Generate or confirm the floor surface so exhibits can be positioned on the layout.",
      ctaLabel: "Open Floor Plan",
      tab: "spatial",
      actionCue: null,
    });
  } else if (
    confirmedCalCount > 0 &&
    evidenceCount > 0 &&
    confirmedOnPlanePositions < Math.min(2, evidenceCount)
  ) {
    actions.push({
      id: "place-exhibits",
      priority: "primary",
      stageLabel: "Floor Plan",
      title: "Update floor plan with your confirmed exhibits",
      rationale:
        "Regenerate the floor plan or adjust exhibit placements to reflect newly added evidence.",
      ctaLabel: "Open Floor Plan",
      tab: "spatial",
      actionCue: null,
    });
  } else if (confirmedOnPlanePositions >= 2 && measurementCount === 0) {
    actions.push({
      id: "measure-distance",
      priority: "secondary",
      stageLabel: "Floor Plan",
      title: "Add room dimensions to estimate distances",
      rationale:
        "Enter the room's width and length to calculate estimated distances between exhibits.",
      ctaLabel: "Open Floor Plan",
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
      stageLabel: "Assistant",
      title: "Ask the Assistant about this case",
      rationale:
        "Compare witness accounts, check timeline gaps, or review evidence across your case records.",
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
      stageLabel: "Report",
      title:
        reportRevisions.length === 0
          ? "Generate your investigation report (PDF)"
          : "Generate an updated PDF report",
      rationale:
        "Compiles your confirmed photos, exhibits, floor plan, and timeline into a clean PDF report.",
      ctaLabel: "Open Report",
      tab: "dossier",
      actionCue: "generate-dossier",
    });
  }

  const recommendedActions = actions.slice(0, 3);

  let headline = "Investigation in progress";
  let subline = "Work in any order — all changes save automatically.";
  if (isBrandNewCase) {
    headline = "Case file ready";
    subline =
      "Start by uploading a scene photo or adding field notes. You can work in any order.";
  } else if (completedCount === stages.length) {
    headline = "Case documentation up to date";
    subline =
      "Add new photos or notes anytime, ask the Assistant questions, or generate a new PDF report.";
  } else if (recommendedActions[0]) {
    headline = recommendedActions[0].title;
    subline = recommendedActions[0].rationale;
  }

  const spatialReady =
    photoCount >= 1 && (evidenceCount >= 1 || confirmedOnPlanePositions >= 1 || noteCount >= 1);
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
          ? `${photoCount} photo(s), ${evidenceCount} exhibit(s)`
          : "Add at least 1 photo and 1 exhibit or note",
      },
      timeline: {
        ready: timelineReady,
        detail: timelineReady
          ? `${timelineCount} event(s), ${noteCount} note(s)`
          : "Add at least 2 events or notes",
      },
      contextual: {
        ready: contextualReady,
        detail: contextualReady
          ? `${noteCount} note(s), ${evidenceCount} exhibit(s)`
          : "Add notes or evidence",
      },
    },
  };
}

export function summarizeHubCaseProgress(item: CaseListItem): HubCaseProgressSummary {
  const unverifiedContext = item.unverified_context_count ?? 0;
  let completedStages = 0;
  if (item.photo_count > 0) completedStages += 1;
  if (item.evidence_count > 0 && item.unreviewed_detection_count === 0) completedStages += 1;
  if (item.confirmed_position_count >= 2 && item.measurement_count > 0) completedStages += 1;
  if (
    item.timeline_count > 0 &&
    item.pending_extraction_count === 0 &&
    unverifiedContext === 0
  ) {
    completedStages += 1;
  }
  if (item.analysis_count > 0 && item.analysis_is_current) completedStages += 1;
  if (item.report_count > 0) completedStages += 1;

  const hasPendingReview =
    item.unreviewed_detection_count > 0 ||
    item.pending_extraction_count > 0 ||
    unverifiedContext > 0;

  let stageLabel = "Intake Opened";
  let nextStepHint = "Add scene photos or field notes";

  if (item.photo_count === 0 && item.note_count === 0 && item.evidence_count === 0) {
    stageLabel = "Intake Opened";
    nextStepHint = "Add scene photos or field notes";
  } else if (item.unreviewed_detection_count > 0) {
    stageLabel = "Evidence Review";
    nextStepHint = `${item.unreviewed_detection_count} detected item${item.unreviewed_detection_count === 1 ? "" : "s"} to review`;
  } else if (item.pending_extraction_count > 0) {
    stageLabel = "Notes Review";
    nextStepHint = `${item.pending_extraction_count} flagged note item${item.pending_extraction_count === 1 ? "" : "s"} to review`;
  } else if (unverifiedContext > 0) {
    stageLabel = "Key Facts Verification";
    nextStepHint = `${unverifiedContext} key fact${unverifiedContext === 1 ? "" : "s"} to verify`;
  } else if (item.report_count > 0 && item.analysis_is_current) {
    stageLabel = "Dossier Published";
    nextStepHint = `${item.report_count} PDF report${item.report_count === 1 ? "" : "s"} generated`;
  } else if (item.report_count > 0) {
    stageLabel = "Report Generated";
    nextStepHint = `${item.report_count} PDF report${item.report_count === 1 ? "" : "s"} saved`;
  } else if (item.confirmed_calibration_count > 0 || item.timeline_count > 0) {
    stageLabel = "In Progress";
    nextStepHint =
      item.timeline_count === 0
        ? "Add field notes to build the timeline"
        : "Ask the Assistant or generate a PDF report";
  } else if (item.photo_count > 0 || item.note_count > 0) {
    stageLabel = "Documenting Scene";
    nextStepHint =
      item.photo_count === 0
        ? "Add scene photos or review notes"
        : item.evidence_count === 0
          ? "Detect or mark evidence on photos"
          : "Generate floor plan or add notes";
  }

  return {
    stageLabel,
    nextStepHint,
    completedStages,
    totalStages: 6,
    hasPendingReview,
  };
}
