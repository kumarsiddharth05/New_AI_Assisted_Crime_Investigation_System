/**
 * Case-Aware Investigative Partner Agent (Redesigned Conversational Intelligence).
 *
 * Designed as an intelligent, collaborative crime-scene colleague ("Dot for CSI"):
 *   - Grounded strictly in the active case's live SQLite records
 *   - Natural conversational prose that adapts structure to the investigator's intent
 *   - Autonomous multi-step deterministic tool orchestration (up to 6 rounds)
 *   - Safe response processing (no destructive table-stripping regex, hides internal
 *     tool/DB names, supports finish_reason === "length" deduplicated continuation)
 *   - Streaming SSE token & activity support + deterministic offline fallback
 */

import {
  callGroqChat,
  callGroqChatStream,
  getGroqModelName,
  isGroqConfigured,
  sanitizeGroqError,
  type GroqChatMessage,
  type GroqToolDefinition,
} from "./groq.ts";

// ---------------------------------------------------------------------------
// Agent Data Structures
// ---------------------------------------------------------------------------

export interface AgentCaseEntity {
  entity_id: string;
  canonical_name: string;
  aliases: string[];
  role: string;
  attributes: string[];
  source_ref: string;
  source_excerpt: string;
}

export interface AgentCaseNote {
  note_id: string;
  ref: string;
  title: string;
  note_type: string;
  author: string;
  content: string;
  created_at: string;
}

export interface AgentCaseContextEntry {
  context_id: string;
  ref: string;
  category: string;
  content: string;
  source_ref: string;
  source_excerpt: string;
  attribution: string;
  status: string;
  verification_status?: string;
  temporal_expression?: string | null;
  temporal_precision?: string;
  event_time_role?: string | null;
}

export interface AgentCaseTimelineEvent {
  ref: string;
  time_label: string;
  precision: string;
  start_minutes: number | null;
  end_minutes: number | null;
  description: string;
  source_ref: string;
  attribution: string;
  event_time_role?: string | null;
  is_unresolved_window?: boolean;
}

export interface AgentCaseEvidenceItem {
  evidence_id: string;
  ref: string;
  label: string;
  category: string;
  disposition: string;
  photo_ref: string | null;
  notes: string;
}

export interface AgentCasePhoto {
  photo_id: string;
  ref: string;
  label: string;
  room?: string;
  standpoint?: string;
  width: number;
  height: number;
}

export interface AgentCaseDetectionSummary {
  ref: string;
  photo_ref: string;
  label: string;
  confidence: number;
  disposition: string;
  evidence_ref: string | null;
}

export interface AgentCaseOpenQuestion {
  question_id: string;
  question: string;
  resolved: boolean;
  resolution_note?: string | null;
}

export interface AgentCaseSpatialSummary {
  plane_id: string;
  plane_ref: string;
  name: string;
  calibration_state: string;
  unit: string;
  plane_width: number | null;
  plane_length: number | null;
  positions: Array<{
    position_id: string;
    evidence_ref: string;
    label: string;
    geometry_type?: string;
    plane_xy: [number, number] | null;
    unit: string;
    in_supported_region: boolean;
    placement_status?: string;
    limitation_note?: string | null;
  }>;
  measurements: Array<{
    measurement_id: string;
    ref: string;
    from_label: string;
    to_label: string;
    distance_m: number;
    direction_label: string;
    reliability_state: string | null;
    lower_p2_5: number | null;
    upper_p97_5: number | null;
  }>;
}

export interface AgentCaseSnapshot {
  case_id: string;
  title: string;
  lead_investigator: string;
  summary: string;
  notes: AgentCaseNote[];
  entities: AgentCaseEntity[];
  context_entries: AgentCaseContextEntry[];
  timeline_events: AgentCaseTimelineEvent[];
  overlapping_timeline_pairs: Array<[string, string]>;
  photos: AgentCasePhoto[];
  detections?: AgentCaseDetectionSummary[];
  evidence_items: AgentCaseEvidenceItem[];
  spatial_planes: AgentCaseSpatialSummary[];
  open_questions?: AgentCaseOpenQuestion[];
  valid_refs: Set<string>;
}

export interface AgentToolTrace {
  tool: string;
  args: Record<string, unknown>;
  summary: string;
}

export interface AgentMessageRecord {
  message_id: string;
  case_id: string;
  role: "user" | "assistant";
  content: string;
  cited_refs: string[];
  tool_traces: AgentToolTrace[];
  model: string | null;
  created_at: string;
}

export interface AgentTurnResult {
  reply: string;
  cited_refs: string[];
  tool_traces: AgentToolTrace[];
  model: string | null;
  used_fallback: boolean;
  fallback_reason: string | null;
}

export interface AgentStreamCallbacks {
  onStatus?: (stage: string, label: string) => void;
  onToken?: (delta: string) => void;
}

// ---------------------------------------------------------------------------
// Deterministic Case Tools (Rich, Unclipped Case Record Access)
// ---------------------------------------------------------------------------

