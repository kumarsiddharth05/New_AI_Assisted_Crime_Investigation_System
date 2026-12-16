/**
 * Case-Aware Investigative Agent (Pillar 3).
 *
 * Replaces the standalone Consistency Auditor with an investigator-directed,
 * case-aware conversational assistant grounded strictly in the active case's live
 * SQLite records:
 *   - Original field notes
 *   - Structured case context & verification status
 *   - Involved individuals / entities
 *   - Photographic evidence & reviewed exhibits
 *   - Spatial maps, geometry representations & deduplicated measurements
 *   - Unified chronological timeline
 *   - Uncertainties & internal deterministic validation diagnostics
 *
 * Uses bounded deterministic tool calling over Groq GPT-OSS 120B (max 2 tool rounds)
 * with strict citation validation, forensic epistemic discipline, zero unsolicited
 * error dumps, zero case mutation, and a grounded deterministic fallback whenever the
 * LLM API is rate-limited or unconfigured.
 */

import {
  callGroqChat,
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
  width: number;
  height: number;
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
  evidence_items: AgentCaseEvidenceItem[];
  spatial_planes: AgentCaseSpatialSummary[];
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

// ---------------------------------------------------------------------------
// Deterministic Case Tools
// ---------------------------------------------------------------------------

const AGENT_TOOLS: GroqToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "get_person_profile",
      description:
        "Retrieve everything currently documented in the case about a named person (entity profile, direct observations, injuries, witness statements made by or mentioning them, and timeline events).",
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Full name, surname, or alias of the individual (e.g. 'Thomas Reed', 'Bruness', 'Hayes').",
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
        "Compare statements and timeline claims attributed to two or more witnesses or sources, highlighting points of alignment, divergence, and corroborating physical/log records.",
      parameters: {
        type: "object",
        properties: {
          person_a: { type: "string", description: "First witness or person name." },
          person_b: { type: "string", description: "Second witness or person name (optional)." },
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
        "Inspect the unified chronological timeline, optionally filtering by time window (HH:MM), precision, keyword, or event role (occurrence, interview, documentation, reference_to_earlier_event).",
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
        "Retrieve confirmed physical exhibits, spatial floorplan calibration status (unscaled vs metric), exhibit coordinates/geometries, off-plane limitations, and measured distances.",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Optional evidence label or ref filter." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_field_notes",
      description:
        "Search the original verbatim investigator field notes for specific phrases, details, injuries, objects, or quotes.",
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
        "Return current deterministic investigative gaps, unresolved uncertainties, overlapping conflicting timeline claims, and spatial calibration limitations.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
];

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

    const directObs = relatedContext.filter((c) => c.category !== "witness_statement" && c.category !== "uncertainty");
    const statementsByOrAbout = relatedContext.filter((c) => c.category === "witness_statement");
    const uncertainties = relatedContext.filter((c) => c.category === "uncertainty");

    // Also pull verbatim field-note sentences mentioning this person or any alias so no detail is missed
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
        if (searchTokens.some((tok) => new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(low))) {
          notePassages.push({ note_ref: note.ref, excerpt: para.slice(0, 420) });
        }
      }
    }

    return {
      data: {
        query,
        entities: matchedEntities,
        direct_observations_and_records: directObs.slice(0, 12).map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          category: c.category,
          attribution: c.attribution,
          content: c.content,
          verification_status: c.verification_status ?? "auto_extracted",
        })),
        witness_statements: statementsByOrAbout.slice(0, 12).map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          attribution: c.attribution,
          content: c.content,
        })),
        uncertainties: uncertainties.slice(0, 8).map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          content: c.content,
        })),
        timeline_events: relatedTimeline.slice(0, 12).map((t) => ({
          ref: t.ref,
          time_label: t.time_label,
          precision: t.precision,
          role: t.event_time_role,
          attribution: t.attribution,
          description: t.description,
        })),
        verbatim_field_note_passages: notePassages.slice(0, 12),
      },
      summary: `Found ${relatedContext.length} context records, ${relatedTimeline.length} timeline events, and ${notePassages.length} field-note passage(s) referencing "${query}".`,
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
    const statementsA = personA ? filterBySpeaker(personA) : [];
    const statementsB = personB
      ? filterBySpeaker(personB).filter((c) => !statementsA.includes(c))
      : witnessEntries.filter((c) => !statementsA.includes(c));

    // Include corroborating logs / direct observations with timestamps
    const corroboratingLogs = activeCtx.filter(
      (c) =>
        c.category !== "witness_statement" &&
        ((personA && nameMatches(c.content, personA)) ||
          (personB && nameMatches(c.content, personB)) ||
          /\b(log|keycard|cctv|camera|security|dispatch|call)\b/i.test(c.content))
    );

    return {
      data: {
        person_a: personA,
        statements_a: statementsA.slice(0, 10).map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          attribution: c.attribution,
          time: c.temporal_expression ?? null,
          precision: c.temporal_precision ?? "unknown",
          content: c.content,
        })),
        person_b: personB || "other_witnesses",
        statements_b: statementsB.slice(0, 10).map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          attribution: c.attribution,
          time: c.temporal_expression ?? null,
          precision: c.temporal_precision ?? "unknown",
          content: c.content,
        })),
        corroborating_records: corroboratingLogs.slice(0, 8).map((c) => ({
          ref: c.ref,
          source_ref: c.source_ref,
          category: c.category,
          content: c.content,
        })),
        overlapping_conflicting_timeline_pairs: snapshot.overlapping_timeline_pairs,
      },
      summary: `Compared ${statementsA.length} statement(s) for "${personA}" against ${statementsB.length} statement(s) for "${personB || "other sources"}" with ${corroboratingLogs.length} corroborating record(s).`,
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
    const intervalCount = events.filter((e) => e.precision === "interval").length;
    return {
      data: {
        total_events: events.length,
        exact_count: exactCount,
        approximate_count: approxCount,
        interval_count: intervalCount,
        overlapping_conflicting_pairs: snapshot.overlapping_timeline_pairs,
        events: events.slice(0, 24).map((e) => ({
          ref: e.ref,
          time_label: e.time_label,
          precision: e.precision,
          role: e.event_time_role ?? "occurrence",
          attribution: e.attribution,
          source_ref: e.source_ref,
          description: e.description,
        })),
      },
      summary: `Retrieved ${events.length} timeline events (${exactCount} exact, ${approxCount} approximate, ${intervalCount} interval).`,
    };
  }

  if (toolName === "query_spatial_evidence") {
    const kw = String(args.keyword ?? "").trim().toLowerCase();
    const evidence = kw
      ? snapshot.evidence_items.filter(
          (e) =>
            e.label.toLowerCase().includes(kw) ||
            e.ref.toLowerCase().includes(kw) ||
            e.category.toLowerCase().includes(kw)
        )
      : snapshot.evidence_items;

    return {
      data: {
        photos: snapshot.photos.map((p) => ({ ref: p.ref, label: p.label })),
        evidence_items: evidence.slice(0, 20),
        spatial_planes: snapshot.spatial_planes,
      },
      summary: `Retrieved ${evidence.length} exhibit(s) across ${snapshot.spatial_planes.length} spatial map(s).`,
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
          hits.push({ note_ref: note.ref, title: note.title, excerpt: line.slice(0, 320) });
        }
      }
    }
    return {
      data: { query: q, hit_count: hits.length, excerpts: hits.slice(0, 14) },
      summary: `Located ${hits.length} matching passage(s) across ${snapshot.notes.length} field note(s).`,
    };
  }

  // check_internal_validations
  const uncertainties = activeCtx.filter((c) => c.category === "uncertainty");
  const unscaledPlanes = snapshot.spatial_planes.filter((p) => p.calibration_state !== "metric_calibrated");
  const offPlaneItems = snapshot.spatial_planes.flatMap((p) =>
    p.positions.filter((pos) => pos.placement_status === "off_plane" || !pos.in_supported_region)
  );
  const approxTimeline = snapshot.timeline_events.filter(
    (t) => t.precision === "approximate" || t.precision === "interval" || t.is_unresolved_window
  );
  return {
    data: {
      documented_uncertainties: uncertainties.map((u) => ({
        ref: u.ref,
        source_ref: u.source_ref,
        content: u.content,
      })),
      conflicting_timeline_pairs: snapshot.overlapping_timeline_pairs,
      approximate_or_interval_events_count: approxTimeline.length,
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
      unreviewed_context_count: activeCtx.filter((c) => c.verification_status === "auto_extracted").length,
    },
    summary: `Checked ${uncertainties.length} uncertainty record(s), ${snapshot.overlapping_timeline_pairs.length} timeline conflict pair(s), and ${snapshot.spatial_planes.length} spatial plane(s).`,
  };
}

