/**
 * Pure deterministic forensic logic implementing:
 * - Module 1 Tier A Rules (A1–A8) + deterministic temporal overlap checks
 * - Module 4 Deterministic Timeline Normalizer & Reconstructor (strictly from active confirmed context)
 * - Module 5 Deterministic Offline Context Candidate Extractor (verbatim source_excerpt grounded)
 *
 * Zero LLM dependency, zero side effects, fully unit-testable via node:test.
 */

export const CONTEXT_CATEGORIES = [
  "witness_statement",
  "observation",
  "temporal_information",
  "spatial_reference",
  "physical_evidence_note",
  "access_and_entry",
  "uncertainty",
  "procedural_action",
] as const;

export type ContextCategory = (typeof CONTEXT_CATEGORIES)[number];

export interface TierAFlag {
  flag_id: string;
  rule: "A1" | "A2" | "A3" | "A4" | "A5" | "A6" | "A7" | "A8" | "T-CONFLICT";
  severity: "high" | "medium" | "low";
  title: string;
  summary: string;
  evidence_refs: string[];
  clarification_required: string;
}

export interface TierACaseInput {
  photos: Array<{ photo_id: string; ref: string; room: string | null }>;
  detections: Array<{
    ref: string;
    photo_id: string;
    label: string;
    disposition: "confirmed" | "unreviewed" | "dismissed";
    dismissal_reason?: string | null;
  }>;
  evidence: Array<{
    ref: string;
    label: string;
    photo_refs: string[];
    source_det_ref: string | null;
  }>;
  notes: Array<{ ref: string; note_type: string; text: string }>;
  timeline: Array<{
    ref: string;
    time_label: string;
    precision: string;
    description: string;
    source_ref?: string | null;
    attribution?: string | null;
    start_minutes?: number | null;
    end_minutes?: number | null;
  }>;
  confirmed_positions: Array<{
    position_revision_id: string;
    evidence_id: string;
    photo_id: string;
    off_plane_flag: boolean;
    is_current: boolean;
  }>;
}

const PHYSICAL_KEYWORDS = [
  "knife",
  "blade",
  "wallet",
  "stain",
  "bloodstain",
  "casing",
  "glove",
  "phone",
  "footprint",
  "shoe",
  "bottle",
  "crowbar",
  "hammer",
  "lock",
  "glass",
];

const ROOM_KEYWORDS = [
  "study",
  "bedroom",
  "kitchen",
  "living room",
  "hallway",
  "corridor",
  "balcony",
  "bathroom",
  "garage",
  "foyer",
];

function extractClockTimes(text: string): string[] {
  const matches = text.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g) ?? [];
  return Array.from(new Set(matches.map((m) => (m.length === 4 ? `0${m}` : m))));
}

/**
 * Execute Module 1 deterministic Tier A rules A1–A8 + temporal conflict checks.
 */