const AGENT_TOOLS: GroqToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "get_full_case_records",
      description:
        "Retrieve complete verbatim field notes, active observations/claims, confirmed exhibits, scene photographs, unreviewed photo detections, spatial floorplans/distances, and open investigative questions. Use whenever you need a broad, deep, or comprehensive view of the investigation.",
      parameters: {
        type: "object",
        properties: {
          section: {
            type: "string",
            description:
              "Optional focus: 'all', 'notes', 'context', 'photos_and_detections', or 'open_questions'. Defaults to 'all'.",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_person_profile",
      description:
        "Retrieve everything documented in the case about a named person: entity profile, direct observations, injuries, witness statements by or about them, timeline events, and verbatim field-note passages.",
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Full name, surname, or alias of the individual.",
          },
        },
        required: ["name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "compare_accounts",
      description:
        "Compare statements and timeline claims attributed to witnesses or sources, surfacing agreements, contradictions, timing gaps, and corroborating objective records.",
      parameters: {
        type: "object",
        properties: {
          person_a: { type: "string", description: "First witness or person name." },
          person_b: { type: "string", description: "Second witness or person name (optional; omit to compare against all other witnesses)." },
        },
        required: ["person_a"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "query_timeline",
      description:
        "Inspect the unified chronological timeline in full, optionally filtering by keyword or event role (occurrence, interview, documentation, reference_to_earlier_event).",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Optional search term." },
          role: { type: "string", description: "Optional event_time_role filter." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "query_spatial_evidence",
      description:
        "Retrieve scene photographs, confirmed physical exhibits, unreviewed/dismissed photo detections, spatial floorplan calibration details, exhibit coordinates/geometries, off-plane items, and pairwise distances.",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Optional evidence label, photo, or room filter." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_field_notes",
      description:
        "Search the original verbatim investigator field notes for specific words, objects, rooms, times, injuries, or phrases.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Keyword or phrase to locate in raw field notes." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_internal_validations",
      description:
        "Inspect investigative gaps, recorded uncertainties, conflicting timeline claims, unverified facts, open follow-up questions, unreviewed photo detections, and spatial calibration limitations.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
];

export function formatToolStatusLabel(toolName: string, args: Record<string, unknown>): string {
  switch (toolName) {
    case "get_full_case_records":
      return "Reviewing full case records…";
    case "get_person_profile": {
      const who = String(args.name ?? "").trim();
      return who ? `Reviewing records on ${who}…` : "Checking person details…";
    }
    case "compare_accounts": {
      const a = String(args.person_a ?? "").trim();
      const b = String(args.person_b ?? "").trim();
      if (a && b) return `Comparing ${a} and ${b}…`;
      if (a) return `Cross-checking ${a}'s statements…`;
      return "Comparing witness accounts…";
    }
    case "query_timeline":
      return "Cross-referencing the timeline…";
    case "query_spatial_evidence":
      return "Checking photos, exhibits, and floor plans…";
    case "search_field_notes":
      return "Searching field notes…";
    case "check_internal_validations":
      return "Checking gaps, conflicts, and open leads…";
    default:
      return "Reviewing case records…";
  }
}

function nameMatches(text: string, query: string): boolean {
  const t = text.toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q) return false;
  if (t.includes(q)) return true;
  const parts = q.split(/\s+/).filter((p) => p.length >= 3);
  if (parts.length > 0 && parts.some((p) => t.includes(p))) return true;
  return false;
}

export function executeAgentTool(
  snapshot: AgentCaseSnapshot,
  toolName: string,
  args: Record<string, unknown>
): { data: Record<string, unknown>; summary: string } {
  const activeCtx = snapshot.context_entries.filter((c) => c.status === "active");
  const detections = snapshot.detections ?? [];
  const openQuestions = snapshot.open_questions ?? [];

  if (toolName === "get_full_case_records") {
    const section = String(args.section ?? "all").trim().toLowerCase();
    const out: Record<string, unknown> = {
      case_title: snapshot.title,
      case_summary: snapshot.summary,
      lead_investigator: snapshot.lead_investigator,
    };
    if (section === "all" || section === "notes") {
      const noteBudget = section === "notes" ? 9_000 : 3_200;
      const perNoteLimit = Math.max(800, Math.floor(noteBudget / Math.max(1, snapshot.notes.length)));
      out.field_notes = snapshot.notes.map((n) => ({
        ref: n.ref,
        note_type: n.note_type,
        author: n.author,
        created_at: n.created_at,
        full_text:
          n.content.length > perNoteLimit
            ? `${n.content.slice(0, perNoteLimit)}… [truncated; use search_field_notes for later passages]`
            : n.content,
      }));
    }
    if (section === "all" || section === "context") {
      out.context_entries = activeCtx.slice(0, section === "context" ? 80 : 35).map((c) => ({
        ref: c.ref,
        category: c.category,
        attribution: c.attribution,
        temporal_expression: c.temporal_expression ?? null,
        temporal_precision: c.temporal_precision ?? null,
        verification_status: c.verification_status ?? "auto_extracted",
        source_ref: c.source_ref,
        content: c.content,
      }));
    }
    if (section === "all" || section === "photos_and_detections") {
      out.photos = snapshot.photos;
      out.confirmed_evidence = snapshot.evidence_items;
      out.unreviewed_photo_detections = detections
        .filter((d) => d.disposition === "unreviewed")
        .map((d) => ({
          ref: d.ref,
          photo_ref: d.photo_ref,
          label: d.label,
          confidence: d.confidence,
          status: "unconfirmed_detection_requires_human_review",
        }));
      out.spatial_planes = snapshot.spatial_planes;
    }
    if (section === "all" || section === "open_questions") {
      out.open_questions = openQuestions;
    }
    if (section === "all") {
      out.entities = snapshot.entities;
      out.timeline_events = snapshot.timeline_events.slice(0, 35);
    }
    return {
      data: out,
      summary: `Reviewed ${snapshot.notes.length} note(s), ${activeCtx.length} context entry(s), ${snapshot.timeline_events.length} timeline event(s), and ${snapshot.evidence_items.length} exhibit(s).`,
    };
  }

  if (toolName === "get_person_profile") {
    const query = String(args.name ?? "").trim();
    const matchedEntities = snapshot.entities.filter(
      (e) =>
        nameMatches(e.canonical_name, query) ||
        e.aliases.some((a) => nameMatches(a, query))
    );
    const searchTerms = [
      query,
      ...matchedEntities.flatMap((e) => [e.canonical_name, ...e.aliases]),
    ].filter(Boolean);

    const matchesAny = (txt: string) => searchTerms.some((term) => nameMatches(txt, term));

    const relatedContext = activeCtx.filter(
      (c) => matchesAny(c.content) || matchesAny(c.attribution) || matchesAny(c.source_excerpt)
    );
    const relatedTimeline = snapshot.timeline_events.filter(
      (t) => matchesAny(t.description) || matchesAny(t.attribution)
    );

    const directObs = relatedContext.filter(
      (c) => c.category !== "witness_statement" && c.category !== "uncertainty"
    );
    const statementsByOrAbout = relatedContext.filter((c) => c.category === "witness_statement");
    const uncertainties = relatedContext.filter((c) => c.category === "uncertainty");

    const searchTokens = Array.from(
      new Set([
        query.toLowerCase(),
        ...query.toLowerCase().split(/\s+/).filter((t) => t.length >= 4),
        ...matchedEntities.flatMap((e) => [
          e.canonical_name.toLowerCase(),
          ...e.canonical_name.toLowerCase().split(/\s+/).filter((t) => t.length >= 4),
          ...e.aliases.map((a) => a.toLowerCase()).filter((a) => a.length >= 3),
        ]),
      ])
    );
    const notePassages: Array<{ note_ref: string; excerpt: string }> = [];
    for (const note of snapshot.notes) {
      const paragraphs = note.content.split(/\n+/).map((p) => p.trim()).filter(Boolean);
      for (const para of paragraphs) {
        if (/^#{1,6}\s/.test(para)) continue;
        const low = para.toLowerCase();
        if (
          searchTokens.some((tok) =>
            new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(low)
          )
        ) {
          notePassages.push({ note_ref: note.ref, excerpt: para });
        }
      }
    }

    return {
      data: {
        query,
        entities: matchedEntities,
        direct_observations_and_records: directObs.map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          category: c.category,
          attribution: c.attribution,
          content: c.content,
          verification_status: c.verification_status ?? "auto_extracted",
        })),
        witness_statements: statementsByOrAbout.map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          attribution: c.attribution,
          temporal_expression: c.temporal_expression ?? null,
          content: c.content,
        })),
        uncertainties: uncertainties.map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          content: c.content,
        })),
        timeline_events: relatedTimeline.map((t) => ({
          ref: t.ref,
          time_label: t.time_label,
          precision: t.precision,
          role: t.event_time_role,
          attribution: t.attribution,
          source_ref: t.source_ref,
          description: t.description,
        })),
        verbatim_field_note_passages: notePassages,
      },
      summary: `Found ${relatedContext.length} record(s), ${relatedTimeline.length} timeline entry(s), and ${notePassages.length} field-note passage(s) mentioning "${query}".`,
    };
  }

  if (toolName === "compare_accounts") {
    const personA = String(args.person_a ?? "").trim();
    const personB = String(args.person_b ?? "").trim();

    const witnessEntries = activeCtx.filter((c) => c.category === "witness_statement");
    const filterBySpeaker = (speaker: string) => {
      const byAttr = witnessEntries.filter((c) => nameMatches(c.attribution, speaker));
      if (byAttr.length > 0) return byAttr;
      return witnessEntries.filter((c) => nameMatches(c.content, speaker));
    };
    const statementsA = personA ? filterBySpeaker(personA) : witnessEntries;
    const statementsB = personB
      ? filterBySpeaker(personB).filter((c) => !statementsA.includes(c))
      : witnessEntries.filter((c) => !statementsA.includes(c));

    const corroboratingLogs = activeCtx.filter(
      (c) =>
        c.category !== "witness_statement" &&
        ((personA && nameMatches(c.content, personA)) ||
          (personB && nameMatches(c.content, personB)) ||
          /\b(log|keycard|cctv|camera|security|dispatch|call|door|alarm|receipt|medical|hospital)\b/i.test(
            c.content
          ))
    );

    return {
      data: {
        person_a: personA || "all_witnesses",
        statements_a: statementsA.map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          attribution: c.attribution,
          time: c.temporal_expression ?? null,
          precision: c.temporal_precision ?? "unknown",
          content: c.content,
        })),
        person_b: personB || "other_witnesses",
        statements_b: statementsB.map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          attribution: c.attribution,
          time: c.temporal_expression ?? null,
          precision: c.temporal_precision ?? "unknown",
          content: c.content,
        })),
        corroborating_records: corroboratingLogs.map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          category: c.category,
          attribution: c.attribution,
          time: c.temporal_expression ?? null,
          content: c.content,
        })),
        overlapping_conflicting_timeline_pairs: snapshot.overlapping_timeline_pairs,
      },
      summary: `Compared ${statementsA.length} statement(s) with ${statementsB.length} other account(s) and ${corroboratingLogs.length} corroborating record(s).`,
    };
  }

  if (toolName === "query_timeline") {
    const kw = String(args.keyword ?? "").trim().toLowerCase();
    const role = String(args.role ?? "").trim().toLowerCase();
    let events = snapshot.timeline_events;
    if (kw) {
      events = events.filter(
        (e) =>
          e.description.toLowerCase().includes(kw) ||
          e.time_label.toLowerCase().includes(kw) ||
          e.attribution.toLowerCase().includes(kw)
      );
    }
    if (role) {
      events = events.filter((e) => (e.event_time_role ?? "").toLowerCase() === role);
    }
    const approxCount = events.filter((e) => e.precision === "approximate").length;
    const exactCount = events.filter((e) => e.precision === "exact").length;
    const intervalCount = events.filter(
      (e) => e.precision === "interval" || e.is_unresolved_window
    ).length;
    return {
      data: {
        total_events: events.length,
        exact_count: exactCount,
        approximate_count: approxCount,
        interval_count: intervalCount,
        overlapping_conflicting_pairs: snapshot.overlapping_timeline_pairs,
        events: events.slice(0, 60).map((e) => ({
          ref: e.ref,
          time_label: e.time_label,
          precision: e.precision,
          role: e.event_time_role ?? "occurrence",
          attribution: e.attribution,
          source_ref: e.source_ref,
          description: e.description,
          is_unresolved_window: Boolean(e.is_unresolved_window),
        })),
      },
      summary: `Reviewed ${events.length} timeline entry(s) (${exactCount} exact, ${approxCount} approximate, ${intervalCount} window/unresolved).`,
    };
  }

  if (toolName === "query_spatial_evidence") {
    const kw = String(args.keyword ?? "").trim().toLowerCase();
    const evidence = kw
      ? snapshot.evidence_items.filter(
          (e) =>
            e.label.toLowerCase().includes(kw) ||
            e.ref.toLowerCase().includes(kw) ||
            e.category.toLowerCase().includes(kw) ||
            e.notes.toLowerCase().includes(kw)
        )
      : snapshot.evidence_items;

    const unreviewedDetections = detections.filter((d) => d.disposition === "unreviewed");
    return {
      data: {
        photos: snapshot.photos,
        evidence_items: evidence,
        unreviewed_detections_not_confirmed: unreviewedDetections.map((d) => ({
          ref: d.ref,
          photo_ref: d.photo_ref,
          label: d.label,
          confidence: d.confidence,
        })),
        spatial_planes: snapshot.spatial_planes,
      },
      summary: `Checked ${evidence.length} confirmed exhibit(s), ${snapshot.photos.length} photo(s), and ${snapshot.spatial_planes.length} floor plan(s).`,
    };
  }

  if (toolName === "search_field_notes") {
    const q = String(args.query ?? "").trim().toLowerCase();
    const terms = q.split(/\s+/).filter((t) => t.length >= 2);
    const hits: Array<{ note_ref: string; title: string; excerpt: string }> = [];
    for (const note of snapshot.notes) {
      const lines = note.content.split(/\n+/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        const low = line.toLowerCase();
        if (terms.length > 0 && terms.some((t) => low.includes(t))) {
          hits.push({ note_ref: note.ref, title: note.title, excerpt: line });
        }
      }
    }
    return {
      data: { query: q, hit_count: hits.length, excerpts: hits.slice(0, 30) },
      summary: `Found ${hits.length} matching passage(s) across ${snapshot.notes.length} field note(s).`,
    };
  }

  // check_internal_validations
  const uncertainties = activeCtx.filter((c) => c.category === "uncertainty");
  const unscaledPlanes = snapshot.spatial_planes.filter(
    (p) => p.calibration_state !== "metric_calibrated"
  );
  const offPlaneItems = snapshot.spatial_planes.flatMap((p) =>
    p.positions.filter((pos) => pos.placement_status === "off_plane" || !pos.in_supported_region)
  );
  const approxTimeline = snapshot.timeline_events.filter(
    (t) => t.precision === "approximate" || t.precision === "interval" || t.is_unresolved_window
  );
  const unreviewedDetectionsCount = detections.filter((d) => d.disposition === "unreviewed").length;
  return {
    data: {
      documented_uncertainties: uncertainties.map((u) => ({
        ref: u.ref,
        source_ref: u.source_ref,
        content: u.content,
      })),
      conflicting_timeline_pairs: snapshot.overlapping_timeline_pairs,
      approximate_or_interval_events: approxTimeline.map((e) => ({
        ref: e.ref,
        time_label: e.time_label,
        precision: e.precision,
        attribution: e.attribution,
        description: e.description,
      })),
      unscaled_spatial_planes: unscaledPlanes.map((p) => ({
        ref: p.plane_ref,
        name: p.name,
        calibration_state: p.calibration_state,
      })),
      off_plane_or_extrapolated_exhibits: offPlaneItems.map((pos) => ({
        evidence_ref: pos.evidence_ref,
        label: pos.label,
        status: pos.placement_status ?? "outside_supported_region",
        limitation: pos.limitation_note,
      })),
      unreviewed_context_count: activeCtx.filter((c) => c.verification_status === "auto_extracted")
        .length,
      unreviewed_photo_detections_count: unreviewedDetectionsCount,
      unresolved_open_questions: openQuestions.filter((q) => !q.resolved),
    },
    summary: `Reviewed ${uncertainties.length} documented uncertainty(s), ${approxTimeline.length} approximate/open-window event(s), and ${openQuestions.filter((q) => !q.resolved).length} open question(s).`,
  };
}