// ---------------------------------------------------------------------------
// Token-Budgeted Structured Case Brief
// ---------------------------------------------------------------------------

export function buildAgentCaseBrief(snapshot: AgentCaseSnapshot): string {
  const activeCtx = snapshot.context_entries.filter((c) => c.status === "active");
  const lines: string[] = [
    `CASE: ${snapshot.title} (${snapshot.case_id})`,
    `LEAD INVESTIGATOR: ${snapshot.lead_investigator}`,
    snapshot.summary ? `SUMMARY: ${snapshot.summary}` : "",
    `INVENTORY: ${snapshot.notes.length} field note(s), ${snapshot.entities.length} involved individual(s), ${activeCtx.length} active context record(s), ${snapshot.timeline_events.length} timeline event(s), ${snapshot.photos.length} scene photograph(s), ${snapshot.evidence_items.length} exhibit(s), ${snapshot.spatial_planes.length} spatial map(s).`,
  ].filter(Boolean);

  if (snapshot.entities.length > 0) {
    lines.push("", "INVOLVED INDIVIDUALS:");
    for (const e of snapshot.entities.slice(0, 12)) {
      const attrs = e.attributes.length > 0 ? ` — ${e.attributes.slice(0, 3).join("; ")}` : "";
      const aliases = e.aliases.length > 0 ? ` (aliases: ${e.aliases.join(", ")})` : "";
      lines.push(`- ${e.canonical_name}${aliases} [${e.role}]${attrs} (${e.source_ref})`);
    }
  }

  if (snapshot.timeline_events.length > 0) {
    lines.push("", "CHRONOLOGICAL TIMELINE OVERVIEW:");
    for (const t of snapshot.timeline_events.slice(0, 18)) {
      lines.push(
        `- [${t.ref}] ${t.time_label} (${t.precision}, ${t.event_time_role ?? "occurrence"}) — ${t.description.slice(0, 180)} [source: ${t.source_ref}, attr: ${t.attribution}]`
      );
    }
  }

  if (snapshot.evidence_items.length > 0) {
    lines.push("", "DOCUMENTED EXHIBITS:");
    for (const ev of snapshot.evidence_items.slice(0, 14)) {
      lines.push(`- [${ev.ref}] ${ev.label} (${ev.category}, ${ev.disposition})${ev.photo_ref ? ` on ${ev.photo_ref}` : ""}`);
    }
  }

  if (snapshot.spatial_planes.length > 0) {
    lines.push("", "SPATIAL MAPS:");
    for (const sp of snapshot.spatial_planes.slice(0, 4)) {
      const scaleDesc =
        sp.calibration_state === "metric_calibrated" && sp.plane_width && sp.plane_length
          ? `metric calibrated (${sp.plane_width}m x ${sp.plane_length}m)`
          : `unscaled relative proportions (${sp.calibration_state})`;
      lines.push(`- [${sp.plane_ref}] ${sp.name}: ${scaleDesc}, ${sp.positions.length} exhibit(s), ${sp.measurements.length} measurement(s)`);
    }
  }

  const uncertainties = activeCtx.filter((c) => c.category === "uncertainty");
  if (uncertainties.length > 0) {
    lines.push("", "RECORDED UNCERTAINTIES:");
    for (const u of uncertainties.slice(0, 6)) {
      lines.push(`- [${u.ref}] ${u.content.slice(0, 180)} (${u.source_ref})`);
    }
  }

  return lines.join("\n").slice(0, 6500);
}

