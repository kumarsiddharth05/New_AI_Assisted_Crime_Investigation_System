/**
 * Coordinated Case Context Extraction & Unified Timeline Architecture.
 *
 * Combines:
 *   A) Full-document deterministic NLP preprocessing (section parsing, abbreviation-safe
 *      sentence splitting, temporal expression inventory, person/alias & speaker signals)
 *   B) Holistic LLM semantic extraction (Groq GPT-OSS 120B) with coreference resolution
 *      and structured entity/statement/event/uncertainty capture
 *   C) Deterministic refinement & validation (schema, verbatim grounding, temporal precision
 *      preservation, markdown hygiene, attribution safeguards, duplicate elimination while
 *      strictly preserving competing witness contradictions)
 *   D) Coverage verification & bounded targeted recovery against the NLP inventory
 *   E) Unified chronological timeline projection (true chronological sorting across exact,
 *      approximate, and interval events, with explicit event_time_role separation)
 */

import { callGroqJson, getGroqModelName, isGroqConfigured } from "./groq.ts";
import type { ContextCategory, TimelineReconstructedEvent } from "./analysis.ts";

// ---------------------------------------------------------------------------
// Unified Extraction & Case Information Types
// ---------------------------------------------------------------------------

export type ExtractedRecordCategory =
  | ContextCategory
  | "case_information"
  | "person_profile";

export type VerificationStatus =
  | "auto_extracted"
  | "investigator_reviewed"
  | "corroborated";

export type SourceKind =
  | "direct_observation"
  | "witness_account"
  | "procedural_log"
  | "physical_evidence"
  | "spatial_note"
  | "case_background"
  | "uncertainty_note";

export type EventTimeRole =
  | "occurrence"
  | "interview"
  | "documentation"
  | "reference_to_earlier_event"
  | null;

export interface DocumentSection {
  index: number;
  heading: string | null;
  body: string;
  start_offset: number;
  end_offset: number;
}

export interface TemporalMention {
  raw: string;
  normalized_label: string;
  precision: "exact" | "approximate" | "interval" | "relative";
  start_minutes: number | null;
  end_minutes: number | null;
  section_heading: string | null;
  sentence: string;
  offset: number;
}

export interface DocumentNlpInventory {
  sections: DocumentSection[];
  sentences: Array<{ text: string; section_heading: string | null; offset: number }>;
  people_mentions: Array<{ canonical_name: string; surface_forms: string[]; count: number }>;
  temporal_mentions: TemporalMention[];
  location_mentions: string[];
  has_witness_cues: boolean;
  has_uncertainty_cues: boolean;
  word_count: number;
}

export interface ExtractedPersonEntity {
  canonical_name: string;
  aliases: string[];
  role: string;
  attributes: string[];
  source_excerpt: string;
}

export interface ExtractedContextItem {
  category: ContextCategory;
  content: string;
  source_excerpt: string;
  attribution: string;
  source_kind: SourceKind;
  verification_status: VerificationStatus;
  section_heading: string | null;
  entity_names: string[];
  is_timeline_event: boolean;
  event_time_role: EventTimeRole;
  temporal_expression: string | null;
  temporal_precision: "exact" | "approximate" | "interval" | "relative" | "unknown";
  start_minutes: number | null;
  end_minutes: number | null;
  relative_order_hint: string | null;
  needs_review: boolean;
  review_flag_reason: string | null;
}