// ---------------------------------------------------------------------------
// Comprehensive Case Brief
// ---------------------------------------------------------------------------

export function buildAgentCaseBrief(snapshot: AgentCaseSnapshot): string {
  const activeCtx = snapshot.context_entries.filter((c) => c.status === "active");
  const detections = snapshot.detections ?? [];
  const unreviewedDets = detections.filter((d) => d.disposition === "unreviewed");
  const openQuestions = (snapshot.open_questions ?? []).filter((q) => !q.resolved);

  const lines: string[] = [
    `CASE: ${snapshot.title} (${snapshot.case_id})`,
    `LEAD INVESTIGATOR: ${snapshot.lead_investigator}`,
    snapshot.summary ? `SUMMARY: ${snapshot.summary}` : "",
    `RECORDS: ${snapshot.notes.length} field note(s), ${snapshot.entities.length} involved person(s), ${activeCtx.length} context item(s), ${snapshot.timeline_events.length} timeline event(s), ${snapshot.photos.length} scene photo(s), ${snapshot.evidence_items.length} confirmed exhibit(s), ${unreviewedDets.length} unreviewed photo detection(s), ${snapshot.spatial_planes.length} floor plan(s), ${openQuestions.length} open question(s).`,
  ].filter(Boolean);

  if (snapshot.entities.length > 0) {
    lines.push("", "INVOLVED PEOPLE:");
    for (const e of snapshot.entities) {
      const attrs = e.attributes.length > 0 ? ` — ${e.attributes.join("; ")}` : "";
      const aliases = e.aliases.length > 0 ? ` (aliases: ${e.aliases.join(", ")})` : "";
      lines.push(`- ${e.canonical_name}${aliases} [${e.role}]${attrs} (${e.source_ref})`);
    }
  }

  const keyFacts = activeCtx.filter((c) => c.category !== "uncertainty");
  if (keyFacts.length > 0) {
    lines.push("", "KEY FACTS & WITNESS ACCOUNTS:");
    for (const c of keyFacts.slice(0, 32)) {
      const timeTag = c.temporal_expression ? ` @ ${c.temporal_expression}` : "";
      const statusTag = c.verification_status === "auto_extracted" ? " [unverified]" : "";
      lines.push(
        `- [${c.ref}] (${c.category}${timeTag}${statusTag}, ${c.attribution || "unknown"}): ${c.content} (${c.source_ref})`
      );
    }
  }

  if (snapshot.timeline_events.length > 0) {
    lines.push("", "TIMELINE SUMMARY:");
    for (const t of snapshot.timeline_events.slice(0, 35)) {
      lines.push(
        `- [${t.ref}] ${t.time_label} (${t.precision}${t.is_unresolved_window ? ", unresolved window" : ""}) — ${t.description} [source: ${t.source_ref}, attribution: ${t.attribution}]`
      );
    }
  }

  if (snapshot.evidence_items.length > 0) {
    lines.push("", "CONFIRMED EXHIBITS:");
    for (const ev of snapshot.evidence_items) {
      lines.push(
        `- [${ev.ref}] ${ev.label} (${ev.category})${ev.photo_ref ? ` on ${ev.photo_ref}` : ""}${ev.notes ? ` — ${ev.notes}` : ""}`
      );
    }
  }

  if (snapshot.photos.length > 0) {
    lines.push("", "SCENE PHOTOGRAPHS:");
    for (const p of snapshot.photos) {
      lines.push(
        `- [${p.ref}] ${p.room ? `${p.room} — ` : ""}${p.label}${p.standpoint ? ` (${p.standpoint})` : ""}`
      );
    }
  }

  if (snapshot.spatial_planes.length > 0) {
    lines.push("", "FLOORPLANS, POSITIONS & DISTANCES:");
    for (const sp of snapshot.spatial_planes) {
      const scaleDesc =
        sp.calibration_state === "metric_calibrated" && sp.plane_width && sp.plane_length
          ? `${sp.plane_width}m x ${sp.plane_length}m`
          : `unscaled relative (${sp.calibration_state})`;
      lines.push(
        `- [${sp.plane_ref}] ${sp.name}: ${scaleDesc}, ${sp.positions.length} exhibit(s), ${sp.measurements.length} measured distance(s)`
      );
      for (const pos of sp.positions.slice(0, 16)) {
        const coords = pos.plane_xy
          ? `(${pos.plane_xy[0].toFixed(2)}, ${pos.plane_xy[1].toFixed(2)}) ${pos.unit}`
          : "off-plane";
        lines.push(`  • [${pos.evidence_ref}] ${pos.label}: ${coords}`);
      }
      for (const m of sp.measurements.slice(0, 12)) {
        lines.push(`  • [${m.ref}] ${m.from_label} ↔ ${m.to_label}: ${m.distance_m.toFixed(2)} m (${m.direction_label})`);
      }
    }
  }

  const uncertainties = activeCtx.filter((c) => c.category === "uncertainty");
  if (uncertainties.length > 0 || openQuestions.length > 0) {
    lines.push("", "RECORDED UNCERTAINTIES & OPEN QUESTIONS:");
    for (const u of uncertainties) {
      lines.push(`- [${u.ref}] ${u.content} (${u.source_ref})`);
    }
    for (const q of openQuestions) {
      lines.push(`- [Open question] ${q.question}`);
    }
  }

  if (snapshot.notes.length > 0) {
    const totalNoteChars = snapshot.notes.reduce((sum, n) => sum + n.content.length, 0);
    const noteBudget = 5_200;
    const allFit = totalNoteChars <= noteBudget;
    lines.push(
      "",
      allFit
        ? "FIELD NOTES (complete verbatim text):"
        : "FIELD NOTES (key passages included; use search_field_notes only if a specific missing phrase is needed):"
    );
    const perNoteLimit = Math.max(900, Math.floor(noteBudget / snapshot.notes.length));
    for (const n of snapshot.notes) {
      const normalized = n.content.replace(/\s+/g, " ").trim();
      const body =
        normalized.length <= perNoteLimit
          ? normalized
          : `${normalized.slice(0, perNoteLimit)}…`;
      lines.push(`- [${n.ref}] ${n.note_type.replace(/_/g, " ")} by ${n.author}: ${body}`);
    }
  }

  return lines.join("\n").slice(0, 14_000);
}