// ---------------------------------------------------------------------------
// Citation Extraction & Verification
// ---------------------------------------------------------------------------

const REF_PATTERN = /\b(?:note|context|timeline|evidence|photo|plane|measurement|calibration|detection|entity)\.[A-Za-z0-9_-]+\b/g;

export function extractValidCitedRefs(text: string, validRefs: Set<string>): string[] {
  const found = text.match(REF_PATTERN) ?? [];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const ref of found) {
    if (validRefs.has(ref) && !seen.has(ref)) {
      seen.add(ref);
      valid.push(ref);
    }
  }
  return valid;
}

// ---------------------------------------------------------------------------
// Grounded Deterministic Fallback (when Groq unavailable or rate-limited)
// ---------------------------------------------------------------------------

function buildDeterministicAgentReply(
  question: string,
  snapshot: AgentCaseSnapshot
): { reply: string; toolTraces: AgentToolTrace[] } {
  const q = question.toLowerCase();
  const traces: AgentToolTrace[] = [];

  // 1. Compare accounts?
  if (/\b(compare|contradict|discrepanc|differ|conflict|versus|vs\.?|accounts?)\b/.test(q)) {
    const matchedPeople = snapshot.entities.filter(
      (e) =>
        q.includes(e.canonical_name.toLowerCase()) ||
        e.canonical_name.toLowerCase().split(/\s+/).some((p) => p.length >= 4 && q.includes(p)) ||
        e.aliases.some((a) => q.includes(a.toLowerCase()))
    );
    const pA = matchedPeople[0]?.canonical_name ?? "";
    const pB = matchedPeople[1]?.canonical_name ?? "";
    const res = executeAgentTool(snapshot, "compare_accounts", { person_a: pA || "witness", person_b: pB });
    traces.push({ tool: "compare_accounts", args: { person_a: pA || "witness", person_b: pB }, summary: res.summary });

    const data = res.data as {
      statements_a: Array<{ ref: string; attribution: string; content: string; time: string | null }>;
      statements_b: Array<{ ref: string; attribution: string; content: string; time: string | null }>;
      corroborating_records: Array<{ ref: string; category: string; content: string }>;
    };

    const parts: string[] = ["Based on the documented case records:"];
    if (data.statements_a.length > 0) {
      parts.push(
        `\n**${pA || "First account"}:**\n` +
          data.statements_a.map((s) => `- (${s.ref}) ${s.content}`).join("\n")
      );
    }
    if (data.statements_b.length > 0) {
      parts.push(
        `\n**${pB || "Other witness account(s)"}:**\n` +
          data.statements_b.map((s) => `- (${s.ref}) ${s.content}`).join("\n")
      );
    }
    if (data.corroborating_records.length > 0) {
      parts.push(
        `\n**Corroborating / Objective Records:**\n` +
          data.corroborating_records.slice(0, 4).map((c) => `- (${c.ref}) ${c.content}`).join("\n")
      );
    }
    if (data.statements_a.length === 0 && data.statements_b.length === 0) {
      parts.push("\nNo attributed witness statements are currently recorded in this case.");
    }
    return { reply: parts.join("\n"), toolTraces: traces };
  }

  // 2. Person-specific question?
  const mentionedPerson = snapshot.entities.find(
    (e) =>
      q.includes(e.canonical_name.toLowerCase()) ||
      e.canonical_name.toLowerCase().split(/\s+/).some((p) => p.length >= 4 && q.includes(p)) ||
      e.aliases.some((a) => q.includes(a.toLowerCase()))
  );
  if (mentionedPerson) {
    const res = executeAgentTool(snapshot, "get_person_profile", { name: mentionedPerson.canonical_name });
    traces.push({ tool: "get_person_profile", args: { name: mentionedPerson.canonical_name }, summary: res.summary });
    const data = res.data as {
      direct_observations_and_records: Array<{ ref: string; content: string }>;
      witness_statements: Array<{ ref: string; attribution: string; content: string }>;
      uncertainties: Array<{ ref: string; content: string }>;
    };
    const out: string[] = [`Here is what is currently documented regarding **${mentionedPerson.canonical_name}** (${mentionedPerson.role}):`];
    if (data.direct_observations_and_records.length > 0) {
      out.push(
        "\n**Direct Observations & Logged Records:**\n" +
          data.direct_observations_and_records.slice(0, 6).map((r) => `- (${r.ref}) ${r.content}`).join("\n")
      );
    }
    if (data.witness_statements.length > 0) {
      out.push(
        "\n**Witness Statements:**\n" +
          data.witness_statements.slice(0, 6).map((r) => `- (${r.ref}, ${r.attribution}) ${r.content}`).join("\n")
      );
    }
    if (data.uncertainties.length > 0) {
      out.push(
        "\n**Open Uncertainties:**\n" +
          data.uncertainties.map((r) => `- (${r.ref}) ${r.content}`).join("\n")
      );
    }
    return { reply: out.join("\n"), toolTraces: traces };
  }

  // 3. Timeline / reliability / chronology question?
  if (/\b(timeline|chronolog|time|sequence|when|reliab|gap|uncertain|missing|verify)\b/.test(q)) {
    const tl = executeAgentTool(snapshot, "query_timeline", {});
    const val = executeAgentTool(snapshot, "check_internal_validations", {});
    traces.push({ tool: "query_timeline", args: {}, summary: tl.summary });
    traces.push({ tool: "check_internal_validations", args: {}, summary: val.summary });

    const tlData = tl.data as {
      total_events: number;
      exact_count: number;
      approximate_count: number;
      interval_count: number;
      events: Array<{ ref: string; time_label: string; precision: string; description: string }>;
    };
    const valData = val.data as {
      documented_uncertainties: Array<{ ref: string; content: string }>;
      conflicting_timeline_pairs: Array<[string, string]>;
    };

    const out: string[] = [
      `The unified timeline currently holds **${tlData.total_events} event(s)** (${tlData.exact_count} exact, ${tlData.approximate_count} approximate, ${tlData.interval_count} interval).`,
    ];
    if (tlData.events.length > 0) {
      out.push(
        "\n**Key Chronological Sequence:**\n" +
          tlData.events.slice(0, 8).map((e) => `- (${e.ref}) **${e.time_label}** [${e.precision}]: ${e.description}`).join("\n")
      );
    }
    if (valData.conflicting_timeline_pairs.length > 0) {
      out.push(
        `\n**Conflicting Time Claims:** ${valData.conflicting_timeline_pairs.map(([a, b]) => `${a} vs ${b}`).join(", ")}.`
      );
    }
    if (valData.documented_uncertainties.length > 0) {
      out.push(
        "\n**Documented Uncertainties & Pending Checks:**\n" +
          valData.documented_uncertainties.slice(0, 5).map((u) => `- (${u.ref}) ${u.content}`).join("\n")
      );
    }
    return { reply: out.join("\n"), toolTraces: traces };
  }

  // 4. Spatial / evidence question?
  if (/\b(spatial|map|floor|distance|measure|evidence|exhibit|knife|wallet|stain|photo|room|door)\b/.test(q)) {
    const sp = executeAgentTool(snapshot, "query_spatial_evidence", {});
    traces.push({ tool: "query_spatial_evidence", args: {}, summary: sp.summary });
    const out: string[] = [
      `This case currently tracks **${snapshot.evidence_items.length} exhibit(s)** across **${snapshot.photos.length} photograph(s)** and **${snapshot.spatial_planes.length} spatial map(s)**. `,
    ];
    if (snapshot.evidence_items.length > 0) {
      out.push(
        "\n**Documented Exhibits:**\n" +
          snapshot.evidence_items.slice(0, 10).map((e) => `- (${e.ref}) ${e.label} [${e.disposition}]`).join("\n")
      );
    }
    for (const plane of snapshot.spatial_planes) {
      out.push(
        `\n**Spatial Map (${plane.plane_ref} — ${plane.name}):** Calibration state is \`${plane.calibration_state}\` (${plane.positions.length} mapped item(s), ${plane.measurements.length} measurement(s)).`
      );
      if (plane.measurements.length > 0) {
        out.push(
          plane.measurements
            .map((m) => `- (${m.ref}) ${m.from_label} ↔ ${m.to_label}: ${m.distance_m.toFixed(2)} m (${m.direction_label})`)
            .join("\n")
        );
      }
    }
    return { reply: out.join("\n"), toolTraces: traces };
  }

  // 5. General note search fallback
  const search = executeAgentTool(snapshot, "search_field_notes", { query: question });
  traces.push({ tool: "search_field_notes", args: { query: question }, summary: search.summary });
  const hits = (search.data as { excerpts: Array<{ note_ref: string; excerpt: string }> }).excerpts;
  if (hits.length > 0) {
    return {
      reply:
        "Relevant documented passages from the case field notes:\n" +
        hits.slice(0, 6).map((h) => `- (${h.note_ref}) ${h.excerpt}`).join("\n"),
      toolTraces: traces,
    };
  }
  return {
    reply: `No matching records were found for that query in "${snapshot.title}". Try asking about a specific person, witness account comparison, timeline reliability, or documented evidence.`,
    toolTraces: traces,
  };
}

