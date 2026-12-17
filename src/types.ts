export type WorkspaceTab =
  | "overview"
  | "plates"
  | "spatial"
  | "chronology"
  | "consistency"
  | "dossier";

export type WorkspaceActionCue =
  | "upload-photo"
  | "run-sam3"
  | "draw-region"
  | "new-plane"
  | "new-note"
  | "run-analysis"
  | "generate-dossier"
  | null;

export interface CaseListItem {
  case_id: string;
  title: string;
  subtitle: string;
  case_type: string;
  status: string;
  investigator: string;
  location: string;
  created_at: string;
  updated_at: string;
  photo_count: number;
  detection_count: number;
  unreviewed_detection_count: number;
  evidence_count: number;
  plane_count: number;
  confirmed_calibration_count: number;
  confirmed_position_count: number;
  measurement_count: number;
  note_count: number;
  pending_extraction_count: number;
  unverified_context_count?: number;
  confirmed_context_count: number;
  timeline_count: number;
  analysis_count: number;
  analysis_is_current: boolean;
  report_count: number;
  open_question_count: number;
  is_demo_case: boolean;
}

export interface FixtureSummary {
  fixture_id: string;
  case_id: string;
  title: string;
  case_type: string;
  imported: boolean;
}

export interface PhotoDTO {
  photo_id: string;
  ref: string;
  room: string;
  standpoint: string;
  original_filename: string;
  width: number;
  height: number;
  canonical_width: number;
  canonical_height: number;
  exif_orientation: number;
  sha256: string;
  integrity_ok: boolean;
  ingested_by: string;
  ingested_at: string;
  image_url: string;
  annotated_confirmed_url: string;
  annotated_all_url: string;
}

export interface DetectionDTO {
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
  reviewed_by: string | null;
  reviewed_at: string | null;
}

export interface EvidenceDTO {
  ref: string;
  label: string;
  description: string;
  creation_source: "promoted_detection" | "manual";
  source_det_ref: string | null;
  photo_refs: string[];
  created_by: string;
  created_at: string;
  updated_at: string;
  crop_url: string | null;
}

export interface NoteRevisionDTO {
  revision: number;
  text: string;
  sha256: string;
  edited_by: string;
  edited_at: string;
}

export interface NoteDTO {
  ref: string;
  revision: number;
  note_type: "observation" | "witness_statement" | "scene_log" | "general";
  author: string;
  text: string;
  created_at: string;
  updated_at: string;
  revisions: NoteRevisionDTO[];
}