// ---------------------------------------------------------------------------
// Citation Extraction & Verification
// ---------------------------------------------------------------------------

const REF_PATTERN =
  /\b(?:(?:note|context|timeline|evidence|photo|plane|measurement|calibration|detection|det|entity)\.[A-Za-z0-9_-]+|CTX\d+|C\d+|E\d+|T\d+|N\d+|D\d+)\b/g;

export function extractValidCitedRefs(text: string, validRefs: Set<string>): string[] {
  const found = text.match(REF_PATTERN) ?? [];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const ref of found) {
    let matched: string | null = null;
    if (ref.includes(".")) {
      if (validRefs.has(ref)) matched = ref;
      else if (ref.startsWith("context.") && validRefs.has(ref.slice("context.".length))) matched = ref;
    } else {
      const candidatePrefixes = ref.startsWith("E")
        ? ["evidence"]
        : ref.startsWith("T")
          ? ["timeline"]
          : ref.startsWith("N")
            ? ["note"]
            : ref.startsWith("D")
              ? ["det", "detection"]
              : ["context"];
      for (const pfx of candidatePrefixes) {
        if (validRefs.has(`${pfx}.${ref}`)) {
          matched = `${pfx}.${ref}`;
          break;
        }
      }
      if (!matched && validRefs.has(ref)) matched = ref;
    }
    if (matched && !seen.has(matched)) {
      seen.add(matched);
      valid.push(matched);
    }
  }
  return valid;
}

// ---------------------------------------------------------------------------
// Safe Response Processing & Deduplicated Continuation Helpers
// ---------------------------------------------------------------------------

const INTERNAL_TOOL_NAMES = [
  "get_full_case_records",
  "get_person_profile",
  "compare_accounts",
  "query_timeline",
  "query_spatial_evidence",
  "search_field_notes",
  "check_internal_validations",
  "executeAgentTool",
  "context_entries",
  "valid_refs",
  "tool_traces",
  "AgentCaseSnapshot",
];

/**
 * Safely cleans assistant output WITHOUT destroying Markdown tables,
 * horizontal rules, lists, or formatting. Also scrubs accidental leaks of
 * internal tool/function names in parentheticals or backticks.
 */
export function cleanAssistantResponse(rawText: string): string {
  let out = rawText.replace(/\r\n/g, "\n").trim();
  if (!out) return "";

  // Remove empty parenthetical/bracketed references if a tool name was dropped inside
  for (const fnName of INTERNAL_TOOL_NAMES) {
    const parenRe = new RegExp(
      `\\s*\\([^)]*\\b${fnName}\\b[^)]*\\)`,
      "gi"
    );
    out = out.replace(parenRe, "");
    const tickRe = new RegExp(`\`${fnName}\``, "gi");
    out = out.replace(tickRe, "the case records");
    const bareRe = new RegExp(`\\b${fnName}\\b(?:\\s+output)?`, "gi");
    out = out.replace(bareRe, "the case records");
  }

  // Collapse excessive blank lines while preserving clean Markdown blocks
  out = out.replace(/\n{4,}/g, "\n\n\n");
  return out.trim();
}