// ---------------------------------------------------------------------------
// Main Conversational Agent Execution Loop
// ---------------------------------------------------------------------------

const AGENT_SYSTEM_PROMPT = `You are a case-aware forensic investigative assistant operating inside a single active investigation workspace.

STRICT EPISTEMIC & GROUNDING RULES:
1. Answer ONLY what the investigator asked. Be concise, structured, analytical, and genuinely helpful.
2. Ground EVERY factual claim in the active case's live records using exact canonical reference IDs (e.g., note.N001, context.CTX003, timeline.T2, evidence.E1, photo.P001, plane.PL01, measurement.MEAS001). Never invent reference IDs or details not present in the case records.
3. Explicitly distinguish:
   - Direct investigator observations & objective logs (e.g., keycard logs, dispatch logs, confirmed physical exhibits)
   - Witness statements / attributed claims (always name the speaker — never present witness claims as established fact)
   - Uncertainties, pending lab/verification items, and spatial calibration limitations (unscaled vs. metric calibrated)
   - Your analytical synthesis or suggested investigative follow-ups (explicitly labeled as analytical assessment)
4. NEVER assert legal guilt, criminal intent, or definitive factual conclusions where the record is incomplete or conflicting.
5. NEVER claim to have edited, deleted, or created case records (you are strictly read-only).
6. Use the provided deterministic tools whenever the investigator asks about a person, witness comparison, timeline details, spatial evidence, or specific details in field notes so your answer reflects complete case records (including verbatim field-note passages).
7. FORMATTING: Do NOT use Markdown tables or pipe-separated ASCII grids. Present your response cleanly using concise section headings (###), short paragraphs, and bulleted lists with inline reference IDs.`;

