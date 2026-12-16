import type {
  AgentMessageDTO,
  CaseEntityDTO,
  CaseListItem,
  CaseWorkspacePayload,
  ConfirmedContextDTO,
  ExtractionCoverageDTO,
  FixtureSummary,
  MultiphotoSummaryDTO,
  ResolvedRefDTO,
  Sam3RunSummaryDTO,
  TimelineEventDTO,
} from "./types.ts";

export async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  listCases: () => apiRequest<{ cases: CaseListItem[] }>("/api/cases"),
  listFixtures: () => apiRequest<{ fixtures: FixtureSummary[] }>("/api/fixtures"),
  loadDemoSamples: () =>
    apiRequest<{ loaded_case_ids: string[]; cases: CaseListItem[] }>("/api/demo/load-samples", {
      method: "POST",
    }),
  importFixture: (fixtureId: string) =>
    apiRequest<{ case_id: string; workspace: CaseWorkspacePayload }>(
      `/api/fixtures/${encodeURIComponent(fixtureId)}/import`,
      { method: "POST" }
    ),
  createCase: (body: {
    title: string;
    subtitle?: string;
    case_type?: string;
    location?: string;
    description?: string;
    investigator?: string;
    incident_window_start?: string | null;
    incident_window_end?: string | null;
  }) =>
    apiRequest<{ case_id: string; workspace: CaseWorkspacePayload }>("/api/cases", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateCase: (
    caseId: string,
    body: {
      title?: string;
      subtitle?: string;
      location?: string;
      description?: string;
      status?: string;
      investigator?: string;
      incident_window_start?: string | null;
      incident_window_end?: string | null;
    }
  ) =>
    apiRequest<{ workspace: CaseWorkspacePayload }>(`/api/cases/${encodeURIComponent(caseId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  getWorkspace: (caseId: string) =>
    apiRequest<CaseWorkspacePayload>(`/api/cases/${encodeURIComponent(caseId)}/workspace`),
  getExportCaseContextUrl: (caseId: string, download = true) =>
    `/api/cases/${encodeURIComponent(caseId)}/export/case-context.json${download ? "?download=1" : ""}`,
  resolveRef: (caseId: string, ref: string) =>
    apiRequest<ResolvedRefDTO>(
      `/api/cases/${encodeURIComponent(caseId)}/resolve-ref?ref=${encodeURIComponent(ref)}`
    ),
  uploadPhoto: (
    caseId: string,
    body: { filename: string; room: string; standpoint: string; data_base64: string }
  ) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/photos`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  runSam3Detection: (
    caseId: string,
    photoId: string,
    body: {
      include_contextual?: boolean;
      custom_prompts?: string[];
      confidence_threshold?: number;
    }
  ) =>
    apiRequest<{ detections: unknown[]; run_summary: Sam3RunSummaryDTO }>(
      `/api/cases/${encodeURIComponent(caseId)}/photos/${encodeURIComponent(photoId)}/detect-sam3`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  createManualDetection: (
    caseId: string,
    photoId: string,
    body: {
      label: string;
      bbox_xyxy: [number, number, number, number];
      auto_confirm?: boolean;
    }
  ) =>
    apiRequest(
      `/api/cases/${encodeURIComponent(caseId)}/photos/${encodeURIComponent(photoId)}/detections/manual`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  reviewDetection: (
    caseId: string,
    detRef: string,
    body: { disposition: "confirmed" | "dismissed"; reason?: string }
  ) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/detections/${encodeURIComponent(detRef)}/review`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  promoteDetection: (
    caseId: string,
    detRef: string,
    body: { label?: string; description?: string }
  ) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/detections/${encodeURIComponent(detRef)}/promote`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  createManualEvidence: (
    caseId: string,
    body: { label: string; description: string; photo_ref?: string | null }
  ) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/evidence`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateEvidence: (
    caseId: string,
    evRef: string,
    body: { label?: string; description?: string; photo_refs?: string[] }
  ) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/evidence/${encodeURIComponent(evRef)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  createNote: (caseId: string, body: { text: string; note_type: string; author?: string }) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/notes`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  editNote: (caseId: string, noteRef: string, body: { text: string; author?: string }) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/notes/${encodeURIComponent(noteRef)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  extractFromNote: (caseId: string, noteRef: string, opts?: { use_groq?: boolean }) =>
    apiRequest<{
      candidates: unknown[];
      confirmed_context?: ConfirmedContextDTO[];
      entities?: CaseEntityDTO[];
      timeline?: TimelineEventDTO[];
      coverage?: ExtractionCoverageDTO;
      auto_populated_count?: number;
      flagged_count?: number;
      engine: string;
      model?: string | null;
      rejected_ungrounded: number;
      fallback_reason?: string | null;
    }>(`/api/cases/${encodeURIComponent(caseId)}/notes/${encodeURIComponent(noteRef)}/extract`, {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),
  reviewCandidate: (
    caseId: string,
    candidateId: string,
    body: {
      decision: "accept" | "correct" | "reject";
      corrected_content?: string;
      corrected_category?: string;
      corrected_attribution?: string;
      rejection_reason?: string;
    }
  ) =>
    apiRequest(
      `/api/cases/${encodeURIComponent(caseId)}/extractions/${encodeURIComponent(candidateId)}/review`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  addManualContext: (
    caseId: string,
    body: { category: string; content: string; source_ref: string; attribution: string; temporal_expression?: string }
  ) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/context`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateContext: (
    caseId: string,
    contextId: string,
    body: {
      content?: string;
      category?: string;
      attribution?: string;
      temporal_expression?: string | null;
      verification_status?: "auto_extracted" | "investigator_reviewed" | "corroborated";
      is_timeline_event?: boolean;
    }
  ) =>
    apiRequest<{ context: ConfirmedContextDTO }>(
      `/api/cases/${encodeURIComponent(caseId)}/context/${encodeURIComponent(contextId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      }
    ),
  withdrawContext: (caseId: string, contextId: string, body?: { reason?: string }) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/context/${encodeURIComponent(contextId)}/withdraw`, {
      method: "PATCH",
      body: JSON.stringify(body ?? {}),
    }),
  regenerateTimeline: (caseId: string) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/timeline/regenerate`, { method: "POST" }),
  runAnalysis: (
    caseId: string,
    opts?: { run_tier_b?: boolean; categories?: string[] }
  ) =>
    apiRequest<{ snapshot: { analysis_id: string; tier_b_mode: string; tier_a_flags: unknown[]; advisory_findings: unknown[] } }>(
      `/api/cases/${encodeURIComponent(caseId)}/analysis/run`,
      { method: "POST", body: JSON.stringify(opts ?? {}) }
    ),
  reviewAdvisory: (
    caseId: string,
    suggestionId: string,
    body: { review_status: "pending" | "acknowledged" | "not_relevant" | "deferred"; comment?: string }
  ) =>
    apiRequest(
      `/api/cases/${encodeURIComponent(caseId)}/analysis/findings/${encodeURIComponent(suggestionId)}/review`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  addQuestion: (
    caseId: string,
    body: { title: string; current_gap: string; recommended_step: string; related_refs?: string[] }
  ) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/questions`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  toggleQuestion: (
    caseId: string,
    questionId: string,
    body: { resolved: boolean; initials?: string; date?: string }
  ) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/questions/${encodeURIComponent(questionId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  createPlane: (caseId: string, body: Record<string, unknown>) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/planes`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  generateAutoSpatialMap: (
    caseId: string,
    body: {
      photo_id: string;
      plane_name?: string;
      known_width_m?: number | null;
      known_length_m?: number | null;
      use_sam3_surfaces?: boolean;
    }
  ) =>
    apiRequest<{
      plane_id: string;
      calibration_revision_id: string;
      calibration_state: string;
      confidence_level: string;
      surface_source: string;
      mapped_exhibits: unknown[];
      architectural_features: unknown[];
      auto_measurements: unknown[];
      warnings: string[];
      limitations: string[];
    }>(`/api/cases/${encodeURIComponent(caseId)}/spatial/auto-map`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getAgentMessages: (caseId: string) =>
    apiRequest<{ messages: AgentMessageDTO[] }>(`/api/cases/${encodeURIComponent(caseId)}/agent/messages`),
  sendAgentMessage: (caseId: string, message: string, opts?: { use_llm?: boolean }) =>
    apiRequest<{
      user_message: AgentMessageDTO;
      assistant_message: AgentMessageDTO;
      used_fallback: boolean;
      fallback_reason: string | null;
    }>(`/api/cases/${encodeURIComponent(caseId)}/agent/messages`, {
      method: "POST",
      body: JSON.stringify({ message, use_llm: opts?.use_llm !== false }),
    }),
  clearAgentMessages: (caseId: string) =>
    apiRequest<{ ok: boolean }>(`/api/cases/${encodeURIComponent(caseId)}/agent/messages`, {
      method: "DELETE",
    }),
  getPlaneMultiphoto: (caseId: string, planeId: string) =>
    apiRequest<MultiphotoSummaryDTO>(
      `/api/cases/${encodeURIComponent(caseId)}/planes/${encodeURIComponent(planeId)}/multiphoto`
    ),
  createCalibrationDraft: (caseId: string, body: Record<string, unknown>) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/calibrations/draft`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  addCheckpoint: (caseId: string, calRevId: string, body: Record<string, unknown>) =>
    apiRequest(
      `/api/cases/${encodeURIComponent(caseId)}/calibrations/${encodeURIComponent(calRevId)}/checkpoints`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  confirmCalibration: (caseId: string, calRevId: string, body: Record<string, unknown>) =>
    apiRequest(
      `/api/cases/${encodeURIComponent(caseId)}/calibrations/${encodeURIComponent(calRevId)}/confirm`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  suggestPosition: (caseId: string, body: Record<string, unknown>) =>
    apiRequest<{
      suggestion: { u: number; v: number; plane_x: number; plane_y: number; method: string; det_ref: string | null };
    }>(`/api/cases/${encodeURIComponent(caseId)}/positions/suggest`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  createPositionDraft: (caseId: string, body: Record<string, unknown>) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/positions/draft`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  confirmPosition: (caseId: string, posRevId: string, planeMembershipConfirmed: boolean) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/positions/${encodeURIComponent(posRevId)}/confirm`, {
      method: "POST",
      body: JSON.stringify({ plane_membership_confirmed: planeMembershipConfirmed }),
    }),
  markOffPlane: (caseId: string, body: Record<string, unknown>) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/positions/off-plane`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  measurePositions: (caseId: string, body: Record<string, unknown>) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/measurements`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  selectExportPosition: (caseId: string, body: { evidence_id: string; position_revision_id: string }) =>
    apiRequest(`/api/cases/${encodeURIComponent(caseId)}/export-selections`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  generateReport: (caseId: string, body: Record<string, unknown>) =>
    apiRequest<{
      report: { report_id: string };
      revision: { report_revision_id: string; preview_url: string; download_url: string };
    }>(`/api/cases/${encodeURIComponent(caseId)}/reports/generate`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  verifyReportIntegrity: (caseId: string, revId: string) =>
    apiRequest<{ ok: boolean; report_revision_id: string; pdf_sha256: string }>(
      `/api/cases/${encodeURIComponent(caseId)}/reports/${encodeURIComponent(revId)}/integrity`
    ),
};