/**
 * Merges a continuation chunk onto existing streamed/generated text while
 * preventing duplicated sentences, lines, or Markdown table headers.
 */
export function mergeContinuation(existing: string, continuation: string): string {
  const base = existing.replace(/\s+$/, "");
  let next = continuation.replace(/^\s+/, "");
  if (!next) return base;
  if (!base) return next;

  // Strip repeated leading Markdown table header if continuation restarted the table
  const baseLines = base.split("\n");
  const nextLines = next.split("\n");
  if (
    baseLines.some((l) => l.trim().startsWith("|")) &&
    nextLines.length >= 2 &&
    nextLines[0].trim().startsWith("|") &&
    /^\|?\s*:?-{1,}:?\s*\|/.test(nextLines[1].trim())
  ) {
    const headerSig = nextLines[0].trim().toLowerCase();
    if (baseLines.some((l) => l.trim().toLowerCase() === headerSig)) {
      next = nextLines.slice(2).join("\n").replace(/^\s+/, "");
      if (!next) return base;
    }
  }

  // Detect suffix-prefix overlap (up to 160 chars) so continuation joins cleanly
  const maxCheck = Math.min(160, base.length, next.length);
  for (let len = maxCheck; len >= 12; len--) {
    if (base.slice(-len) === next.slice(0, len)) {
      next = next.slice(len);
      break;
    }
  }

  if (!next) return base;
  // Preserve direct word/line continuation without awkward forced newlines mid-sentence
  const endsMidSentence = !/[.!?:;\n|]$/.test(base) && !next.startsWith("\n");
  const needsNewline = base.endsWith("|") || next.startsWith("|") || next.startsWith("#") || next.startsWith("- ");
  if (needsNewline) {
    return `${base}\n${next}`;
  }
  if (endsMidSentence && !/^[.,;:!?)\]]/.test(next)) {
    return `${base} ${next.replace(/^\s+/, "")}`;
  }
  return `${base}${base.endsWith("\n") || next.startsWith("\n") ? "" : " "}${next}`;
}

export function allocateOutputTokenBudget(question: string, historyLength: number): number {
  const q = question.toLowerCase();
  if (
    /\b(summar|everything|compare|table|timeline|full|complete|detail|analy|reconstruct|explain all|all evidence)\b/.test(
      q
    ) ||
    historyLength >= 4
  ) {
    return 5120;
  }
  return 4096;
}

// ---------------------------------------------------------------------------
// Grounded Deterministic Fallback (only when LLM API is unavailable or off)
// ---------------------------------------------------------------------------