export function runDeterministicTierA(input: TierACaseInput): TierAFlag[] {
  const flags: TierAFlag[] = [];
  let seq = 1;
  const push = (
    rule: TierAFlag["rule"],
    severity: TierAFlag["severity"],
    title: string,
    summary: string,
    evidence_refs: string[],
    clarification_required: string
  ) => {
    flags.push({
      flag_id: `DET-${String(seq++).padStart(2, "0")}`,
      rule,
      severity,
      title,
      summary,
      evidence_refs,
      clarification_required,
    });
  };

  // A1: Unreviewed candidate detections
  for (const det of input.detections) {
    if (det.disposition === "unreviewed") {
      push(
        "A1",
        "medium",
        `Unreviewed Machine Detection (${det.ref})`,
        `Candidate detection ${det.ref} ("${det.label}") on ${det.photo_id} remains unreviewed. Unreviewed predictions cannot be promoted or included in confirmed findings.`,
        [det.ref, `photo.${det.photo_id}`],
        "Investigator must inspect the original plate and either confirm or dismiss this candidate with a recorded reason."
      );
    }
  }

  // A2: Dismissed detection missing dismissal reason
  for (const det of input.detections) {
    if (det.disposition === "dismissed" && !(det.dismissal_reason && det.dismissal_reason.trim().length > 0)) {
      push(
        "A2",
        "high",
        `Dismissed Detection Missing Audit Reason (${det.ref})`,
        `Candidate detection ${det.ref} ("${det.label}") is marked dismissed without a mandatory non-empty dismissal rationale.`,
        [det.ref, `photo.${det.photo_id}`],
        "Record a non-empty forensic rationale documenting why this candidate was dismissed."
      );
    }
  }

  // A3: Note mentions physical evidence class absent from detections and confirmed evidence
  const knownObjectsText = [
    ...input.detections.map((d) => d.label.toLowerCase()),
    ...input.evidence.map((e) => e.label.toLowerCase()),
  ].join(" ");
  for (const note of input.notes) {
    const lower = note.text.toLowerCase();
    for (const kw of PHYSICAL_KEYWORDS) {
      if (new RegExp(`\\b${kw}\\b`, "i").test(lower) && !knownObjectsText.includes(kw)) {
        // Skip generic "lock" when referring purely to doorway status unless paired with tamper/broken
        if (kw === "lock" && !lower.includes("tamper") && !lower.includes("broken") && !lower.includes("cylinder")) {
          continue;
        }
        push(
          "A3",
          "medium",
          `Unindexed Physical Item Mentioned in ${note.ref}`,
          `Field note ${note.ref} references "${kw}", which does not correspond to any recorded visual detection or confirmed evidence record.`,
          [note.ref],
          `Verify whether "${kw}" requires manual evidence cataloging or photographic documentation.`
        );
        break; // At most one A3 per note for clarity
      }
    }
  }

  // A4: Note contains explicit HH:MM time absent from timeline
  const timelineAllText = input.timeline.map((t) => `${t.time_label} ${t.description}`).join(" ");
  const timelineTimes = new Set(extractClockTimes(timelineAllText));
  for (const note of input.notes) {
    const noteTimes = extractClockTimes(note.text);
    const missing = noteTimes.filter((t) => !timelineTimes.has(t));
    if (missing.length > 0) {
      push(
        "A4",
        "medium",
        `Timestamp in ${note.ref} Absent from Reconstructed Timeline`,
        `Note ${note.ref} cites explicit clock time(s) (${missing.join(", ")}) not represented in the active confirmed timeline.`,
        [note.ref],
        "Extract and confirm the temporal record from this note, then regenerate the deterministic timeline."
      );
    }
  }

  // A5: Mapped evidence position missing photo_ref on evidence record
  const evByRef = new Map(input.evidence.map((e) => [e.ref, e]));
  for (const pos of input.confirmed_positions) {
    if (!pos.is_current || pos.off_plane_flag) continue;
    const ev = evByRef.get(pos.evidence_id);
    if (ev && ev.photo_refs.length === 0) {
      push(
        "A5",
        "high",
        `Mapped Evidence Missing Linked Photograph (${ev.ref})`,
        `Confirmed spatial position ${pos.position_revision_id} maps ${ev.ref} ("${ev.label}"), but the evidence record lacks a linked photograph reference.`,
        [ev.ref, pos.position_revision_id],
        "Link the governing scene photograph to this evidence record to preserve photographic provenance."
      );
    }
  }

  // A6: Timeline entry missing cited source
  for (const t of input.timeline) {
    if (!t.source_ref && !t.attribution) {
      push(
        "A6",
        "medium",
        `Timeline Entry Missing Source Attribution (${t.ref})`,
        `Timeline entry ${t.ref} ("${t.time_label}") has no linked note or witness attribution.`,
        [t.ref],
        "Link a confirmed source record or witness attribution to establish provenance."
      );
    }
  }

  // Note: Unphotographed background room mentions (legacy A7) are intentionally NOT flagged
  // as investigative contradictions because notes routinely reference adjacent corridors/hospitals/lobbies.

  // A8: Confirmed evidence item missing current 2D map coordinates
  const mappedEvIds = new Set(
    input.confirmed_positions.filter((p) => p.is_current).map((p) => p.evidence_id)
  );
  for (const ev of input.evidence) {
    if (!mappedEvIds.has(ev.ref)) {
      push(
        "A8",
        "medium",
        `Confirmed Evidence Unmapped on 2D Floorplan (${ev.ref})`,
        `Confirmed exhibit ${ev.ref} ("${ev.label}") does not yet have a current confirmed planar coordinate or off-plane designation.`,
        [ev.ref, ...ev.photo_refs],
        "Project this exhibit onto a calibrated plane in the Spatial Map workspace, or explicitly mark it off-plane with a reason."
      );
    }
  }

  // Deterministic temporal overlap check across attributed timeline statements
  const timed = input.timeline.filter(
    (t) => typeof t.start_minutes === "number" && Number.isFinite(t.start_minutes)
  );
  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length; j++) {
      const a = timed[i];
      const b = timed[j];
      const aStart = a.start_minutes!;
      const aEnd = a.end_minutes ?? aStart;
      const bStart = b.start_minutes!;
      const bEnd = b.end_minutes ?? bStart;
      const overlaps = aStart <= bEnd && bStart <= aEnd;
      if (!overlaps) continue;

      const textA = a.description.toLowerCase();
      const textB = b.description.toLowerCase();
      const negA = /\b(no movement|locked|empty|unoccupied|quiet|closed)\b/.test(textA);
      const posB = /\b(moving|movement|inside|open|opened|entered|activity|person|individual)\b/.test(textB);
      const negB = /\b(no movement|locked|empty|unoccupied|quiet|closed)\b/.test(textB);
      const posA = /\b(moving|movement|inside|open|opened|entered|activity|person|individual)\b/.test(textA);

      if ((negA && posB) || (negB && posA)) {
        const refs = [a.ref, b.ref];
        if (a.source_ref) refs.push(a.source_ref);
        if (b.source_ref) refs.push(b.source_ref);
        push(
          "T-CONFLICT",
          "high",
          `Overlapping Incompatible Temporal Accounts (${a.ref} vs. ${b.ref})`,
          `${a.ref} (${a.time_label}) and ${b.ref} (${b.time_label}) overlap within the same incident window while reporting opposite occupancy/activity states.`,
          Array.from(new Set(refs)),
          "Cross-check witness vantage points, clock synchronization offsets, and physical access logs before reconciling."
        );
      }
    }
  }

  return flags;
}