export interface ExtractionCoverageReport {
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

export interface CoordinatedExtractionResult {
  engine: string;
  model: string | null;
  entities: ExtractedPersonEntity[];
  records: ExtractedContextItem[];
  coverage: ExtractionCoverageReport;
  nlp_inventory: DocumentNlpInventory;
  fallback_reason: string | null;
}

// ---------------------------------------------------------------------------
// Stage A: Document Understanding & Deterministic NLP Preprocessing
// ---------------------------------------------------------------------------

const PROTECTED_ABBREVIATIONS = [
  "Mr",
  "Mrs",
  "Ms",
  "Mx",
  "Dr",
  "Prof",
  "Det",
  "Sgt",
  "Lt",
  "Capt",
  "Cpl",
  "Ofc",
  "Insp",
  "Supt",
  "Inv",
  "St",
  "Ave",
  "Blvd",
  "Rd",
  "Apt",
  "No",
  "Ref",
  "Fig",
  "Approx",
  "Est",
  "Ca",
  "Vs",
  "Jr",
  "Sr",
  "Inc",
  "Ltd",
  "Dept",
  "Gov",
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Sept",
  "Oct",
  "Nov",
  "Dec",
  "e.g",
  "i.e",
  "a.m",
  "p.m",
];

const APPROX_QUALIFIER_RE =
  /\b(approx\.?|approximately|around|about|roughly|circa|estimated|est\.?|shortly\s+(?:after|before)|just\s+(?:after|before)|near(?:ly)?|~)\b/i;

const WITNESS_CUE_RE =
  /\b(stated|reported|recalled|claimed|told\s+(?:investigators|officers|detectives|me|us)|according\s+to|testified|described\s+(?:seeing|hearing)|said\s+(?:he|she|they|that)|confirmed\s+to\s+officers|witness\s+account|interview(?:ed)?\s+with)\b/i;

const UNCERTAINTY_CUE_RE =
  /\b(uncertain|unclear|unconfirmed|unknown|unresolved|cannot\s+be\s+confirmed|could\s+not\s+(?:confirm|verify|determine|establish)|remains\s+unclear|pending\s+(?:lab|serology|forensic|verification|toxicology|review)|possible|suspected|appears\s+to\s+be|unverified|unable\s+to\s+determine|no\s+independent\s+corroboration|discrepancy\s+remains)\b/i;

const NON_PERSON_TITLE_WORDS = new Set([
  "Harbor",
  "Room",
  "North",
  "South",
  "East",
  "West",
  "Scene",
  "Case",
  "Unit",
  "Pier",
  "Floor",
  "Door",
  "Window",
  "Hallway",
  "Corridor",
  "Entry",
  "Exit",
  "Evidence",
  "Witness",
  "Accounts",
  "Account",
  "Observations",
  "Observation",
  "Timeline",
  "Chronology",
  "Summary",
  "Notes",
  "Note",
  "Field",
  "Arrival",
  "Initial",
  "Physical",
  "Spatial",
  "Uncertainties",
  "Limitations",
  "Procedural",
  "Actions",
  "Background",
  "General",
  "Information",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
  "Approx",
  "Approximately",
  "Police",
  "Department",
  "Hospital",
  "Medical",
  "Security",
  "Dispatch",
  "Paramedics",
  "Emergency",
  "Investigator",
  "Investigators",
  "Officers",
  "The",
  "This",
  "That",
  "These",
  "Both",
  "Upon",
  "During",
  "After",
  "Before",
  "Around",
  "Between",
  "At",
  "In",
  "On",
  "No",
  "Yes",
]);

/**
 * Splits a block of prose into sentences without breaking at titles,
 * abbreviations (Mr., Dr., Det., Approx., a.m., p.m.), decimals, or initials.
 */
export function splitSentencesSafe(text: string): string[] {
  if (!text.trim()) return [];
  const SENTINEL = "\uE000";
  let masked = text;

  // Protect abbreviations followed by period (case-insensitive).
  // Handle a.m./p.m. specially: protect internal dot always, protect trailing dot ONLY when NOT ending a sentence before a capitalized word.
  const abbrWithoutMeridiem = PROTECTED_ABBREVIATIONS.filter((a) => a !== "a.m" && a !== "p.m");
  const abbrPattern = new RegExp(
    `\\b(${abbrWithoutMeridiem.map((a) => a.replace(/\./g, "\\.")).join("|")})\\.`,
    "gi"
  );
  masked = masked.replace(abbrPattern, (m) => m.replace(/\./g, SENTINEL));
  masked = masked.replace(/\b([ap])\.(m)\.(?=\s+[A-Z])/gi, `$1${SENTINEL}$2.`);
  masked = masked.replace(/\b([ap])\.(m)\.(?!\s+[A-Z])/gi, `$1${SENTINEL}$2${SENTINEL}`);

  // Protect single-letter middle initials like "M. Alvarez" or "J. R. Smith"
  masked = masked.replace(/\b([A-Z])\.(?=\s+[A-Z])/g, `$1${SENTINEL}`);

  // Protect decimals / measurements (e.g., 2.45 m, 1.5)
  masked = masked.replace(/(\d)\.(\d)/g, `$1${SENTINEL}$2`);

  // Protect numbered list markers like "1. " at start of line
  masked = masked.replace(/(^|\n)(\s*\d+)\.(?=\s)/g, `$1$2${SENTINEL}`);

  // Split on sentence-ending punctuation followed by whitespace + uppercase/quote/digit, or blank lines
  const rawParts = masked
    .split(/(?:(?<=[.!?])\s+(?=[A-Z0-9"“‘(\[])|\n{2,})/)
    .map((s) => s.replaceAll(SENTINEL, ".").replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 0);

  return rawParts;
}

/**
 * Strips markdown heading syntax (`#`, `##`, `**Heading**`) for clean display/classification
 * and detects whether a line is purely a structural heading.
 */
export function isPureMarkdownHeading(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (/^#{1,6}\s+\S+/.test(t)) return true;
  if (/^\*\*[^*]{2,80}\*\*:?$/.test(t)) return true;
  if (/^[A-Z][A-Z0-9\s&/\-–—]{3,60}:?$/.test(t) && !/[.!?]$/.test(t)) return true;
  return false;
}

export function cleanHeadingLabel(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s+/, "")
    .replace(/^\*\*|\*\*$/g, "")
    .replace(/:$/, "")
    .trim();
}

/**
 * Converts a 12-hour or 24-hour clock token into minutes since midnight [0..1439]
 * and canonical HH:MM display string.
 */
function toMinutesAndClock(hourRaw: number, minRaw: number, meridiem?: string | null): { minutes: number; clock: string } | null {
  if (!Number.isInteger(hourRaw) || !Number.isInteger(minRaw) || minRaw < 0 || minRaw > 59) return null;
  let h = hourRaw;
  if (meridiem) {
    const mer = meridiem.replace(/\./g, "").toLowerCase();
    if (h < 1 || h > 12) return null;
    if (mer === "pm" && h !== 12) h += 12;
    if (mer === "am" && h === 12) h = 0;
  } else {
    if (h < 0 || h > 23) return null;
  }
  return {
    minutes: h * 60 + minRaw,
    clock: `${String(h).padStart(2, "0")}:${String(minRaw).padStart(2, "0")}`,
  };
}

/**
 * Parses a temporal phrase (plus optional surrounding source excerpt) while strictly
 * preserving approximate qualifiers and interval bounds.
 */
export function parseRichTimeExpression(
  timeExpr: string | null | undefined,
  surroundingText = ""
): {
  time_label: string;
  precision: "exact" | "approximate" | "interval" | "relative" | "unknown";
  start_minutes: number | null;
  end_minutes: number | null;
  is_unresolved_window: boolean;
} {
  const primary = (timeExpr ?? "").trim();
  const combined = `${primary} ${surroundingText}`.trim();
  const target = primary || surroundingText;

  // 1. Explicit interval: "between 21:10 and 21:25", "21:10–21:25", "9:10 PM to 9:25 PM"
  const intervalRe =
    /(?:(\d{4}-\d{2}-\d{2})\s+)?(?:between\s+|from\s+)?\b(\d{1,2}):([0-5]\d)\s*(a\.?m\.?|p\.?m\.?)?\s*(?:-|–|—|to|and)\s*(\d{1,2}):([0-5]\d)\s*(a\.?m\.?|p\.?m\.?)?\b/i;
  const ivMatch = target.match(intervalRe) ?? (primary ? null : combined.match(intervalRe));
  if (ivMatch) {
    const datePart = ivMatch[1] ? `${ivMatch[1]} ` : "";
    const m1 = ivMatch[4] || ivMatch[7] || null;
    const m2 = ivMatch[7] || ivMatch[4] || null;
    const t1 = toMinutesAndClock(Number(ivMatch[2]), Number(ivMatch[3]), m1);
    const t2 = toMinutesAndClock(Number(ivMatch[5]), Number(ivMatch[6]), m2);
    if (t1 && t2) {
      return {
        time_label: `${datePart}${t1.clock} – ${t2.clock}`,
        precision: "interval",
        start_minutes: t1.minutes,
        end_minutes: t2.minutes >= t1.minutes ? t2.minutes : t2.minutes + 1440,
        is_unresolved_window: /\b(unknown|unverified|uncertain|unresolved|approx|around|roughly)\b/i.test(combined),
      };
    }
  }

  // 2. Single explicit clock timestamp (24h or 12h), checking BOTH primary and surrounding excerpt for approx qualifiers!
  const singleRe =
    /(?:(\d{4}-\d{2}-\d{2})[T\s]+)?\b(\d{1,2}):([0-5]\d)\s*(a\.?m\.?|p\.?m\.?|hrs?|hours?)?\b/i;
  const sMatch = target.match(singleRe) ?? (primary ? null : combined.match(singleRe));
  if (sMatch) {
    const datePart = sMatch[1] ? `${sMatch[1]} ` : "";
    const mer = sMatch[4] && /[ap]/i.test(sMatch[4]) ? sMatch[4] : null;
    const parsed = toMinutesAndClock(Number(sMatch[2]), Number(sMatch[3]), mer);
    if (parsed) {
      // Check immediate prefix before the clock time in surrounding text too!
      const matchIdx = target.indexOf(sMatch[0]);
      const localWindow =
        matchIdx >= 0
          ? target.slice(Math.max(0, matchIdx - 28), Math.min(target.length, matchIdx + sMatch[0].length + 18))
          : target;
      let isApprox = APPROX_QUALIFIER_RE.test(localWindow) || APPROX_QUALIFIER_RE.test(primary);
      if (!isApprox && surroundingText) {
        const idxInSurr = surroundingText.indexOf(sMatch[0]);
        if (idxInSurr >= 0) {
          const surrWin = surroundingText.slice(
            Math.max(0, idxInSurr - 28),
            Math.min(surroundingText.length, idxInSurr + sMatch[0].length + 18)
          );
          isApprox = APPROX_QUALIFIER_RE.test(surrWin);
        }
      }
      return {
        time_label: `${isApprox ? "Approx. " : ""}${datePart}${parsed.clock}`,
        precision: isApprox ? "approximate" : "exact",
        start_minutes: parsed.minutes,
        end_minutes: parsed.minutes,
        is_unresolved_window: false,
      };
    }
  }

  // 3. Relative expression ("about 10 minutes later", "shortly after arrival", "earlier that evening")
  const relRe =
    /\b((?:about|approx\.?|approximately|roughly)?\s*\d+\s+(?:seconds?|minutes?|mins?|hours?|hrs?)\s+(?:later|earlier|after|before)|shortly\s+(?:after|before)\b[^,.;]{0,36}|prior\s+to\s+[^,.;]{3,36}|earlier\s+that\s+(?:evening|night|day|morning|afternoon)|later\s+that\s+(?:evening|night|day)|before\s+(?:officers|police|paramedics|investigators)\s+arrived|after\s+(?:the\s+)?(?:altercation|incident|argument|call))\b/i;
  const relMatch = target.match(relRe);
  if (relMatch) {
    const cleaned = relMatch[1].trim();
    return {
      time_label: cleaned.charAt(0).toUpperCase() + cleaned.slice(1),
      precision: "relative",
      start_minutes: null,
      end_minutes: null,
      is_unresolved_window: UNCERTAINTY_CUE_RE.test(combined),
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
 * Full-document NLP preprocessor: parses sections, abbreviation-safe sentences,
 * explicit temporal mentions, named people/aliases, and structural cues.
 */
export function analyzeNoteDocument(noteText: string): DocumentNlpInventory {
  const sections: DocumentSection[] = [];
  const lines = noteText.split(/\r?\n/);

  let currentHeading: string | null = null;
  let currentLines: string[] = [];
  let sectionStart = 0;
  let cursor = 0;

  const flushSection = (endOffset: number) => {
    const body = currentLines.join("\n").trim();
    if (body.length > 0) {
      sections.push({
        index: sections.length,
        heading: currentHeading,
        body,
        start_offset: sectionStart,
        end_offset: endOffset,
      });
    }
    currentLines = [];
  };

  for (const line of lines) {
    const lineLen = line.length + 1;
    if (isPureMarkdownHeading(line)) {
      flushSection(cursor);
      currentHeading = cleanHeadingLabel(line);
      sectionStart = cursor + lineLen;
    } else {
      if (currentLines.length === 0 && line.trim().length > 0) {
        sectionStart = cursor;
      }
      currentLines.push(line);
    }
    cursor += lineLen;
  }
  flushSection(noteText.length);

  // Extract sentences with section context and original offsets
  const sentences: Array<{ text: string; section_heading: string | null; offset: number }> = [];
  for (const sec of sections) {
    // Handle bullet lists line-by-line while keeping prose paragraphs intact
    const blocks = sec.body.split(/\n+/);
    let searchFrom = sec.start_offset;
    for (const block of blocks) {
      const cleanedBlock = block.replace(/^\s*[-*•]\s+/, "").trim();
      if (!cleanedBlock || isPureMarkdownHeading(cleanedBlock)) continue;
      const sents = splitSentencesSafe(cleanedBlock);
      for (const s of sents) {
        if (s.length < 4) continue;
        const foundAt = noteText.indexOf(s.slice(0, 24), Math.max(0, searchFrom - 10));
        const offset = foundAt >= 0 ? foundAt : searchFrom;
        if (foundAt >= 0) searchFrom = foundAt + 1;
        sentences.push({ text: s, section_heading: sec.heading, offset });
      }
    }
  }

  // Extract all explicit temporal mentions across the document
  const temporalMentions: TemporalMention[] = [];
  const seenTimeKeys = new Set<string>();
  const globalTimePattern =
    /(?:(?:approx\.?|approximately|around|about|roughly|circa|est\.?|shortly\s+(?:after|before)|just\s+(?:after|before)|~)\s+)?(?:(?:between|from)\s+)?\b\d{1,2}:[0-5]\d(?:\s*(?:a\.?m\.?|p\.?m\.?))?(?:\s*(?:-|–|—|to|and)\s*\d{1,2}:[0-5]\d(?:\s*(?:a\.?m\.?|p\.?m\.?))?)?\b/gi;

  for (const sent of sentences) {
    let m: RegExpExecArray | null;
    globalTimePattern.lastIndex = 0;
    while ((m = globalTimePattern.exec(sent.text)) !== null) {
      const raw = m[0].trim();
      const parsed = parseRichTimeExpression(raw, sent.text);
      if (parsed.precision === "unknown") continue;
      const key = `${parsed.start_minutes}_${parsed.end_minutes}_${sent.offset}`;
      if (seenTimeKeys.has(key)) continue;
      seenTimeKeys.add(key);
      temporalMentions.push({
        raw,
        normalized_label: parsed.time_label,
        precision: parsed.precision,
        start_minutes: parsed.start_minutes,
        end_minutes: parsed.end_minutes,
        section_heading: sent.section_heading,
        sentence: sent.text,
        offset: sent.offset + m.index,
      });
    }
  }

  // Extract named people & unify title/surname aliases (e.g. "Mr. Thomas Reed" / "Mr. Reed" / "Reed")
  const rawNames = new Map<string, { full: string; forms: Set<string>; count: number }>();
  const personPatterns = [
    /\b((?:Mr|Mrs|Ms|Dr|Det|Sgt|Lt|Capt|Ofc|Officer|Detective|Witness)\.\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/g,
    /\b((?:Officer|Detective|Sergeant|Witness|Paramedic|Guard|Manager)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/g,
    /\b([A-Z][a-z]{2,}\s+[A-Z][a-z]{2,})\b/g,
  ];
  for (const pat of personPatterns) {
    let m: RegExpExecArray | null;
    while ((m = pat.exec(noteText)) !== null) {
      const surface = m[1].trim();
      const stripped = surface
        .replace(/^(?:Mr|Mrs|Ms|Dr|Det|Sgt|Lt|Capt|Ofc|Officer|Detective|Sergeant|Witness|Paramedic|Guard|Manager)\.?\s+/i, "")
        .trim();
      const words = stripped.split(/\s+/);
      if (words.some((w) => NON_PERSON_TITLE_WORDS.has(w))) continue;
      if (words.length === 1 && words[0].length < 3) continue;
      const key = stripped.toLowerCase();
      const existing = rawNames.get(key);
      if (existing) {
        existing.forms.add(surface);
        existing.count += 1;
      } else {
        rawNames.set(key, { full: stripped, forms: new Set([surface, stripped]), count: 1 });
      }
    }
  }

  // Merge surname-only mentions into matching full names ("Reed" -> "Thomas Reed")
  const fullNames = Array.from(rawNames.values()).filter((p) => p.full.includes(" "));
  for (const [key, entry] of Array.from(rawNames.entries())) {
    if (!entry.full.includes(" ")) {
      const parent = fullNames.find((fn) => fn.full.toLowerCase().endsWith(` ${key}`));
      if (parent) {
        for (const f of entry.forms) parent.forms.add(f);
        parent.count += entry.count;
        rawNames.delete(key);
      }
    }
  }

  const peopleMentions = Array.from(rawNames.values())
    .map((p) => ({
      canonical_name: p.full,
      surface_forms: Array.from(p.forms),
      count: p.count,
    }))
    .sort((a, b) => b.count - a.count);

  // Extract location cues
  const locSet = new Set<string>();
  const locRe =
    /\b((?:Harbor\s+Room|north|south|east|west)\s+(?:wall|corner|end|side|door|corridor|hallway|entrance|exit)|Harbor\s+Room|hallway|corridor|stairwell|balcony|kitchen|study|bedroom|foyer|lobby|patio|courtyard|loading\s+bay|storage\s+unit\s+\w+|conference\s+room|reception|restroom|parking\s+lot)\b/gi;
  let lm: RegExpExecArray | null;
  while ((lm = locRe.exec(noteText)) !== null) {
    locSet.add(lm[0].trim());
  }

  return {
    sections,
    sentences,
    people_mentions: peopleMentions,
    temporal_mentions: temporalMentions,
    location_mentions: Array.from(locSet),
    has_witness_cues: WITNESS_CUE_RE.test(noteText),
    has_uncertainty_cues: UNCERTAINTY_CUE_RE.test(noteText),
    word_count: noteText.trim().split(/\s+/).filter(Boolean).length,
  };
}

// ---------------------------------------------------------------------------
// Verbatim Grounding Helper (Exact + Whitespace-Normalized Alignment)
// ---------------------------------------------------------------------------

export function alignVerbatimExcerpt(noteText: string, candidateExcerpt: string): string | null {
  const trimmed = candidateExcerpt.trim().replace(/^["“]|["”]$/g, "").trim();
  if (!trimmed || trimmed.length < 4) return null;
  if (noteText.includes(trimmed)) return trimmed;

  // Normalize whitespace & smart quotes while tracking exact indices back into noteText
  const chars: string[] = [];
  const idxMap: number[] = [];
  let prevSpace = false;
  for (let i = 0; i < noteText.length; i++) {
    const ch = noteText[i];
    if (/\s/.test(ch)) {
      if (!prevSpace) {
        chars.push(" ");
        idxMap.push(i);
        prevSpace = true;
      }
    } else {
      const normCh = ch === "“" || ch === "”" ? '"' : ch === "’" || ch === "‘" ? "'" : ch === "–" || ch === "—" ? "-" : ch;
      chars.push(normCh);
      idxMap.push(i);
      prevSpace = false;
    }
  }
  const normNote = chars.join("");
  const normNeedle = trimmed
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

  const pos = normNote.toLowerCase().indexOf(normNeedle.toLowerCase());
  if (pos >= 0) {
    const origStart = idxMap[pos];
    const endIdxPos = Math.min(idxMap.length - 1, pos + normNeedle.length - 1);
    const origEnd = idxMap[endIdxPos] + 1;
    return noteText.slice(origStart, origEnd).trim();
  }

  // Fallback: check if a substantial 40-char anchor substring exists verbatim
  if (normNeedle.length >= 44) {
    const prefix = normNeedle.slice(0, 40).toLowerCase();
    const pPos = normNote.toLowerCase().indexOf(prefix);
    if (pPos >= 0) {
      const origStart = idxMap[pPos];
      const approxEndPos = Math.min(idxMap.length - 1, pPos + normNeedle.length);
      const origEnd = idxMap[approxEndPos] + 1;
      return noteText.slice(origStart, origEnd).trim();
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Stage B: Coordinated LLM Semantic Extraction (Groq GPT-OSS 120B)
// ---------------------------------------------------------------------------

const EXTRACTION_SYSTEM_PROMPT = `You are a senior forensic case-information structuring engine.
Analyze the COMPLETE investigator field note as a single coherent document and extract a comprehensive, non-redundant, well-attributed case knowledge structure.

CRITICAL RULES:
1. COMPLETENESS WITHOUT FRAGMENTATION:
   - Do NOT fragment every sentence into separate micro-records, and do NOT summarize away investigative details.
   - Consolidate tightly related facts within the same paragraph/topic into coherent, self-contained records while preserving ALL specific details (injuries, clothing, positions, objects, distances, exact quotes, procedural steps, and EVERY distinct timed event).
2. EXPLICIT TIMELINE EVENTS:
   - Capture EVERY distinct timed event mentioned in the document (look carefully at the provided temporal inventory — do not omit any distinct event with a timestamp or time interval).
   - Set "is_timeline_event": true ONLY for distinct chronological occurrences, actions, or dated statements — NOT for undated background descriptions or duplicate re-mentions of the same event.
   - Distinguish "event_time_role":
     * "occurrence" — when an incident/action actually happened
     * "interview" — when a witness was interviewed
     * "documentation" — when notes/photos/logs were recorded
     * "reference_to_earlier_event" — when a witness refers back to an earlier event
   - NEVER convert approximate times ("around 21:05", "approx. 21:30", "about 22:00") into exact times! Preserve "temporal_precision": "approximate" and include the qualifier in "temporal_expression".
   - Do NOT invent timestamps for undated events; use "temporal_precision": "relative" or "unknown".
3. STRICT ATTRIBUTION & EPISTEMIC DISCIPLINE:
   - Witness accounts MUST use category "witness_statement", source_kind "witness_account", and attribution set to the witness's canonical full name (NEVER classify a witness statement as an investigator "observation"!).
   - Investigative uncertainties, unverified claims, pending lab tests, and limitations MUST use category "uncertainty" and source_kind "uncertainty_note" (NEVER classify uncertainties as established observations!).
   - NEVER merge or delete competing witness accounts that disagree — preserve BOTH accounts with their separate attributions!
4. COREFERENCE & HYGIENE:
   - Resolve unambiguous pronouns ("he", "she", "both individuals", "this area") using full canonical names/locations from the document in "content".
   - NEVER include raw markdown headings ("## ...", "### ...") in extracted content or excerpts.
   - Every item's "source_excerpt" MUST be copied verbatim from the original note text.

ALLOWED CATEGORIES:
- "witness_statement" (attributed account from a witness/participant/bystander)
- "observation" (direct investigator/officer scene observation)
- "temporal_information" (chronological event or time anchor not better captured as witness_statement/procedural_action)
- "spatial_reference" (room layout, spatial positions, locations of people/objects/blood/injuries)
- "physical_evidence_note" (physical items, damage, stains, weapons, clothing, injuries observed on scene)
- "access_and_entry" (doors, locks, entry/exit paths, forced entry, keycards, security)
- "procedural_action" (police dispatch, arrival, scene securing, EMS/medical aid, evidence collection, interviews conducted)
- "uncertainty" (explicit investigative gaps, unverified items, pending forensics, unclear details)

Return strictly valid JSON:
{
  "entities": [
    {
      "canonical_name": "Full Name",
      "aliases": ["Mr. Surname", "Surname"],
      "role": "victim | witness | officer | investigator | medical | staff | other",
      "attributes": ["concise factual attributes, injuries, or observed state"],
      "source_excerpt": "exact verbatim phrase from note"
    }
  ],
  "records": [
    {
      "category": "one of the allowed categories",
      "content": "complete, self-contained factual statement with resolved references",
      "source_excerpt": "exact verbatim substring from note",
      "attribution": "exact witness name or investigator/officer name",
      "source_kind": "direct_observation | witness_account | procedural_log | physical_evidence | spatial_note | case_background | uncertainty_note",
      "entity_names": ["Canonical Name"],
      "is_timeline_event": true,
      "event_time_role": "occurrence | interview | documentation | reference_to_earlier_event | null",
      "temporal_expression": "e.g. '21:15' or 'around 21:05' or 'between 21:10 and 21:20' or null",
      "temporal_precision": "exact | approximate | interval | relative | unknown",
      "relative_order_hint": "optional relative sequence cue or null",
      "needs_review": false,
      "review_flag_reason": null
    }
  ]
}`;

function buildExtractionUserPrompt(
  noteText: string,
  noteType: string,
  author: string,
  inv: DocumentNlpInventory
): string {
  const sectionOutline = inv.sections
    .map((s, i) => `  ${i + 1}. ${s.heading ?? "(Untitled Section)"}`)
    .join("\n");
  const peopleList = inv.people_mentions
    .slice(0, 20)
    .map((p) => `${p.canonical_name} (forms: ${p.surface_forms.join(", ")})`)
    .join("; ");
  const timeList = inv.temporal_mentions
    .map(
      (t, idx) =>
        `  T${idx + 1}. [${t.precision}] "${t.raw}" -> ${t.normalized_label} (Section: ${t.section_heading ?? "Main"}) — "${t.sentence.slice(0, 140)}"`
    )
    .join("\n");

  return [
    `Note Type: ${noteType}`,
    `Author: ${author}`,
    `Document Sections:\n${sectionOutline || "  1. Main Note"}`,
    `Detected Named Individuals: ${peopleList || "None pre-identified"}`,
    `NLP Temporal Inventory (${inv.temporal_mentions.length} explicit time mention(s) — ensure EVERY distinct timed event is captured accurately with its exact precision):\n${timeList || "  (No explicit clock timestamps detected)"}`,
    "",
    "FULL FIELD NOTE DOCUMENT:",
    '"""',
    noteText,
    '"""',
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Stage C: Deterministic Refinement, Validation & Contradiction-Safe Deduplication
// ---------------------------------------------------------------------------

const VALID_CATEGORIES = new Set<ContextCategory>([
  "witness_statement",
  "observation",
  "temporal_information",
  "spatial_reference",
  "physical_evidence_note",
  "access_and_entry",
  "uncertainty",
  "procedural_action",
]);

function mapLooseCategory(raw: string, content: string, sourceKind: string): ContextCategory {
  const norm = raw.toLowerCase().trim().replace(/[\s-]+/g, "_");
  if (VALID_CATEGORIES.has(norm as ContextCategory)) {
    return norm as ContextCategory;
  }
  if (norm.includes("witness") || norm.includes("statement") || norm.includes("account") || sourceKind === "witness_account") {
    return "witness_statement";
  }
  if (norm.includes("uncert") || norm.includes("limit") || norm.includes("gap")) return "uncertainty";
  if (norm.includes("spatial") || norm.includes("location") || norm.includes("position")) return "spatial_reference";
  if (norm.includes("evidence") || norm.includes("injur") || norm.includes("object")) return "physical_evidence_note";
  if (norm.includes("proced") || norm.includes("dispatch") || norm.includes("action")) return "procedural_action";
  if (norm.includes("access") || norm.includes("entry") || norm.includes("door")) return "access_and_entry";
  if (norm.includes("temp") || norm.includes("time") || norm.includes("chron")) return "temporal_information";
  if (UNCERTAINTY_CUE_RE.test(content)) return "uncertainty";
  return "observation";
}

function tokenizeForSimilarity(text: string): Set<string> {
  const stop = new Set([
    "the", "and", "for", "that", "with", "from", "this", "were", "was", "are", "had",
    "have", "been", "into", "near", "upon", "also", "then", "than", "their", "they",
  ]);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9:\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  return new Set(tokens);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) {
    if (b.has(t)) inter += 1;
  }
  return inter / (a.size + b.size - inter);
}

function stripLeadingMarkdown(text: string): string {
  return text
    .replace(/^#{1,6}\s+[^\n]*\n?/, "")
    .replace(/^\*\*([^*]+)\*\*:?\s*/, "$1: ")
    .replace(/\s+/g, " ")
    .trim();
}

function findSectionForExcerpt(noteText: string, excerpt: string, inv: DocumentNlpInventory): string | null {
  if (!excerpt) return null;
  const idx = noteText.indexOf(excerpt);
  if (idx < 0) return null;
  for (const sec of inv.sections) {
    if (idx >= sec.start_offset - 4 && idx <= sec.end_offset + 4) {
      return sec.heading;
    }
  }
  return null;
}

function inferCanonicalAttribution(
  rawAttr: string,
  content: string,
  excerpt: string,
  noteAuthor: string,
  inv: DocumentNlpInventory
): string {
  const clean = rawAttr.trim();
  const people = inv.people_mentions;

  // Resolve surname or titled alias to canonical full name
  const resolveAlias = (name: string): string => {
    const low = name.toLowerCase().replace(/^(mr|mrs|ms|dr|det|sgt|lt|ofc|officer|detective|witness)\.?\s+/i, "").trim();
    const match = people.find(
      (p) =>
        p.canonical_name.toLowerCase() === low ||
        p.canonical_name.toLowerCase().endsWith(` ${low}`) ||
        p.surface_forms.some((f) => f.toLowerCase() === name.toLowerCase())
    );
    return match ? match.canonical_name : name;
  };

  // Try extracting speaker directly from explicit witness attribution phrasing first
  // whenever rawAttr is empty, generic, or defaults to the note author
  const cleanIsDefaultAuthor =
    !clean ||
    clean.toLowerCase() === "unknown" ||
    clean.toLowerCase() === "note" ||
    clean.toLowerCase() === noteAuthor.toLowerCase() ||
    resolveAlias(clean).toLowerCase() === resolveAlias(noteAuthor).toLowerCase();

  if (cleanIsDefaultAuthor) {
    const combined = `${content} ${excerpt}`;
    const speakerMatch = combined.match(
      /\b((?:Mr|Mrs|Ms|Dr)\.?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?|[A-Z][a-z]+\s+[A-Z][a-z]+)\s+(?:stated|reported|recalled|claimed|told|said|described|indicated|insisted)\b/
    );
    if (speakerMatch) {
      return resolveAlias(speakerMatch[1]);
    }
    const accordingMatch = combined.match(
      /\baccording\s+to\s+((?:Mr|Mrs|Ms|Dr)\.?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?|[A-Z][a-z]+\s+[A-Z][a-z]+)\b/i
    );
    if (accordingMatch) {
      return resolveAlias(accordingMatch[1]);
    }
  }

  if (clean && clean.toLowerCase() !== "unknown" && clean.toLowerCase() !== "note") {
    return resolveAlias(clean);
  }

  return noteAuthor;
}

const PERSON_RANK_PREFIX_RE =
  /^(?:det\.?|detective|sgt\.?|sergeant|lt\.?|lieutenant|capt\.?|captain|cpl\.?|corporal|insp\.?|inspector|inv\.?|investigator|ofc\.?|officer|lead)\s+/i;

function normalizePersonIdentity(value: string): string {
  let cleaned = value.trim().toLowerCase().replace(/\s+/g, " ");
  for (let i = 0; i < 3; i += 1) {
    cleaned = cleaned.replace(PERSON_RANK_PREFIX_RE, "").trim();
  }
  return cleaned;
}

export function isInvestigatorOrAuthor(
  candidateName: string,
  aliases: string[],
  role: string,
  author: string,
  investigator?: string
): boolean {
  const genericTitles = new Set([
    "lead investigator",
    "investigator",
    "reporting officer",
    "lead detective",
    "case investigator",
    "primary investigator",
  ]);

  const refTargets = [author, investigator ?? ""]
    .map((v) => v.trim())
    .filter(Boolean);
  const normTargets = new Set<string>();
  const surnameTargets = new Set<string>();
  for (const t of refTargets) {
    const rawLow = t.toLowerCase().replace(/\s+/g, " ");
    const norm = normalizePersonIdentity(t);
    if (rawLow) normTargets.add(rawLow);
    if (norm && !genericTitles.has(norm)) {
      normTargets.add(norm);
      const parts = norm.split(" ").filter(Boolean);
      const last = parts[parts.length - 1];
      if (last && last.length >= 3) {
        surnameTargets.add(last);
      }
    }
  }

  const candidates = [candidateName, ...aliases].map((v) => v.trim()).filter(Boolean);
  for (const c of candidates) {
    const rawLow = c.toLowerCase().replace(/\s+/g, " ");
    const norm = normalizePersonIdentity(c);
    if (genericTitles.has(rawLow) || genericTitles.has(norm)) {
      return true;
    }
    if (normTargets.has(rawLow) || (norm && normTargets.has(norm))) {
      return true;
    }
    // Match initial+surname or title+surname (e.g. "Det. Mercer" vs "Det. K. Mercer" or "K. Mercer")
    const parts = norm.split(" ").filter(Boolean);
    const last = parts[parts.length - 1];
    const hasRankOrSingleWord = PERSON_RANK_PREFIX_RE.test(c) || parts.length === 1 || (parts.length === 2 && parts[0].replace(/\./g, "").length <= 2);
    if (hasRankOrSingleWord && last && surnameTargets.has(last)) {
      return true;
    }
  }

  const roleLow = role.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if ((roleLow === "lead_investigator" || roleLow === "investigator" || roleLow === "reporting_officer") && candidates.length === 0) {
    return true;
  }
  return false;
}

export function refineExtractedDocument(params: {
  rawEntities: unknown[];
  rawRecords: unknown[];
  noteText: string;
  noteType: string;
  author: string;
  investigator?: string;
  inventory: DocumentNlpInventory;
}): {
  entities: ExtractedPersonEntity[];
  records: ExtractedContextItem[];
  duplicates_removed: number;
  ungrounded_flagged: number;
} {
  const { rawEntities, rawRecords, noteText, noteType, author, investigator, inventory } = params;

  // 1. Normalize & deduplicate people/entities
  const entityMap = new Map<string, ExtractedPersonEntity>();
  for (const raw of rawEntities) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const name = String(obj.canonical_name ?? obj.name ?? "").trim();
    if (!name || name.length < 2) continue;
    const key = name.toLowerCase();
    const aliases = Array.isArray(obj.aliases)
      ? obj.aliases.map((a) => String(a || "").trim()).filter(Boolean)
      : [];
    const attrs = Array.isArray(obj.attributes)
      ? obj.attributes.map((a) => String(a || "").trim()).filter(Boolean)
      : [];
    const rawEx = String(obj.source_excerpt ?? "").trim();
    const alignedEx = alignVerbatimExcerpt(noteText, rawEx) ?? rawEx;
    const role = String(obj.role ?? "involved_individual").trim() || "involved_individual";

    const existing = entityMap.get(key);
    if (existing) {
      for (const a of aliases) if (!existing.aliases.includes(a)) existing.aliases.push(a);
      for (const at of attrs) if (!existing.attributes.includes(at)) existing.attributes.push(at);
    } else {
      entityMap.set(key, {
        canonical_name: name,
        aliases: Array.from(new Set(aliases)),
        role,
        attributes: Array.from(new Set(attrs)),
        source_excerpt: alignedEx,
      });
    }
  }

  // Merge surname-only entity entries into full-name entities
  const fullEntityKeys = Array.from(entityMap.keys()).filter((k) => k.includes(" "));
  for (const key of Array.from(entityMap.keys())) {
    if (!key.includes(" ")) {
      const parentKey = fullEntityKeys.find((fk) => fk.endsWith(` ${key}`));
      if (parentKey) {
        const child = entityMap.get(key)!;
        const parent = entityMap.get(parentKey)!;
        parent.aliases = Array.from(new Set([...parent.aliases, child.canonical_name, ...child.aliases]));
        parent.attributes = Array.from(new Set([...parent.attributes, ...child.attributes]));
        entityMap.delete(key);
      }
    }
  }

  // Exclude the case investigator / note author from "People Involved"
  for (const [key, ent] of Array.from(entityMap.entries())) {
    if (isInvestigatorOrAuthor(ent.canonical_name, ent.aliases, ent.role, author, investigator)) {
      entityMap.delete(key);
    }
  }

  // 2. Refine & validate records
  const refined: ExtractedContextItem[] = [];
  let ungroundedFlagged = 0;

  for (const raw of rawRecords) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    let content = stripLeadingMarkdown(String(obj.content ?? "").trim());
    if (!content || content.length < 6 || isPureMarkdownHeading(content)) continue;

    const rawExcerpt = String(obj.source_excerpt ?? "").trim();
    const alignedExcerpt = alignVerbatimExcerpt(noteText, rawExcerpt);
    const isGrounded = Boolean(alignedExcerpt);
    const sourceExcerpt = alignedExcerpt ?? stripLeadingMarkdown(rawExcerpt || content);
    if (!isGrounded) {
      ungroundedFlagged += 1;
    }

    const sectionHeading = findSectionForExcerpt(noteText, sourceExcerpt, inventory);
    const rawSourceKind = String(obj.source_kind ?? "").trim().toLowerCase();
    let category = mapLooseCategory(String(obj.category ?? "observation"), content, rawSourceKind);

    // Attribution resolution
    const rawAttribution = String(obj.attribution ?? "").trim();
    const attribution = inferCanonicalAttribution(rawAttribution, content, sourceExcerpt, author, inventory);

    // Safeguard 1: Never classify an attributed witness statement as a direct investigator observation
    const sectionIsWitness = Boolean(sectionHeading && /\bwitness|interview|statement|account\b/i.test(sectionHeading));
    const looksLikeWitness =
      noteType === "witness_statement" ||
      WITNESS_CUE_RE.test(content) ||
      WITNESS_CUE_RE.test(sourceExcerpt) ||
      (sectionIsWitness && attribution.toLowerCase() !== author.toLowerCase());

    // Safeguard 2: Never classify explicit investigative uncertainties/limitations as established observations
    const sectionIsUncertainty = Boolean(sectionHeading && /\buncertaint|limitation|open\s+question|gap\b/i.test(sectionHeading));
    const looksLikeUncertainty =
      sectionIsUncertainty ||
      (UNCERTAINTY_CUE_RE.test(content) && !/\b(stated|reported|claimed|recalled)\b/i.test(content));

    if (looksLikeUncertainty && category === "observation") {
      category = "uncertainty";
    } else if (looksLikeWitness && (category === "observation" || category === "temporal_information")) {
      category = "witness_statement";
    }

    let sourceKind: SourceKind = "direct_observation";
    if (category === "witness_statement") sourceKind = "witness_account";
    else if (category === "uncertainty") sourceKind = "uncertainty_note";
    else if (category === "procedural_action") sourceKind = "procedural_log";
    else if (category === "physical_evidence_note") sourceKind = "physical_evidence";
    else if (category === "spatial_reference" || category === "access_and_entry") sourceKind = "spatial_note";
    else if (rawSourceKind === "case_background") sourceKind = "case_background";

    // Temporal parsing & precision safeguard (NEVER upgrade approximate to exact!)
    const rawTempExpr =
      obj.temporal_expression && String(obj.temporal_expression).trim() && String(obj.temporal_expression).toLowerCase() !== "null"
        ? String(obj.temporal_expression).trim()
        : null;
    const parsedTime = parseRichTimeExpression(rawTempExpr, `${sourceExcerpt} ${content}`);

    let precision: ExtractedContextItem["temporal_precision"] = parsedTime.precision;
    const llmPrec = String(obj.temporal_precision ?? "").toLowerCase().trim();
    // Respect LLM's "approximate" even if qualifier was in an earlier clause of the note
    if (llmPrec === "approximate" && precision === "exact") {
      precision = "approximate";
    }
    const finalTimeLabel =
      precision === "unknown"
        ? null
        : precision === "approximate" && parsedTime.time_label && !parsedTime.time_label.startsWith("Approx.")
          ? `Approx. ${parsedTime.time_label}`
          : parsedTime.time_label;

    // Event role & timeline eligibility
    const rawRole = String(obj.event_time_role ?? "").toLowerCase().trim();
    let eventTimeRole: EventTimeRole =
      rawRole === "occurrence" ||
      rawRole === "interview" ||
      rawRole === "documentation" ||
      rawRole === "reference_to_earlier_event"
        ? (rawRole as EventTimeRole)
        : null;

    const explicitTimelineFlag = obj.is_timeline_event === true;
    const hasExplicitClock = parsedTime.start_minutes !== null;
    const isTimelineEvent =
      explicitTimelineFlag ||
      (hasExplicitClock && category !== "uncertainty" && category !== "spatial_reference" && category !== "physical_evidence_note") ||
      (category === "temporal_information" && precision !== "unknown");

    if (isTimelineEvent && !eventTimeRole) {
      if (/\b(interviewed|statement\s+taken|spoke\s+with|questioned)\b/i.test(content)) {
        eventTimeRole = "interview";
      } else if (/\b(logged|documented|photographed|note\s+recorded|report\s+filed)\b/i.test(content)) {
        eventTimeRole = "documentation";
      } else if (category === "witness_statement" && hasExplicitClock) {
        eventTimeRole = "reference_to_earlier_event";
      } else {
        eventTimeRole = "occurrence";
      }
    }

    const entityNames = Array.isArray(obj.entity_names)
      ? obj.entity_names.map((e) => String(e || "").trim()).filter(Boolean)
      : [];

    const needsReview = Boolean(obj.needs_review) || !isGrounded;
    const reviewFlagReason = !isGrounded
      ? "Excerpt could not be matched verbatim in the original note — verify wording."
      : obj.review_flag_reason
        ? String(obj.review_flag_reason).trim()
        : null;

    refined.push({
      category,
      content,
      source_excerpt: sourceExcerpt,
      attribution,
      source_kind: sourceKind,
      verification_status: "auto_extracted",
      section_heading: sectionHeading,
      entity_names: Array.from(new Set(entityNames)),
      is_timeline_event: isTimelineEvent,
      event_time_role: isTimelineEvent ? eventTimeRole : null,
      temporal_expression: finalTimeLabel,
      temporal_precision: precision,
      start_minutes: parsedTime.start_minutes,
      end_minutes: parsedTime.end_minutes,
      relative_order_hint:
        obj.relative_order_hint && String(obj.relative_order_hint).trim() && String(obj.relative_order_hint).toLowerCase() !== "null"
          ? String(obj.relative_order_hint).trim()
          : null,
      needs_review: needsReview,
      review_flag_reason: reviewFlagReason,
    });
  }

  // 3. Deduplication (Remove extraction redundancy while STRICTLY preserving competing witness accounts!)
  const deduped: ExtractedContextItem[] = [];
  let duplicatesRemoved = 0;

  for (const item of refined) {
    const itemTokens = tokenizeForSimilarity(item.content);
    const normContent = item.content.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    let isDup = false;

    for (let i = 0; i < deduped.length; i++) {
      const prev = deduped[i];
      const prevNorm = prev.content.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

      // Exact same content + same attribution
      if (normContent === prevNorm && item.attribution.toLowerCase() === prev.attribution.toLowerCase()) {
        isDup = true;
        // Preserve timeline metadata if the duplicate had richer timing
        if (!prev.is_timeline_event && item.is_timeline_event) {
          prev.is_timeline_event = true;
          prev.temporal_expression = item.temporal_expression ?? prev.temporal_expression;
          prev.start_minutes = item.start_minutes ?? prev.start_minutes;
          prev.end_minutes = item.end_minutes ?? prev.end_minutes;
          prev.temporal_precision = item.temporal_precision;
        }
        break;
      }

      // High semantic overlap ONLY when attribution is the SAME AND timestamps do not conflict!
      // NEVER merge competing witnesses or differing times!
      const sameAttribution = item.attribution.toLowerCase() === prev.attribution.toLowerCase();
      const sameTime =
        item.start_minutes === prev.start_minutes &&
        item.end_minutes === prev.end_minutes;
      if (sameAttribution && sameTime) {
        const sim = jaccardSimilarity(itemTokens, tokenizeForSimilarity(prev.content));
        if (sim >= 0.78) {
          isDup = true;
          // Keep the more detailed/complete version
          if (item.content.length > prev.content.length) {
            deduped[i] = {
              ...item,
              is_timeline_event: item.is_timeline_event || prev.is_timeline_event,
              entity_names: Array.from(new Set([...prev.entity_names, ...item.entity_names])),
            };
          }
          break;
        }
      }
    }

    if (isDup) {
      duplicatesRemoved += 1;
    } else {
      deduped.push(item);
    }
  }

  return {
    entities: Array.from(entityMap.values()),
    records: deduped,
    duplicates_removed: duplicatesRemoved,
    ungrounded_flagged: ungroundedFlagged,
  };
}

// ---------------------------------------------------------------------------
// Stage D: Coverage Verification & Bounded Targeted Recovery
// ---------------------------------------------------------------------------

export function verifyExtractionCoverage(
  inventory: DocumentNlpInventory,
  records: ExtractedContextItem[]
): Omit<ExtractionCoverageReport, "recovery_attempted" | "recovery_added_count" | "duplicates_removed" | "ungrounded_flagged"> {
  // Check temporal coverage: every distinct minute/interval mention in the note
  const extractedTimes = new Set<string>();
  const extractedAllText = records
    .map((r) => `${r.temporal_expression ?? ""} ${r.content} ${r.source_excerpt}`)
    .join(" ");

  for (const r of records) {
    if (r.start_minutes !== null) {
      extractedTimes.add(`${r.start_minutes}`);
      if (r.end_minutes !== null) extractedTimes.add(`${r.start_minutes}-${r.end_minutes}`);
    }
  }

  // Deduplicate expected temporal mentions by normalized clock/interval label
  const uniqueExpectedTimes = new Map<string, TemporalMention>();
  for (const tm of inventory.temporal_mentions) {
    const key = `${tm.start_minutes ?? "x"}_${tm.end_minutes ?? "x"}`;
    if (!uniqueExpectedTimes.has(key)) {
      uniqueExpectedTimes.set(key, tm);
    }
  }

  const missingTemporal: TemporalMention[] = [];
  for (const tm of uniqueExpectedTimes.values()) {
    const coveredByMinutes =
      tm.start_minutes !== null &&
      (extractedTimes.has(`${tm.start_minutes}`) ||
        (tm.end_minutes !== null && extractedTimes.has(`${tm.start_minutes}-${tm.end_minutes}`)));
    const coveredByText = extractedAllText.includes(tm.raw) || extractedAllText.includes(tm.normalized_label.replace("Approx. ", ""));
    if (!coveredByMinutes && !coveredByText) {
      missingTemporal.push(tm);
    }
  }

  // Check section coverage for substantive sections (> 60 chars)
  const substantiveSections = inventory.sections.filter((s) => s.body.trim().length >= 60);
  const coveredSections = new Set<string>();
  for (const r of records) {
    if (r.section_heading) coveredSections.add(r.section_heading);
  }
  const uncoveredSections = substantiveSections
    .filter((s) => s.heading && !coveredSections.has(s.heading))
    .map((s) => s.heading!);

  const expectedTemporalCount = uniqueExpectedTimes.size;
  const coveredTemporalCount = expectedTemporalCount - missingTemporal.length;
  const isComplete = missingTemporal.length === 0 && uncoveredSections.length === 0;

  const notes: string[] = [];
  if (missingTemporal.length > 0) {
    notes.push(
      `Missed ${missingTemporal.length} explicit timestamp(s): ${missingTemporal.map((m) => m.normalized_label).join(", ")}`
    );
  }
  if (uncoveredSections.length > 0) {
    notes.push(`Uncovered section(s): ${uncoveredSections.join(", ")}`);
  }

  return {
    expected_temporal_count: expectedTemporalCount,
    covered_temporal_count: coveredTemporalCount,
    missing_temporal_mentions: missingTemporal.map((m) => `${m.normalized_label} ("${m.sentence.slice(0, 90)}")`),
    expected_section_count: substantiveSections.length,
    covered_section_count: substantiveSections.length - uncoveredSections.length,
    uncovered_sections: uncoveredSections,
    is_complete: isComplete,
    notes,
  };
}

/**
 * Deterministic offline full-document extractor (also used as deterministic fallback
 * for any missed temporal passages if LLM recovery is unavailable).
 */
export function extractDocumentDeterministic(
  noteText: string,
  noteType: string,
  author: string,
  investigator?: string
): { entities: ExtractedPersonEntity[]; records: ExtractedContextItem[]; inventory: DocumentNlpInventory } {
  const inventory = analyzeNoteDocument(noteText);

  const rawEntities: ExtractedPersonEntity[] = inventory.people_mentions
    .map((p) => ({
      canonical_name: p.canonical_name,
      aliases: p.surface_forms.filter((f) => f !== p.canonical_name),
      role: /\b(Det|Sgt|Lt|Ofc|Officer|Detective)\b/i.test(p.surface_forms.join(" "))
        ? "officer"
        : /\bDr\b/i.test(p.surface_forms.join(" "))
          ? "medical"
          : "involved_individual",
      attributes: [],
      source_excerpt: p.surface_forms[0] ?? p.canonical_name,
    }))
    .filter((ent) => !isInvestigatorOrAuthor(ent.canonical_name, ent.aliases, ent.role, author, investigator));

  // Group sentences cleanly by paragraph/bullet so we don't over-fragment while keeping every timed event distinct!
  const rawRecords: Array<Record<string, unknown>> = [];
  for (const sec of inventory.sections) {
    const paragraphs = sec.body
      .split(/\n+/)
      .map((p) => p.replace(/^\s*[-*•]\s+/, "").trim())
      .filter((p) => p.length >= 12 && !isPureMarkdownHeading(p));

    for (const para of paragraphs) {
      const sents = splitSentencesSafe(para);
      // If paragraph contains multiple distinct timed events, split cleanly by timed sentence; otherwise keep cohesive paragraph!
      const timedSentCount = sents.filter((s) => parseRichTimeExpression(null, s).start_minutes !== null).length;
      const units = timedSentCount >= 2 ? sents : [para];

      for (const unit of units) {
        if (unit.length < 10 || isPureMarkdownHeading(unit)) continue;
        const parsedTime = parseRichTimeExpression(null, unit);
        const lower = unit.toLowerCase();
        let category: ContextCategory = "observation";
        if (UNCERTAINTY_CUE_RE.test(unit) && !WITNESS_CUE_RE.test(unit)) {
          category = "uncertainty";
        } else if (noteType === "witness_statement" || WITNESS_CUE_RE.test(unit) || (sec.heading && /witness|account|interview/i.test(sec.heading))) {
          category = "witness_statement";
        } else if (/\b(dispatched|arrived|secured|swabbed|collected|logged|photographed|interviewed|transported|treated|cordoned)\b/i.test(lower)) {
          category = "procedural_action";
        } else if (/\b(door|lock|locked|unlocked|keycard|entry|exit|window|latch|forced|access)\b/i.test(lower)) {
          category = "access_and_entry";
        } else if (/\b(knife|glass|bottle|blood|stain|laceration|bruise|injury|injuries|weapon|shell|casing|phone|wallet|jacket|shoe)\b/i.test(lower)) {
          category = "physical_evidence_note";
        } else if (/\b(meters?|corner|beside|adjacent|north|south|east|west|floor|table|wall|doorway|hallway|corridor)\b/i.test(lower)) {
          category = "spatial_reference";
        } else if (parsedTime.precision !== "unknown") {
          category = "temporal_information";
        }

        const matchedPeople = inventory.people_mentions
          .filter((p) => p.surface_forms.some((f) => unit.includes(f)))
          .map((p) => p.canonical_name);

        rawRecords.push({
          category,
          content: unit,
          source_excerpt: unit,
          attribution: inferCanonicalAttribution("", unit, unit, author, inventory),
          entity_names: matchedPeople,
          is_timeline_event: parsedTime.start_minutes !== null || parsedTime.precision === "relative",
          temporal_expression: parsedTime.precision !== "unknown" ? parsedTime.time_label : null,
          temporal_precision: parsedTime.precision,
        });
      }
    }
  }

  const refined = refineExtractedDocument({
    rawEntities,
    rawRecords,
    noteText,
    noteType,
    author,
    investigator,
    inventory,
  });

  return {
    entities: refined.entities,
    records: refined.records,
    inventory,
  };
}

/**
 * Full Coordinated Extraction Pipeline (Stages A -> B -> C -> D):
 * 1. NLP document understanding & inventory
 * 2. Holistic Groq GPT-OSS 120B extraction (or deterministic fallback if offline)
 * 3. Deterministic refinement, validation, precision preservation & deduplication
 * 4. Coverage check + bounded (max 1) targeted supplementary Groq recovery + deterministic temporal backstop
 */
export async function runCoordinatedNoteExtraction(params: {
  noteText: string;
  noteType: string;
  author: string;
  investigator?: string;
  useGroq?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<CoordinatedExtractionResult> {
  const inventory = analyzeNoteDocument(params.noteText);
  let engine = "nlp_deterministic_pipeline_v2";
  let model: string | null = null;
  let fallbackReason: string | null = null;

  let rawEntities: unknown[] = [];
  let rawRecords: unknown[] = [];
  let usedGroq = false;

  if (params.useGroq !== false && isGroqConfigured()) {
    try {
      const userPrompt = buildExtractionUserPrompt(params.noteText, params.noteType, params.author, inventory);
      const { parsed, model: usedModel } = await callGroqJson({
        systemPrompt: EXTRACTION_SYSTEM_PROMPT,
        userPrompt,
        maxTokens: 6000,
        fetchImpl: params.fetchImpl,
      });
      model = usedModel;
      rawEntities = Array.isArray(parsed.entities) ? parsed.entities : [];
      rawRecords = Array.isArray(parsed.records)
        ? parsed.records
        : Array.isArray(parsed.candidates)
          ? parsed.candidates
          : [];
      if (rawRecords.length > 0) {
        usedGroq = true;
        engine = `coordinated_nlp_groq_v2 (${usedModel})`;
      } else {
        fallbackReason = "LLM returned zero records; used deterministic document pipeline.";
      }
    } catch (err) {
      fallbackReason = err instanceof Error ? err.message : "Groq extraction unavailable; used deterministic document pipeline.";
    }
  }

  let entities: ExtractedPersonEntity[];
  let records: ExtractedContextItem[];
  let duplicatesRemoved = 0;
  let ungroundedFlagged = 0;

  if (usedGroq) {
    const refined = refineExtractedDocument({
      rawEntities,
      rawRecords,
      noteText: params.noteText,
      noteType: params.noteType,
      author: params.author,
      investigator: params.investigator,
      inventory,
    });
    entities = refined.entities;
    records = refined.records;
    duplicatesRemoved = refined.duplicates_removed;
    ungroundedFlagged = refined.ungrounded_flagged;
  } else {
    const det = extractDocumentDeterministic(params.noteText, params.noteType, params.author, params.investigator);
    entities = det.entities;
    records = det.records;
  }

  // Stage D: Coverage verification & bounded targeted recovery (max 1 targeted call)
  let coverageCheck = verifyExtractionCoverage(inventory, records);
  let recoveryAttempted = false;
  let recoveryAddedCount = 0;

  if (!coverageCheck.is_complete && usedGroq) {
    recoveryAttempted = true;
    const missingPassages: string[] = [];
    for (const tm of inventory.temporal_mentions) {
      const isMissing = coverageCheck.missing_temporal_mentions.some((m) =>
        m.startsWith(tm.normalized_label)
      );
      if (isMissing) {
        missingPassages.push(`[Missed Timestamp ${tm.normalized_label} in ${tm.section_heading ?? "Note"}]: ${tm.sentence}`);
      }
    }
    for (const secHeading of coverageCheck.uncovered_sections) {
      const sec = inventory.sections.find((s) => s.heading === secHeading);
      if (sec) {
        missingPassages.push(`[Uncovered Section "${sec.heading}"]: ${sec.body.slice(0, 900)}`);
      }
    }

    if (missingPassages.length > 0) {
      try {
        const recoveryPrompt = [
          "The initial extraction missed specific timed events or sections from the field note.",
          "Extract ONLY the missing records from the passages below. Do NOT repeat already-extracted items.",
          "Preserve exact temporal precision (keep approximate qualifiers!), witness attribution, and verbatim source_excerpt.",
          "",
          "MISSING PASSAGES TO RECOVER:",
          ...missingPassages,
          "",
          `Author of note: ${params.author}`,
          'Return strictly valid JSON: { "entities": [...], "records": [...] }',
        ].join("\n");

        const { parsed: recParsed } = await callGroqJson({
          systemPrompt: EXTRACTION_SYSTEM_PROMPT,
          userPrompt: recoveryPrompt,
          maxTokens: 3200,
          fetchImpl: params.fetchImpl,
        });
        const recEntities = Array.isArray(recParsed.entities) ? recParsed.entities : [];
        const recRecords = Array.isArray(recParsed.records) ? recParsed.records : [];

        if (recRecords.length > 0 || recEntities.length > 0) {
          const prevCount = records.length;
          const merged = refineExtractedDocument({
            rawEntities: [...entities, ...recEntities],
            rawRecords: [...records, ...recRecords],
            noteText: params.noteText,
            noteType: params.noteType,
            author: params.author,
            investigator: params.investigator,
            inventory,
          });
          entities = merged.entities;
          records = merged.records;
          recoveryAddedCount = Math.max(0, records.length - prevCount);
          duplicatesRemoved += merged.duplicates_removed;
          coverageCheck = verifyExtractionCoverage(inventory, records);
        }
      } catch {
        // Proceed to deterministic backstop for any still-missing explicit timestamps
      }
    }
  }

  // Deterministic temporal backstop: if any explicit clock timestamp in the note STILL wasn't recovered
  // after targeted LLM recovery, recover ONLY those exact missed timestamp sentences cleanly so 0 explicit times are lost!
  if (coverageCheck.missing_temporal_mentions.length > 0) {
    const recoveredBackstop: Array<Record<string, unknown>> = [];
    for (const tm of inventory.temporal_mentions) {
      const stillMissing = coverageCheck.missing_temporal_mentions.some((m) =>
        m.startsWith(tm.normalized_label)
      );
      if (!stillMissing) continue;
      const isWitness = WITNESS_CUE_RE.test(tm.sentence) || Boolean(tm.section_heading && /witness|account|interview/i.test(tm.section_heading));
      const isUnc = UNCERTAINTY_CUE_RE.test(tm.sentence) && !isWitness;
      recoveredBackstop.push({
        category: isUnc ? "uncertainty" : isWitness ? "witness_statement" : "temporal_information",
        content: tm.sentence,
        source_excerpt: tm.sentence,
        attribution: inferCanonicalAttribution("", tm.sentence, tm.sentence, params.author, inventory),
        is_timeline_event: true,
        temporal_expression: tm.normalized_label,
        temporal_precision: tm.precision,
      });
    }
    if (recoveredBackstop.length > 0) {
      const prevCount = records.length;
      const merged = refineExtractedDocument({
        rawEntities: entities,
        rawRecords: [...records, ...recoveredBackstop],
        noteText: params.noteText,
        noteType: params.noteType,
        author: params.author,
        investigator: params.investigator,
        inventory,
      });
      entities = merged.entities;
      records = merged.records;
      recoveryAddedCount += Math.max(0, records.length - prevCount);
      coverageCheck = verifyExtractionCoverage(inventory, records);
    }
  }

  // Ensure NLP-identified people appear even if LLM missed an entity stub
  if (entities.length === 0 && inventory.people_mentions.length > 0) {
    entities = inventory.people_mentions
      .map((p) => ({
        canonical_name: p.canonical_name,
        aliases: p.surface_forms.filter((f) => f !== p.canonical_name),
        role: "involved_individual",
        attributes: [],
        source_excerpt: p.surface_forms[0] ?? p.canonical_name,
      }))
      .filter((ent) => !isInvestigatorOrAuthor(ent.canonical_name, ent.aliases, ent.role, params.author, params.investigator));
  }

  return {
    engine,
    model,
    entities,
    records,
    coverage: {
      ...coverageCheck,
      recovery_attempted: recoveryAttempted,
      recovery_added_count: recoveryAddedCount,
      duplicates_removed: duplicatesRemoved,
      ungrounded_flagged: ungroundedFlagged,
    },
    nlp_inventory: inventory,
    fallback_reason: fallbackReason,
  };
}

// ---------------------------------------------------------------------------
// Stage E: Unified Chronological Timeline Builder
// ---------------------------------------------------------------------------

export interface UnifiedContextForTimeline {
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
  event_time_role?: EventTimeRole;
  verification_status?: VerificationStatus;
}

export interface UnifiedTimelineEvent extends TimelineReconstructedEvent {
  event_time_role: EventTimeRole;
  verification_status: VerificationStatus;
}

/**
 * Builds a single, unified chronological timeline directly from active case context:
 * - Includes ONLY genuine timeline events (explicit `is_timeline_event`, or legacy timed entries
 *   with an actual clock/interval/relative temporal anchor — preventing 36-entry bloat!)
 * - Sorts ALL timed events (exact, approximate, interval) in TRUE chronological order
 *   by `start_minutes` ascending (NEVER putting all exact times ahead of approximate times!)
 * - Distinguishes event occurrence time, interview time, documentation time, and references
 * - Preserves relative/undated timeline events without inventing clock times
 * - Co-occurring events are noted neutrally; only genuinely conflicting claims are flagged
 */
export function buildUnifiedTimeline(
  contextEntries: UnifiedContextForTimeline[]
): {
  events: UnifiedTimelineEvent[];
  overlapping_pairs: Array<[string, string]>;
} {
  const active = contextEntries.filter((c) => c.status === "active");

  const candidates: Array<{
    parsed: ReturnType<typeof parseRichTimeExpression>;
    entry: UnifiedContextForTimeline;
    role: EventTimeRole;
  }> = [];

  for (const c of active) {
    // Parse timing from temporal_expression + source_excerpt/content
    const parsed = parseRichTimeExpression(c.temporal_expression, `${c.source_excerpt ?? ""} ${c.content}`);
    // Preserve explicit approximate precision from record metadata
    if (c.temporal_precision === "approximate" && parsed.precision === "exact") {
      parsed.precision = "approximate";
      if (!parsed.time_label.startsWith("Approx.")) {
        parsed.time_label = `Approx. ${parsed.time_label}`;
      }
    }

    // Decide whether this record belongs on the chronological timeline:
    // - If explicitly marked `is_timeline_event === false`, exclude!
    // - If explicitly marked `is_timeline_event === true`, include (even if relative/undated)!
    // - For legacy records without `is_timeline_event`, include ONLY if they carry a concrete
    //   timestamp, interval, or relative temporal expression (or are category temporal_information).
    const include =
      c.is_timeline_event === true
        ? true
        : c.is_timeline_event === false
          ? false
          : parsed.start_minutes !== null ||
            parsed.precision === "relative" ||
            c.category === "temporal_information";

    if (!include) continue;

    const role: EventTimeRole =
      c.event_time_role ??
      (/\b(interviewed|statement\s+taken)\b/i.test(c.content)
        ? "interview"
        : /\b(logged|documented|photographed)\b/i.test(c.content)
          ? "documentation"
          : c.category === "witness_statement"
            ? "reference_to_earlier_event"
            : "occurrence");

    candidates.push({ parsed, entry: c, role });
  }

  // True chronological sort:
  // Bucket 0: ALL events with a numeric `start_minutes` (exact, approximate, AND interval interleaved by time!)
  // Bucket 1: Relative events without numeric clock anchor
  // Bucket 2: Undated / unknown-time events
  const precisionTieOrder: Record<string, number> = {
    exact: 0,
    interval: 1,
    approximate: 2,
    relative: 3,
    unknown: 4,
  };

  candidates.sort((a, b) => {
    const aHasMin = a.parsed.start_minutes !== null;
    const bHasMin = b.parsed.start_minutes !== null;
    if (aHasMin && bHasMin) {
      if (a.parsed.start_minutes! !== b.parsed.start_minutes!) {
        return a.parsed.start_minutes! - b.parsed.start_minutes!;
      }
      const aEnd = a.parsed.end_minutes ?? a.parsed.start_minutes!;
      const bEnd = b.parsed.end_minutes ?? b.parsed.start_minutes!;
      if (aEnd !== bEnd) return aEnd - bEnd;
      const pDiff = precisionTieOrder[a.parsed.precision] - precisionTieOrder[b.parsed.precision];
      if (pDiff !== 0) return pDiff;
      return a.entry.context_id.localeCompare(b.entry.context_id);
    }
    if (aHasMin !== bHasMin) return aHasMin ? -1 : 1;
    const pDiff = precisionTieOrder[a.parsed.precision] - precisionTieOrder[b.parsed.precision];
    if (pDiff !== 0) return pDiff;
    return a.entry.context_id.localeCompare(b.entry.context_id);
  });

  const events: UnifiedTimelineEvent[] = candidates.map(({ parsed, entry, role }, idx) => {
    const bucket = parsed.start_minutes !== null ? "0" : parsed.precision === "relative" ? "1" : "2";
    const minStr = parsed.start_minutes !== null ? String(parsed.start_minutes).padStart(5, "0") : "99999";
    return {
      ref: `timeline.T${idx + 1}`,
      time_label: parsed.time_label,
      precision: parsed.precision,
      sort_key: `${bucket}_${minStr}_${precisionTieOrder[parsed.precision]}_${entry.context_id}`,
      start_minutes: parsed.start_minutes,
      end_minutes: parsed.end_minutes,
      description: entry.content,
      source_ref: entry.source_ref,
      attribution: entry.attribution,
      context_id: entry.context_id,
      is_unresolved_window: parsed.is_unresolved_window,
      event_time_role: role,
      verification_status: entry.verification_status ?? "investigator_reviewed",
    };
  });

  // Identify genuinely conflicting overlapping intervals (NOT every routine co-occurring event!)
  const overlapping_pairs: Array<[string, string]> = [];
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < events.length; j++) {
      const a = events[i];
      const b = events[j];
      if (a.start_minutes === null || b.start_minutes === null) continue;
      // Only flag overlap if at least one is a range/interval or opposite state claims by different sources
      const aEnd = a.end_minutes ?? a.start_minutes;
      const bEnd = b.end_minutes ?? b.start_minutes;
      const overlaps = a.start_minutes <= bEnd && b.start_minutes <= aEnd;
      if (!overlaps) continue;
      const diffAttribution =
        (a.attribution ?? "").toLowerCase() !== (b.attribution ?? "").toLowerCase();
      const textA = a.description.toLowerCase();
      const textB = b.description.toLowerCase();
      const negA = /\b(no\s+movement|locked|empty|unoccupied|quiet|closed|alone|never\s+entered|already\s+left)\b/.test(textA);
      const posB = /\b(moving|movement|inside|open|opened|entered|argument|altercation|shouting|fighting|struggle|present)\b/.test(textB);
      const negB = /\b(no\s+movement|locked|empty|unoccupied|quiet|closed|alone|never\s+entered|already\s+left)\b/.test(textB);
      const posA = /\b(moving|movement|inside|open|opened|entered|argument|altercation|shouting|fighting|struggle|present)\b/.test(textA);

      if (diffAttribution && ((negA && posB) || (negB && posA))) {
        overlapping_pairs.push([a.ref, b.ref]);
      }
    }
  }

  return { events, overlapping_pairs };
}