function buildDeterministicAgentReply(
  question: string,
  snapshot: AgentCaseSnapshot
): { reply: string; toolTraces: AgentToolTrace[] } {
  const q = question.toLowerCase();
  const traces: AgentToolTrace[] = [];

  // 1. Physical evidence + floor plan positions + witness alignment
  if (
    /\b(floor\s*plan|floorplan|spatial|positions?|coordinat|distance|distances|line\s*up|physical\s+evidence|exhibits?|detections?)\b/.test(
      q
    )
  ) {
    const sp = executeAgentTool(snapshot, "query_spatial_evidence", {});
    traces.push({ tool: "query_spatial_evidence", args: {}, summary: sp.summary });

    const wantsAccounts = /\b(witness|account|accounts|claim|claims|statement|story|line\s*up|align)\b/.test(q);
    type CompareAccountsShape = {
      statements_a: Array<{ ref: string; attribution: string; content: string; time: string | null }>;
      corroborating_records: Array<{ ref: string; category: string; content: string }>;
    };
    let cmpData: CompareAccountsShape | null = null;
    if (wantsAccounts) {
      const cmp = executeAgentTool(snapshot, "compare_accounts", { person_a: "" });
      traces.push({ tool: "compare_accounts", args: { person_a: "" }, summary: cmp.summary });
      cmpData = cmp.data as CompareAccountsShape;
    }

    const spData = sp.data as {
      photos: AgentCasePhoto[];
      evidence_items: AgentCaseEvidenceItem[];
      unreviewed_detections_not_confirmed: Array<{ ref: string; photo_ref: string; label: string; confidence: number }>;
      spatial_planes: AgentCaseSpatialSummary[];
    };

    const parts: string[] = [];
    if (spData.evidence_items.length > 0) {
      parts.push(
        "Confirmed physical exhibits currently documented:\n" +
          spData.evidence_items
            .map(
              (e) =>
                `- ${e.label} (${e.ref}${e.photo_ref ? `, seen in ${e.photo_ref}` : ""})${e.notes ? ` — ${e.notes}` : ""}`
            )
            .join("\n")
      );
    } else {
      parts.push("No physical exhibits have been confirmed in the photo log yet.");
    }

    if (spData.spatial_planes.length > 0) {
      const planLines: string[] = [];
      for (const pl of spData.spatial_planes) {
        const dims =
          pl.plane_width && pl.plane_length ? `${pl.plane_width}m × ${pl.plane_length}m` : pl.calibration_state;
        planLines.push(`Floor Plan "${pl.name}" (${pl.plane_ref}, ${dims}):`);
        for (const pos of pl.positions) {
          const xy = pos.plane_xy
            ? `at (${pos.plane_xy[0].toFixed(2)}, ${pos.plane_xy[1].toFixed(2)}) ${pos.unit}`
            : "off the mapped floor region";
          planLines.push(`- ${pos.label} (${pos.evidence_ref}) ${xy}`);
        }
        if (pl.measurements.length > 0) {
          planLines.push("Estimated distances:");
          for (const m of pl.measurements.slice(0, 8)) {
            planLines.push(
              `- ${m.from_label} ↔ ${m.to_label}: ${m.distance_m.toFixed(2)} m (${m.direction_label}, ${m.ref})`
            );
          }
        }
      }
      parts.push(planLines.join("\n"));
    } else {
      parts.push("No 2D floor plan has been calibrated yet, so metric room distances cannot be checked against witness movements.");
    }

    if (spData.unreviewed_detections_not_confirmed.length > 0) {
      parts.push(
        `Unconfirmed detections still awaiting review: ` +
          spData.unreviewed_detections_not_confirmed
            .slice(0, 5)
            .map((d) => `${d.label} on ${d.photo_ref} (${d.ref})`)
            .join(", ") +
          "."
      );
    }

    if (cmpData && (cmpData.statements_a.length > 0 || cmpData.corroborating_records.length > 0)) {
      const stmtLines = cmpData.statements_a
        .slice(0, 5)
        .map((s) => `- ${s.attribution || "Witness"}: ${s.content} (${s.ref})`);
      if (stmtLines.length > 0) {
        parts.push(
          "Witness accounts to compare against those physical positions:\n" + stmtLines.join("\n")
        );
      }
    }

    return { reply: parts.join("\n\n"), toolTraces: traces };
  }

  // 2. Comparing accounts / contradictions / conflicting claims
  if (/\b(compare|contradict|contradicts|discrepanc|differ|conflict|conflicting|versus|vs\.?|accounts?|table)\b/.test(q)) {
    const matchedPeople = snapshot.entities.filter(
      (e) =>
        q.includes(e.canonical_name.toLowerCase()) ||
        e.canonical_name.toLowerCase().split(/\s+/).some((p) => p.length >= 4 && q.includes(p)) ||
        e.aliases.some((a) => q.includes(a.toLowerCase()))
    );
    const pA = matchedPeople[0]?.canonical_name ?? "";
    const pB = matchedPeople[1]?.canonical_name ?? "";
    const res = executeAgentTool(snapshot, "compare_accounts", {
      person_a: pA,
      person_b: pB,
    });
    traces.push({
      tool: "compare_accounts",
      args: { person_a: pA, person_b: pB },
      summary: res.summary,
    });

    const data = res.data as {
      statements_a: Array<{ ref: string; attribution: string; content: string; time: string | null }>;
      statements_b: Array<{ ref: string; attribution: string; content: string; time: string | null }>;
      corroborating_records: Array<{ ref: string; category: string; content: string }>;
    };

    const parts: string[] = [];
    const allStmts = [...data.statements_a, ...data.statements_b];
    if (/\btable\b/.test(q) && allStmts.length > 0) {
      parts.push("Here is how those accounts line up against the recorded timeline:");
      parts.push("");
      parts.push("| Source | Time Stated | Account |");
      parts.push("| --- | --- | --- |");
      for (const s of allStmts) {
        parts.push(
          `| ${s.attribution || "Witness"} | ${s.time ?? "Unspecified"} | ${s.content.replace(/\|/g, "/")} (${s.ref}) |`
        );
      }
      if (data.corroborating_records.length > 0) {
        for (const c of data.corroborating_records.slice(0, 4)) {
          parts.push(
            `| Objective / Case Record | — | ${c.content.replace(/\|/g, "/")} (${c.ref}) |`
          );
        }
      }
      return { reply: parts.join("\n"), toolTraces: traces };
    }

    if (allStmts.length === 0) {
      const val = executeAgentTool(snapshot, "check_internal_validations", {});
      traces.push({ tool: "check_internal_validations", args: {}, summary: val.summary });
      const valData = val.data as {
        documented_uncertainties: Array<{ ref: string; content: string }>;
        unreviewed_context_count: number;
      };
      const fallbackParts = ["There aren't any separate attributed witness statements recorded in this case yet."];
      if (valData.documented_uncertainties.length > 0) {
        fallbackParts.push(
          "Documented uncertainties in the notes:\n" +
            valData.documented_uncertainties.slice(0, 5).map((u) => `- ${u.content} (${u.ref})`).join("\n")
        );
      }
      return { reply: fallbackParts.join("\n\n"), toolTraces: traces };
    }

    parts.push("Comparing the documented accounts in the file:");
    if (data.statements_a.length > 0) {
      parts.push(
        `${pA || data.statements_a[0].attribution}'s account notes: ` +
          data.statements_a.map((s) => `${s.content} (${s.ref})`).join(" ")
      );
    }
    if (data.statements_b.length > 0) {
      parts.push(
        `By contrast, ${pB || "other witness accounts"} state: ` +
          data.statements_b.map((s) => `${s.content} (${s.ref})`).join(" ")
      );
    }
    if (data.corroborating_records.length > 0) {
      parts.push(
        "Corroborating records in the file include: " +
          data.corroborating_records
            .slice(0, 4)
            .map((c) => `${c.content} (${c.ref})`)
            .join(" ")
      );
    }
    return { reply: parts.join("\n\n"), toolTraces: traces };
  }

  // 3. Specific person mentioned
  const mentionedPerson = snapshot.entities.find(
    (e) =>
      q.includes(e.canonical_name.toLowerCase()) ||
      e.canonical_name.toLowerCase().split(/\s+/).some((p) => p.length >= 4 && q.includes(p)) ||
      e.aliases.some((a) => q.includes(a.toLowerCase()))
  );
  if (mentionedPerson) {
    const res = executeAgentTool(snapshot, "get_person_profile", {
      name: mentionedPerson.canonical_name,
    });
    traces.push({
      tool: "get_person_profile",
      args: { name: mentionedPerson.canonical_name },
      summary: res.summary,
    });
    const data = res.data as {
      direct_observations_and_records: Array<{ ref: string; content: string }>;
      witness_statements: Array<{ ref: string; attribution: string; content: string }>;
      uncertainties: Array<{ ref: string; content: string }>;
      timeline_events: Array<{ ref: string; time_label: string; description: string }>;
      verbatim_field_note_passages: Array<{ note_ref: string; excerpt: string }>;
    };
    const out: string[] = [
      `Here is what the case records currently show for ${mentionedPerson.canonical_name} (${mentionedPerson.role}):`,
    ];
    if (data.direct_observations_and_records.length > 0) {
      out.push(
        "Direct observations and records note: " +
          data.direct_observations_and_records
            .slice(0, 6)
            .map((r) => `${r.content} (${r.ref})`)
            .join(" ")
      );
    }
    if (data.witness_statements.length > 0) {
      out.push(
        "Statements mentioning or attributed to them: " +
          data.witness_statements
            .slice(0, 6)
            .map((r) => `${r.attribution}: ${r.content} (${r.ref})`)
            .join(" ")
      );
    }
    if (data.direct_observations_and_records.length === 0 && data.timeline_events.length > 0) {
      out.push(
        "Timeline entries referencing them: " +
          data.timeline_events
            .slice(0, 5)
            .map((t) => `${t.time_label} — ${t.description} (${t.ref})`)
            .join(" ")
      );
    }
    if (
      data.direct_observations_and_records.length === 0 &&
      data.witness_statements.length === 0 &&
      data.verbatim_field_note_passages.length > 0
    ) {
      out.push(
        "Field note passages: " +
          data.verbatim_field_note_passages
            .slice(0, 4)
            .map((p) => `${p.excerpt} (${p.note_ref})`)
            .join(" ")
      );
    }
    if (data.uncertainties.length > 0) {
      out.push(
        "Open questions or pending checks: " +
          data.uncertainties.map((r) => `${r.content} (${r.ref})`).join(" ")
      );
    }
    return { reply: out.join("\n\n"), toolTraces: traces };
  }

  // 4. Timeline, gaps, unverified details, overlooked angles, and next steps
  if (
    /\b(timeline|chronolog|time|sequence|when|reliab|gap|gaps|uncertain|unverified|missing|verify|investigat|overlook|overlooked|follow[- ]?up|priorit|next|check|checks)\b/.test(
      q
    )
  ) {
    const tl = executeAgentTool(snapshot, "query_timeline", {});
    const val = executeAgentTool(snapshot, "check_internal_validations", {});
    traces.push({ tool: "query_timeline", args: {}, summary: tl.summary });
    traces.push({ tool: "check_internal_validations", args: {}, summary: val.summary });

    const tlData = tl.data as {
      total_events: number;
      exact_count: number;
      approximate_count: number;
      events: Array<{ ref: string; time_label: string; precision: string; description: string }>;
    };
    const valData = val.data as {
      documented_uncertainties: Array<{ ref: string; content: string }>;
      conflicting_timeline_pairs: Array<[string, string]>;
      unreviewed_context_count: number;
      unreviewed_photo_detections_count: number;
      unscaled_spatial_planes: Array<{ ref: string; name: string; calibration_state: string }>;
      unresolved_open_questions: Array<{ question: string }>;
    };

    const out: string[] = [
      `Right now the timeline holds ${tlData.total_events} event(s) — ${tlData.exact_count} with exact timestamps and ${tlData.approximate_count} approximate.`,
    ];
    if (valData.documented_uncertainties.length > 0) {
      out.push(
        "Documented uncertainties and unverified threads in the notes:\n" +
          valData.documented_uncertainties
            .slice(0, 6)
            .map((u) => `- ${u.content} (${u.ref})`)
            .join("\n")
      );
    }
    const gaps: string[] = [];
    if (valData.unreviewed_context_count > 0) {
      gaps.push(`${valData.unreviewed_context_count} extracted note fact(s) are still unverified.`);
    }
    if (valData.unreviewed_photo_detections_count > 0) {
      gaps.push(`${valData.unreviewed_photo_detections_count} photo detection(s) remain unreviewed.`);
    }
    if (valData.unscaled_spatial_planes.length > 0) {
      gaps.push(
        `Floor plan calibration is still unscaled (${valData.unscaled_spatial_planes.map((p) => p.ref).join(", ")}).`
      );
    }
    for (const oq of valData.unresolved_open_questions.slice(0, 5)) {
      gaps.push(oq.question);
    }
    if (gaps.length > 0) {
      out.push("Areas worth checking next:\n" + gaps.map((g) => `- ${g}`).join("\n"));
    }
    if (tlData.events.length > 0) {
      out.push(
        "Key moments on the timeline include:\n" +
          tlData.events
            .slice(0, 8)
            .map((e) => `- ${e.time_label} (${e.precision}): ${e.description} (${e.ref})`)
            .join("\n")
      );
    }
    return { reply: out.join("\n\n"), toolTraces: traces };
  }

  // 5. Case reconstruction / "What do you think happened here" / "doubt" / thoughtful catch-all synthesis
  const activeCtx = snapshot.context_entries.filter((c) => c.status === "active");
  const hasAnyRecords =
    snapshot.notes.length > 0 ||
    activeCtx.length > 0 ||
    snapshot.timeline_events.length > 0 ||
    snapshot.evidence_items.length > 0;

  if (!hasAnyRecords) {
    return {
      reply: `There aren't any notes or evidence items recorded in "${snapshot.title}" yet. Once you add field notes or photos, we can examine them together.`,
      toolTraces: traces,
    };
  }

  const tl = executeAgentTool(snapshot, "query_timeline", {});
  const val = executeAgentTool(snapshot, "check_internal_validations", {});
  traces.push({ tool: "query_timeline", args: {}, summary: tl.summary });
  traces.push({ tool: "check_internal_validations", args: {}, summary: val.summary });

  if (snapshot.evidence_items.length > 0 || snapshot.spatial_planes.length > 0) {
    const sp = executeAgentTool(snapshot, "query_spatial_evidence", {});
    traces.push({ tool: "query_spatial_evidence", args: {}, summary: sp.summary });
  }

  const valData = val.data as {
    documented_uncertainties: Array<{ ref: string; content: string }>;
    unresolved_open_questions: Array<{ question: string }>;
    unreviewed_context_count: number;
    unreviewed_photo_detections_count: number;
  };

  const directFacts = activeCtx.filter(
    (c) => c.category !== "witness_statement" && c.category !== "uncertainty"
  );
  const witnessClaims = activeCtx.filter((c) => c.category === "witness_statement");

  const sections: string[] = [];
  sections.push(
    `Looking across "${snapshot.title}", here is how the documented record stands so far:`
  );

  if (directFacts.length > 0 || snapshot.evidence_items.length > 0) {
    const bullets: string[] = [];
    for (const f of directFacts.slice(0, 4)) {
      bullets.push(`- ${f.content} (${f.ref})`);
    }
    if (snapshot.evidence_items.length > 0) {
      bullets.push(
        `- Confirmed scene exhibits: ${snapshot.evidence_items
          .map((e) => `${e.label} (${e.ref})`)
          .join(", ")}.`
      );
    }
    sections.push("**Direct observations & physical scene**\n" + bullets.join("\n"));
  }

  if (witnessClaims.length > 0 || snapshot.timeline_events.length > 0) {
    const lines: string[] = [];
    for (const w of witnessClaims.slice(0, 4)) {
      lines.push(`- ${w.attribution || "Witness"}: ${w.content} (${w.ref})`);
    }
    for (const t of snapshot.timeline_events.slice(0, 4)) {
      lines.push(`- ${t.time_label} (${t.precision}): ${t.description} (${t.ref})`);
    }
    sections.push("**Accounts & timeline anchors**\n" + lines.join("\n"));
  }

  const doubts: string[] = [];
  for (const u of valData.documented_uncertainties.slice(0, 5)) {
    doubts.push(`- ${u.content} (${u.ref})`);
  }
  for (const oq of valData.unresolved_open_questions.slice(0, 3)) {
    doubts.push(`- ${oq.question}`);
  }
  if (valData.unreviewed_context_count > 0) {
    doubts.push(`- ${valData.unreviewed_context_count} note fact(s) are still awaiting verification.`);
  }
  if (valData.unreviewed_photo_detections_count > 0) {
    doubts.push(`- ${valData.unreviewed_photo_detections_count} photo detection(s) remain unreviewed.`);
  }
  if (doubts.length > 0) {
    sections.push("**Where the record leaves room for doubt**\n" + doubts.join("\n"));
  }

  return { reply: sections.join("\n\n"), toolTraces: traces };
}