export interface ExtractionCandidateDTO {
  candidate_id: string;
  note_ref: string;
  note_revision: number;
  category: string;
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

export interface CaseEntityDTO {
  entity_id: string;
  canonical_name: string;
  aliases: string[];
  role: string;
  attributes: string[];
  source_ref: string;
  source_excerpt: string;
  created_at: string;
}

export interface ExtractionCoverageDTO {
  expected_temporal_count: number;
  covered_temporal_count: number;
  missing_temporal_mentions: string[];
  expected_section_count: number;
  covered_section_count: number;
  uncovered_sections: string[];
  recovery_attempted: boolean;
  recovery_added_count: number;
  duplicates_removed: number;
  ungrounded_flagged: number;
  is_complete: boolean;
  notes: string[];
}

export interface ConfirmedContextDTO {
  context_id: string;
  category: string;
  content: string;
  source_ref: string;
  source_excerpt: string;
  attribution: string;
  temporal_expression: string | null;
  status: "active" | "withdrawn" | "stale";
  created_by: string;
  created_at: string;
  verification_status?: "auto_extracted" | "investigator_reviewed" | "corroborated";
  source_kind?: string;
  section_heading?: string | null;
  temporal_precision?: "exact" | "approximate" | "interval" | "relative" | "unknown";
  is_timeline_event?: boolean;
  event_time_role?: "occurrence" | "interview" | "documentation" | "reference_to_earlier_event" | null;
  needs_review?: boolean;
  review_flag_reason?: string | null;
}

export interface TimelineEventDTO {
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
  event_time_role?: "occurrence" | "interview" | "documentation" | "reference_to_earlier_event" | null;
  verification_status?: "auto_extracted" | "investigator_reviewed" | "corroborated";
}

export interface AutoSpatialMetadataDTO {
  plane_id: string;
  photo_id: string;
  confidence_level: "metric_calibrated" | "auto_perspective_verified" | "auto_approximate_unscaled";
  horizon_v: number;
  floor_coverage_ratio: number;
  surface_source: "sam3_surfaces" | "edge_chromatic_fallback";
  observed_floor_polygon_plane: Array<[number, number]>;
  architectural_features: Array<{
    feature_id: string;
    label: string;
    role: "furniture" | "opening" | "rug";
    plane_polygon: Array<[number, number]>;
    center_xy: [number, number];
  }>;
  warnings: string[];
  limitations: string[];
  generated_at: string;
}

export interface AgentToolTraceDTO {
  tool: string;
  args: Record<string, unknown>;
  summary: string;
}

export interface AgentMessageDTO {
  message_id: string;
  case_id: string;
  role: "user" | "assistant";
  content: string;
  cited_refs: string[];
  tool_traces: AgentToolTraceDTO[];
  model: string | null;
  created_at: string;
}

export interface TierAFlagDTO {
  flag_id: string;
  rule: string;
  severity: "high" | "medium" | "low";
  title: string;
  summary: string;
  evidence_refs: string[];
  clarification_required: string;
}

export interface AdvisoryFindingDTO {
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

export interface OpenQuestionDTO {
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

export interface PlaneEntryDTO {
  plane: {
    plane_id: string;
    case_id: string;
    name: string;
    surface_type: string;
    room: string | null;
    description: string | null;
    current_revision_id: string;
  };
  revisions: Array<{
    plane_revision_id: string;
    plane_id: string;
    revision_number: number;
    status: "draft" | "confirmed";
    calibration_state: "metric_calibrated" | "rectified_unscaled";
    width_m: number | null;
    length_m: number | null;
    aspect_ratio: number | null;
    unit: string;
  }>;
}

export interface CalibrationEntryDTO {
  calibration: {
    calibration_id: string;
    case_id: string;
    photo_id: string;
    plane_id: string;
    current_revision_id: string;
  };
  revisions: Array<{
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
      diagnostics: Record<string, unknown>;
      asset_id: string | null;
      asset_url: string | null;
      draft_rectified_url: string;
      created_by: string;
      created_at: string;
    };
    status: { is_current: boolean };
    control_points: Array<{ image_u: number; image_v: number; plane_x: number; plane_y: number; label: string }>;
    checkpoints: Array<{ image_u: number; image_v: number; plane_x: number; plane_y: number; label: string; residual_error: number }>;
  }>;
}

export interface PositionEntryDTO {
  position: {
    position_id: string;
    case_id: string;
    evidence_id: string;
    photo_id: string;
    current_revision_id: string;
  };
  revisions: Array<{
    revision: {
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
      geometry_type?: "point" | "line" | "polygon" | "footprint";
      plane_geometry?: Array<[number, number]>;
      placement_status?: "mapped" | "off_plane" | "outside_floor_region";
      limitation_note?: string | null;
    };
    status: { is_current: boolean };
  }>;
}

export interface MeasurementEntryDTO {
  measurement: {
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
    uncertainty: {
      nominal_distance_m: number;
      mean_m: number | null;
      std_m: number | null;
      lower_p2_5: number | null;
      upper_p97_5: number | null;
      n_samples: number;
      valid_samples: number;
      rejected_samples: number;
      reliability_state: string;
      correlated_shared_calibration: boolean;
      dimensions_assumed_exact: boolean;
      limitations: string[];
    } | null;
    created_by: string;
    created_at: string;
  };
  status: { is_current: boolean };
}

export interface ReportRevisionDTO {
  report_revision_id: string;
  report_id: string;
  revision_number: number;
  source_fingerprint_sha256: string;
  is_current_state: boolean;
  page_count: number;
  pdf_size_bytes: number;
  pdf_sha256: string;
  created_by: string;
  created_at: string;
  preview_url: string;
  download_url: string;
}

export interface ReportEntryDTO {
  case_id: string;
  report_id: string;
  title: string;
  current_revision_id: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  revisions: ReportRevisionDTO[];
}

export interface TierBDiagnosticsDTO {
  model: string;
  completed_categories: Array<"spatial_inconsistency" | "timeline_contradiction" | "contextual_contradiction">;
  ineligible_categories: Array<{ category: string; reason: string }>;
  failed_categories: Array<{ category: string; error: string }>;
  rejected_by_validator: number;
}

export interface Sam3RunSummaryDTO {
  backend: string;
  endpoint_host: string;
  vocabulary_version: string;
  prompts_sent: number;
  raw_count: number;
  retained_count: number;
  suppressed_count: number;
  batch_count: number;
  latency_ms: number;
}

export interface MultiphotoSummaryDTO {
  case_id: string;
  plane_id: string;
  calibrated_photos: string[];
  evidence_observations: Record<
    string,
    Array<{
      position_revision_id: string;
      position_id: string;
      evidence_id: string;
      photo_id: string;
      plane_id: string;
      calibration_revision_id: string;
      plane_x: number;
      plane_y: number;
      unit: string;
      positioning_method: string;
      confirmation_status: string;
      off_plane_flag: boolean;
    }>
  >;
  export_resolutions: Record<
    string,
    { status: string; selected_position_revision_id: string | null }
  >;
}

export interface CaseWorkspacePayload {
  case: {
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
    source_fingerprint_sha256: string;
  };
  integrations?: {
    llm_configured?: boolean;
    configured_providers?: string[];
    groq_configured: boolean;
    groq_model: string;
    roboflow_configured: boolean;
  };
  photos: PhotoDTO[];
  detections: DetectionDTO[];
  evidence: EvidenceDTO[];
  notes: NoteDTO[];
  entities?: CaseEntityDTO[];
  extraction_candidates: ExtractionCandidateDTO[];
  confirmed_context: ConfirmedContextDTO[];
  extraction_coverage?: Record<string, ExtractionCoverageDTO>;
  timeline: TimelineEventDTO[];
  overlapping_timeline_pairs: Array<[string, string]>;
  auto_spatial_metadata?: Record<string, AutoSpatialMetadataDTO>;
  agent_messages?: AgentMessageDTO[];
  analysis: {
    latest: {
      analysis_id: string;
      created_at: string;
      created_by: string;
      source_fingerprint_sha256: string;
      is_current_state: boolean;
      tier_a_flags: TierAFlagDTO[];
      advisory_findings: AdvisoryFindingDTO[];
      tier_b_mode: string;
      tier_b_diagnostics?: TierBDiagnosticsDTO;
    } | null;
    history_count: number;
    groq_configured: boolean;
    groq_model?: string;
  };
  open_questions: OpenQuestionDTO[];
  planes: PlaneEntryDTO[];
  calibrations: CalibrationEntryDTO[];
  positions: PositionEntryDTO[];
  measurements: MeasurementEntryDTO[];
  export_selections: Record<string, { evidence_id: string; position_revision_id: string; selected_by: string; selected_at: string }>;
  reports: ReportEntryDTO[];
  audit_events: Array<{
    event_id: string;
    entity_type: string;
    entity_ref: string;
    action: string;
    actor: string;
    details: Record<string, unknown>;
    created_at: string;
  }>;
  integrity: {
    ok: boolean;
    case_id: string;
    storage_engine: string;
    migrations_applied: number;
    live_source_fingerprint_sha256: string;
    photos_checked: number;
    spatial_assets_checked: number;
    reports_checked: number;
    managed_assets_checked: number;
    issues: Array<{ asset_key: string; category: string; issue: string }>;
  };
}

export interface ResolvedRefDTO {
  kind: string;
  ref: string;
  title: string;
  authority: string;
  tab: WorkspaceTab;
  summary: string;
  image_url?: string;
  fields: Record<string, string>;
}