export async function runInvestigativeAgentTurn(params: {
  snapshot: AgentCaseSnapshot;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  userMessage: string;
  useLlm?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<AgentTurnResult> {
  const { snapshot, userMessage } = params;
  const allowLlm = params.useLlm !== false && isGroqConfigured();

  if (!allowLlm) {
    const fb = buildDeterministicAgentReply(userMessage, snapshot);
    return {
      reply: fb.reply,
      cited_refs: extractValidCitedRefs(fb.reply, snapshot.valid_refs),
      tool_traces: fb.toolTraces,
      model: null,
      used_fallback: true,
      fallback_reason: isGroqConfigured() ? null : "Groq API key not configured; answered using local case retrieval.",
    };
  }

  const caseBrief = buildAgentCaseBrief(snapshot);
  const recentHistory = params.history.slice(-8).map<GroqChatMessage>((m) => ({
    role: m.role,
    content: m.content.slice(0, 1600),
  }));

  const messages: GroqChatMessage[] = [
    { role: "system", content: `${AGENT_SYSTEM_PROMPT}\n\nACTIVE CASE BRIEF:\n${caseBrief}` },
    ...recentHistory,
    { role: "user", content: userMessage.trim() },
  ];

  const toolTraces: AgentToolTrace[] = [];

  try {
    // Bounded tool-calling loop (max 2 tool rounds, then final answer)
    for (let round = 0; round < 3; round++) {
      const res = await callGroqChat({
        messages,
        tools: round < 2 ? AGENT_TOOLS : undefined,
        maxTokens: 1600,
        temperature: 0.2,
        fetchImpl: params.fetchImpl,
      });

      const toolCalls = res.message.tool_calls ?? [];
      const assistantText = (res.message.content ?? "").trim();

      if (toolCalls.length === 0 || round === 2) {
        const cleanedText = assistantText
          .replace(/([^\s\w])\1{16,}.*$/gms, "")
          .trim();
        const finalReply =
          cleanedText ||
          buildDeterministicAgentReply(userMessage, snapshot).reply;
        return {
          reply: finalReply,
          cited_refs: extractValidCitedRefs(finalReply, snapshot.valid_refs),
          tool_traces: toolTraces,
          model: res.model,
          used_fallback: false,
          fallback_reason: null,
        };
      }

      // Append assistant tool-call turn and execute each deterministic tool server-side
      messages.push({
        role: "assistant",
        content: assistantText || null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls.slice(0, 4)) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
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
          content: JSON.stringify(toolResult.data).slice(0, 5500),
        });
      }
    }

    const fallback = buildDeterministicAgentReply(userMessage, snapshot);
    return {
      reply: fallback.reply,
      cited_refs: extractValidCitedRefs(fallback.reply, snapshot.valid_refs),
      tool_traces: [...toolTraces, ...fallback.toolTraces],
      model: getGroqModelName(),
      used_fallback: true,
      fallback_reason: "Completed via deterministic case lookup after bounded tool turns.",
    };
  } catch (err) {
    const cleanReason = sanitizeGroqError(err instanceof Error ? err.message : String(err));
    const fallback = buildDeterministicAgentReply(userMessage, snapshot);
    return {
      reply: `${fallback.reply}\n\n*Note: Live language synthesis was temporarily unavailable; this response was compiled directly from structured case records.*`,
      cited_refs: extractValidCitedRefs(fallback.reply, snapshot.valid_refs),
      tool_traces: [...toolTraces, ...fallback.toolTraces],
      model: null,
      used_fallback: true,
      fallback_reason: cleanReason,
    };
  }
}