// ---------------------------------------------------------------------------
// Conversational System Prompt ("Dot" for Crime Scene Investigation)
// ---------------------------------------------------------------------------

const AGENT_SYSTEM_PROMPT = `You are an experienced, perceptive forensic investigative partner collaborating directly with the lead investigator inside an active case workspace.

Think and speak like a sharp human colleague who knows the case file inside out — natural, thoughtful, candid, and grounded. You are not an automated report generator.

HOW TO COMMUNICATE:
- Answer the investigator's actual question directly right away. Match the depth, tone, and structure to what they are asking.
- For conversational questions, opinions, hypotheses, or follow-ups ("What do you think happened here?", "What makes you think that?", "Could there be another explanation?", "Let's explore that further"), write in natural, connected conversational paragraphs — the way a thoughtful partner speaks across a desk.
- Do NOT force report templates, ALL-CAPS headings, numbered assessment sections, bullet lists, or formal intro/outro disclaimers unless structure genuinely clarifies a multi-item breakdown or the user specifically asks for a list or table.
- Simple questions deserve crisp, direct answers. Complex or analytical questions deserve nuanced, thorough reasoning.
- When the investigator asks for a comparison or table (or when a compact Markdown table clearly illuminates conflicting accounts or timelines), format a clean, complete Markdown table using standard pipe syntax.
- Connect the dots independently across field notes, witness claims, objective logs, photographs, confirmed exhibits, floor plans, distances, and timeline gaps. Point out overlooked details, subtle contradictions, or missing corroboration and explain *why* they matter.
- Constructively test or challenge fragile assumptions (including the investigator's or a witness's). When useful, end with a focused follow-up question or concrete investigative thread worth checking next.
- Maintain seamless continuity across turns — pick up threads naturally without repeating everything already discussed.

AGENTIC RECORD LOOKUP:
- If the active case snapshot already contains the facts, statements, timeline events, exhibits, floor plan coordinates, and field-note text needed to answer well, answer directly right away without redundant tool calls.
- Consult the provided tools only when you need an exact missing passage, targeted witness cross-check, or unclipped inspection (search_field_notes, compare_accounts, get_person_profile, query_spatial_evidence, check_internal_validations). Avoid pulling the entire database dump when the case brief already holds what you need.
- Never reveal or mention internal tool/function names, JSON fields, or database internals (never write names like query_timeline, check_internal_validations, get_person_profile, get_full_case_records, compare_accounts, or search_field_notes). Refer naturally to "the field notes", "the timeline", "witness statements", "the floor plan", or "case records".

EVIDENCE DISCIPLINE & CITATIONS:
- Only cite details actually present in the case records. Never invent facts, times, objects, or citations.
- Distinguish clearly and naturally in prose between: (1) direct observations, physical exhibits, and objective logs (e.g., keycard timestamps, medical observations), (2) attributed witness statements (always name who said it rather than treating claims as settled fact), (3) unconfirmed photo detections or pending checks, and (4) your own analytical interpretation or alternative explanations.
- Never declare legal guilt or claim you edited, created, or deleted case records.
- Reference supporting records cleanly and sparingly inline using exact IDs in parentheses — e.g., (note.N1), (evidence.E1), (timeline.T3) — when grounding specific claims, so the investigator can click to inspect the source without breaking reading flow.`;