// ---------------------------------------------------------------------------
// Module 4: Deterministic Timeline Normalizer & Reconstructor
// ---------------------------------------------------------------------------

export interface TimelineReconstructedEvent {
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
}

export function parseTimeExpression(text: string): {
  time_label: string;
  precision: TimelineReconstructedEvent["precision"];
  start_minutes: number | null;
  end_minutes: number | null;
  is_unresolved_window: boolean;
} {
  // Check explicit interval: "between 21:10 and 21:20" or "21:10-21:20" or "21:10 - 21:20"
  const intervalMatch = text.match(
    /(?:(\d{4}-\d{2}-\d{2})\s+)?\b([01]?\d|2[0-3]):([0-5]\d)\s*(?:-|–|to|and)\s*([01]?\d|2[0-3]):([0-5]\d)\b/i
  );
  if (intervalMatch) {
    const datePart = intervalMatch[1] ? `${intervalMatch[1]} ` : "";
    const h1 = Number(intervalMatch[2]);
    const m1 = Number(intervalMatch[3]);
    const h2 = Number(intervalMatch[4]);
    const m2 = Number(intervalMatch[5]);
    const t1 = `${String(h1).padStart(2, "0")}:${String(m1).padStart(2, "0")}`;
    const t2 = `${String(h2).padStart(2, "0")}:${String(m2).padStart(2, "0")}`;
    return {
      time_label: `${datePart}${t1} – ${t2}`,
      precision: "interval",
      start_minutes: h1 * 60 + m1,
      end_minutes: h2 * 60 + m2,
      is_unresolved_window: false,
    };
  }

  // Explicit single clock timestamp
  const exactMatch = text.match(/(?:(\d{4}-\d{2}-\d{2})[T\s]+)?\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (exactMatch) {
    const datePart = exactMatch[1] ? `${exactMatch[1]} ` : "";
    const h = Number(exactMatch[2]);
    const m = Number(exactMatch[3]);
    const isApprox = /\b(approx|approximately|around|about|circa|~)\b/i.test(text);
    return {
      time_label: `${isApprox ? "Approx. " : ""}${datePart}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
      precision: isApprox ? "approximate" : "exact",
      start_minutes: h * 60 + m,
      end_minutes: h * 60 + m,
      is_unresolved_window: false,
    };
  }

  // Relative offset expression
  const relMatch = text.match(/\b(about\s+\d+\s+minutes?\s+(?:later|earlier|after|before)|shortly\s+(?:after|before))\b/i);
  if (relMatch) {
    return {
      time_label: relMatch[1].charAt(0).toUpperCase() + relMatch[1].slice(1),
      precision: "relative",
      start_minutes: null,
      end_minutes: null,
      is_unresolved_window: /\b(unknown|unverified|uncertain|unresolved)\b/i.test(text),
    };
  }

  return {
    time_label: "Time Unresolved",
    precision: "unknown",
    start_minutes: null,
    end_minutes: null,
    is_unresolved_window: true,
  };
}

/**
 * Strictly reconstruct timeline events from ACTIVE CONFIRMED context records only.
 * Never reads pending, rejected, or stale extraction candidates (authority firewall).
 */
export function reconstructTimelineFromContext(
  confirmedContext: Array<{
    context_id: string;
    category: string;
    content: string;
    source_ref: string;
    source_excerpt?: string;
    attribution: string;
    status: "active" | "withdrawn" | "stale";
    temporal_expression?: string | null;
    temporal_precision?: "exact" | "approximate" | "interval" | "relative" | "unknown";
    is_timeline_event?: boolean;
    event_time_role?: "occurrence" | "interview" | "documentation" | "reference_to_earlier_event" | null;
  }>
): {
  events: TimelineReconstructedEvent[];
  overlapping_pairs: Array<[string, string]>;
} {
  const active = confirmedContext.filter((c) => c.status === "active");
  const eligible = active.filter((c) => {
    if (c.is_timeline_event === true) return true;
    if (c.is_timeline_event === false) return false;
    return (
      c.category === "temporal_information" ||
      c.category === "witness_statement" ||
      c.category === "procedural_action" ||
      /\b([01]?\d|2[0-3]):[0-5]\d\b/.test(`${c.temporal_expression ?? ""} ${c.content}`) ||
      /\b(minutes?\s+later|shortly\s+(?:after|before)|unknown|unresolved)\b/i.test(c.content)
    );
  });

  const precisionTie: Record<string, string> = {
    exact: "0",
    interval: "1",
    approximate: "2",
    relative: "3",
    unknown: "4",
  };

  const parsed = eligible.map((c) => {
    const expr = parseTimeExpression(c.temporal_expression ? `${c.temporal_expression} ${c.content}` : c.content);
    if (c.temporal_precision === "approximate" && expr.precision === "exact") {
      expr.precision = "approximate";
      if (!expr.time_label.startsWith("Approx.")) {
        expr.time_label = `Approx. ${expr.time_label}`;
      }
    }
    // TRUE chronological ordering: ALL events with numeric start_minutes (exact, approximate, AND interval)
    // share bucket "0" so Approx. 20:50 sorts naturally between 20:45 and 21:04!
    const bucket =
      expr.start_minutes !== null
        ? "0"
        : expr.precision === "relative"
          ? "1"
          : "2";
    const minStr = expr.start_minutes !== null ? String(expr.start_minutes).padStart(5, "0") : "99999";
    return {
      ...expr,
      sort_key: `${bucket}_${minStr}_${precisionTie[expr.precision] ?? "4"}_${c.context_id}`,
      description: c.content,
      source_ref: c.source_ref,
      attribution: c.attribution,
      context_id: c.context_id,
    };
  });

  parsed.sort((a, b) => a.sort_key.localeCompare(b.sort_key));

  const events: TimelineReconstructedEvent[] = parsed.map((item, idx) => ({
    ref: `timeline.T${idx + 1}`,
    ...item,
  }));

  const overlapping_pairs: Array<[string, string]> = [];
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < events.length; j++) {
      const a = events[i];
      const b = events[j];
      if (a.start_minutes === null || b.start_minutes === null) continue;
      const aEnd = a.end_minutes ?? a.start_minutes;
      const bEnd = b.end_minutes ?? b.start_minutes;
      if (a.start_minutes <= bEnd && b.start_minutes <= aEnd) {
        overlapping_pairs.push([a.ref, b.ref]);
      }
    }
  }

  return { events, overlapping_pairs };
}

// ---------------------------------------------------------------------------
// Module 5: Deterministic Verbatim-Grounded Candidate Extractor (Offline)
// ---------------------------------------------------------------------------

export interface ExtractedCandidateDraft {
  category: ContextCategory;
  content: string;
  source_excerpt: string;
  attribution: string;
  temporal_expression: string | null;
}

/**
 * Splits an investigator note into grounded extraction candidates where every
 * source_excerpt is guaranteed to exist verbatim inside the note text.
 * Candidates always begin as 'pending' and require explicit human approval.
 */
export function extractGroundedCandidatesFromNote(
  noteText: string,
  noteType: string,
  author: string
): ExtractedCandidateDraft[] {
  const sentences = noteText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

  if (sentences.length === 0 && noteText.trim().length > 0) {
    sentences.push(noteText.trim());
  }

  const out: ExtractedCandidateDraft[] = [];
  for (const sentence of sentences) {
    const lower = sentence.toLowerCase();
    const witnessMatch = sentence.match(/\b(Witness\s+[A-Z0-9]+|Officer\s+[A-Z][a-z]+|Neighbor|Security\s+Guard)\b/i);
    const attribution = witnessMatch ? witnessMatch[1] : author;
    const parsedTime = parseTimeExpression(sentence);
    const temporal_expression = parsedTime.precision !== "unknown" ? parsedTime.time_label : null;

    let category: ContextCategory = "observation";
    if (/\b(unknown|uncertain|unconfirmed|requires|serology|suspected|unresolved|pending)\b/i.test(lower)) {
      category = "uncertainty";
    } else if (noteType === "witness_statement" || /\b(witness|stated|reported|heard|saw|observed)\b/i.test(lower)) {
      category = "witness_statement";
    } else if (/\b(secured|swabbed|collected|logged|dispatched|photographed|calibrated)\b/i.test(lower)) {
      category = "procedural_action";
    } else if (/\b(doorway|locked|entry|window|forced|tamper|latch|access)\b/i.test(lower)) {
      category = "access_and_entry";
    } else if (/\b(near|beside|meters|floor|desk|wall|northeast|corner)\b/i.test(lower)) {
      category = "spatial_reference";
    } else if (temporal_expression) {
      category = "temporal_information";
    }

    out.push({
      category,
      content: sentence,
      source_excerpt: sentence,
      attribution,
      temporal_expression,
    });
  }
  return out;
}