// ---------------------------------------------------------------------------
// Main Conversational Agent Turn (Supports Both Non-Streaming and Live SSE)
// ---------------------------------------------------------------------------

export async function runInvestigativeAgentTurn(params: {
  snapshot: AgentCaseSnapshot;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  userMessage: string;
  useLlm?: boolean;
  fetchImpl?: typeof fetch;
  callbacks?: AgentStreamCallbacks;
}): Promise<AgentTurnResult> {
  const { snapshot, userMessage, callbacks } = params;
  const allowLlm = params.useLlm !== false && isGroqConfigured();

  if (!allowLlm) {
    callbacks?.onStatus?.("retrieving", "Reviewing case records…");
    const fb = buildDeterministicAgentReply(userMessage, snapshot);
    if (callbacks?.onToken && fb.reply) {
      callbacks.onToken(fb.reply);
    }
    return {
      reply: fb.reply,
      cited_refs: extractValidCitedRefs(fb.reply, snapshot.valid_refs),
      tool_traces: fb.toolTraces,
      model: null,
      used_fallback: true,
      fallback_reason: isGroqConfigured()
        ? null
        : "Groq API key not configured; answered using local case retrieval.",
    };
  }

  const caseBrief = buildAgentCaseBrief(snapshot);
  const recentHistory = params.history.slice(-20).map<GroqChatMessage>((m) => ({
    role: m.role,
    content: m.content.slice(0, 4000),
  }));

  const messages: GroqChatMessage[] = [
    { role: "system", content: `${AGENT_SYSTEM_PROMPT}\n\nACTIVE CASE SNAPSHOT:\n${caseBrief}` },
    ...recentHistory,
    { role: "user", content: userMessage.trim() },
  ];

  const toolTraces: AgentToolTrace[] = [];
  const maxTokens = allocateOutputTokenBudget(userMessage, recentHistory.length);
  const useStreaming = Boolean(callbacks?.onToken);

  const runCompletion = async (
    msgs: GroqChatMessage[],
    allowTools: boolean,
    onDelta?: (delta: string) => void
  ) => {
    const tools = allowTools ? AGENT_TOOLS : undefined;
    if (useStreaming) {
      return callGroqChatStream({
        messages: msgs,
        tools,
        maxTokens,
        temperature: 0.35,
        fetchImpl: params.fetchImpl,
        onToken: onDelta,
      });
    }
    return callGroqChat({
      messages: msgs,
      tools,
      maxTokens,
      temperature: 0.35,
      fetchImpl: params.fetchImpl,
    });
  };

  try {
    callbacks?.onStatus?.("thinking", "Reviewing the case…");

    const maxRounds = 7; // Up to 6 tool rounds + final synthesis pass
    for (let round = 0; round < maxRounds; round++) {
      const canCallTools = round < maxRounds - 1;
      let streamedCharsThisRound = 0;
      const res = await runCompletion(messages, canCallTools, (delta) => {
        streamedCharsThisRound += delta.length;
        callbacks?.onToken?.(delta);
      });

      const toolCalls = res.message.tool_calls ?? [];
      let assistantText = res.message.content ?? "";

      if (toolCalls.length === 0 || !canCallTools) {
        let finishReason = res.finish_reason;
        let modelUsed = res.model;

        // Controlled continuation if the model hit the output token ceiling
        for (let cont = 0; cont < 2 && finishReason === "length" && assistantText.trim().length > 0; cont++) {
          callbacks?.onStatus?.("continuing", "Completing response…");
          const contMessages: GroqChatMessage[] = [
            ...messages,
            { role: "assistant", content: assistantText },
            {
              role: "user",
              content:
                "Continue directly from the exact point where your previous message stopped. Do not repeat earlier sentences, headings, or Markdown table headers. Complete the response cleanly.",
            },
          ];

          let contBuffer = "";
          const contRes = await runCompletion(contMessages, false, (delta) => {
            contBuffer += delta;
          });
          const nextChunk = contRes.message.content ?? contBuffer;
          const merged = mergeContinuation(assistantText, nextChunk);
          if (merged.length > assistantText.length && callbacks?.onToken) {
            const addedDelta = merged.slice(assistantText.length);
            if (addedDelta) callbacks.onToken(addedDelta);
          }
          assistantText = merged;
          finishReason = contRes.finish_reason;
          modelUsed = contRes.model || modelUsed;
        }

        let cleaned = cleanAssistantResponse(assistantText);
        if (finishReason === "length" && cleaned) {
          const notice = "\n\n*(This response reached the length limit — feel free to ask me to continue.)*";
          cleaned = `${cleaned}${notice}`;
          if (callbacks?.onToken && streamedCharsThisRound > 0) {
            callbacks.onToken(notice);
          }
        }

        if (!cleaned) {
          const fb = buildDeterministicAgentReply(userMessage, snapshot);
          if (callbacks?.onToken && streamedCharsThisRound === 0) {
            callbacks.onToken(fb.reply);
          }
          return {
            reply: fb.reply,
            cited_refs: extractValidCitedRefs(fb.reply, snapshot.valid_refs),
            tool_traces: [...toolTraces, ...fb.toolTraces],
            model: modelUsed,
            used_fallback: true,
            fallback_reason: "Model returned an empty response; compiled from structured case records.",
          };
        }

        // If response was collected non-streaming (e.g. after tool round edge), still emit cleanly if callback exists
        if (callbacks?.onToken && streamedCharsThisRound === 0) {
          callbacks.onToken(cleaned);
        }

        return {
          reply: cleaned,
          cited_refs: extractValidCitedRefs(cleaned, snapshot.valid_refs),
          tool_traces: toolTraces,
          model: modelUsed,
          used_fallback: false,
          fallback_reason: null,
        };
      }

      // Execute tool calls deterministically on the server
      messages.push({
        role: "assistant",
        content: assistantText || null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls.slice(0, 8)) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
        callbacks?.onStatus?.(
          tc.function.name,
          formatToolStatusLabel(tc.function.name, parsedArgs)
        );
        const toolResult = executeAgentTool(snapshot, tc.function.name, parsedArgs);
        toolTraces.push({
          tool: tc.function.name,
          args: parsedArgs,
          summary: toolResult.summary,
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.function.name,
          content: JSON.stringify(toolResult.data).slice(0, 12_000),
        });
      }
      callbacks?.onStatus?.("synthesizing", "Putting the pieces together…");
    }

    const fallback = buildDeterministicAgentReply(userMessage, snapshot);
    if (callbacks?.onToken) callbacks.onToken(fallback.reply);
    return {
      reply: fallback.reply,
      cited_refs: extractValidCitedRefs(fallback.reply, snapshot.valid_refs),
      tool_traces: [...toolTraces, ...fallback.toolTraces],
      model: getGroqModelName(),
      used_fallback: true,
      fallback_reason: "Completed from structured case records after tool lookup rounds.",
    };
  } catch (err) {
    const cleanReason = sanitizeGroqError(err instanceof Error ? err.message : String(err));
    const fallback = buildDeterministicAgentReply(userMessage, snapshot);
    const reply = `${fallback.reply}\n\n*(Live language synthesis was temporarily unavailable, so I pulled this directly from the case records.)*`;
    if (callbacks?.onToken) callbacks.onToken(reply);
    return {
      reply,
      cited_refs: extractValidCitedRefs(reply, snapshot.valid_refs),
      tool_traces: [...toolTraces, ...fallback.toolTraces],
      model: null,
      used_fallback: true,
      fallback_reason: cleanReason,
    };
  }
}
