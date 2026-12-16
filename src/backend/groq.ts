/**
 * Live Groq Analytical Engine (Module 1 Tier B + 7-Stage Validator + Semantic Gate)
 * and Live Groq Verbatim-Grounded Context Extractor (Module 5).
 *
 * Ported faithfully from docs/LLM_MODULE_HANDOVER.md & docs/CASE_CONTEXT_TIMELINE_HANDOVER.md:
 * - Server-side only: GROQ_API_KEY read exclusively from process.env (never exposed to browser)
 * - 1-category-per-call isolation: spatial_inconsistency, timeline_contradiction, contextual_contradiction
 * - Semantic Gate skips ineligible categories before any LLM call
 * - 7-Stage Defense-in-Depth Validator blocks hallucinated refs, guilt attribution, and speculation
 * - Context extraction enforces strict verbatim source_excerpt containment in the note text
 */

import { CONTEXT_CATEGORIES, type ContextCategory, type ExtractedCandidateDraft } from "./analysis.ts";

export type AnalysisCategory =
  | "spatial_inconsistency"
  | "timeline_contradiction"
  | "contextual_contradiction";

export const ALL_ANALYSIS_CATEGORIES: AnalysisCategory[] = [
  "spatial_inconsistency",
  "timeline_contradiction",
  "contextual_contradiction",
];

const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

export function isGroqConfigured(): boolean {
  return Boolean(process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim().length > 0);
}

export function getGroqModelName(): string {
  return (process.env.LLM_MODEL || DEFAULT_GROQ_MODEL).trim();
}

export interface SemanticGateCaseContext {
  case: { id: string; title: string; type: string; location?: string };
  photos: Array<{ ref: string; room: string; standpoint?: string }>;
  detections: Array<{ ref: string; photo_id: string; label: string; disposition: string }>;
  evidence: Array<{ ref: string; label: string; description: string; photo_refs: string[] }>;
  notes: Array<{ ref: string; note_type: string; author: string; text: string }>;
  timeline: Array<{ ref: string; time_label: string; precision: string; description: string; source_ref?: string | null }>;
  spatial_summary: string[];
  valid_refs: Set<string>;
}

export interface SemanticGateReport {
  eligible: AnalysisCategory[];
  ineligible: Array<{ category: AnalysisCategory; reason: string }>;
}

/**
 * Deterministic Semantic Gate (Module 1): determines which of the 3 analytical
 * categories have sufficient cross-source evidence to warrant a Tier B LLM call.
 */
export function evaluateSemanticGate(
  ctx: SemanticGateCaseContext,
  requested: AnalysisCategory[] = ALL_ANALYSIS_CATEGORIES
): SemanticGateReport {
  const eligible: AnalysisCategory[] = [];
  const ineligible: Array<{ category: AnalysisCategory; reason: string }> = [];

  for (const cat of requested) {
    if (cat === "spatial_inconsistency") {
      const hasSpatial = ctx.spatial_summary.length > 0 || ctx.evidence.length > 0;
      const hasNarrative = ctx.notes.length > 0 || ctx.photos.length > 1;
      if (hasSpatial && hasNarrative) {
        eligible.push(cat);
      } else {
        ineligible.push({
          category: cat,
          reason: "Requires both spatial/evidence coordinates and scene notes or multiple viewpoints.",
        });
      }
    } else if (cat === "timeline_contradiction") {
      if (ctx.timeline.length >= 2 || (ctx.timeline.length >= 1 && ctx.notes.length >= 2)) {
        eligible.push(cat);
      } else {
        ineligible.push({
          category: cat,
          reason: "Requires at least two confirmed timeline events or multiple temporal field notes.",
        });
      }
    } else if (cat === "contextual_contradiction") {
      const sourceCount =
        (ctx.notes.length > 0 ? 1 : 0) +
        (ctx.evidence.length > 0 ? 1 : 0) +
        (ctx.timeline.length > 0 ? 1 : 0);
      if (sourceCount >= 2 || ctx.notes.length >= 2) {
        eligible.push(cat);
      } else {
        ineligible.push({
          category: cat,
          reason: "Requires at least two independent narrative or physical evidence sources.",
        });
      }
    }
  }

  return { eligible, ineligible };
}

export interface ValidatedTierBSuggestion {
  suggestion_id: string;
  type: AnalysisCategory;
  severity: "high" | "medium" | "low";
  title: string;
  summary: string;
  evidence_refs: string[];
  alternative_explanation: string;
  human_verification_needed: string;
  source_engine: string;
}

export interface ValidatorOutcome {
  accepted: ValidatedTierBSuggestion[];
  rejected: Array<{ raw: unknown; stage: string; reason: string }>;
}

const FORBIDDEN_GUILT_PATTERNS = [
  /\b(is|was|are)\s+guilty\b/i,
  /\bcommitted\s+the\s+(crime|murder|burglary|homicide|assault)\b/i,
  /\bperpetrator\s+(is|was)\b/i,
  /\bproves\s+(beyond|conclusively|that\s+\w+\s+killed)\b/i,
  /\bsuspect\s+profile\b/i,
  /\blikely\s+killer\b/i,
];

/**
 * 7-Stage Defense-in-Depth Validator Gate (docs/LLM_MODULE_HANDOVER.md):
 * 1) Structural schema & required strings
 * 2) Category lock (must match requested category)
 * 3) Severity normalization
 * 4) Strict dotted-ref existence check against actual case records (zero hallucinated refs)
 * 5) Guilt attribution / suspect profiling / legal conclusion rejection
 * 6) Mandatory non-empty alternative_explanation & human_verification_needed
 * 7) Deduplication across normalized title + sorted ref signature
 */
export function validateTierBSuggestions(
  rawList: unknown[],
  expectedCategory: AnalysisCategory,
  validRefs: Set<string>,
  sourceEngine: string,
  startSeq = 1
): ValidatorOutcome {
  const accepted: ValidatedTierBSuggestion[] = [];
  const rejected: Array<{ raw: unknown; stage: string; reason: string }> = [];
  const seenSignatures = new Set<string>();
  let seq = startSeq;

  for (const raw of rawList) {
    if (!raw || typeof raw !== "object") {
      rejected.push({ raw, stage: "S1_schema", reason: "Suggestion must be a JSON object." });
      continue;
    }
    const obj = raw as Record<string, unknown>;
    const title = String(obj.title ?? "").trim();
    const summary = String(obj.summary ?? "").trim();
    if (!title || summary.length < 15) {
      rejected.push({ raw, stage: "S1_schema", reason: "Missing title or substantive summary." });
      continue;
    }

    // Stage 2: Category lock
    const rawType = String(obj.type ?? expectedCategory).trim();
    if (rawType !== expectedCategory) {
      rejected.push({
        raw,
        stage: "S2_category_lock",
        reason: `Returned category '${rawType}' does not match isolated category '${expectedCategory}'.`,
      });
      continue;
    }

    // Stage 3: Severity normalization
    const sevRaw = String(obj.severity ?? "medium").toLowerCase().trim();
    const severity: "high" | "medium" | "low" =
      sevRaw === "high" || sevRaw === "medium" || sevRaw === "low" ? sevRaw : "medium";

    // Stage 4: Strict dotted-reference existence check
    const refsRaw = Array.isArray(obj.evidence_refs) ? obj.evidence_refs : [];
    const cleanedRefs = Array.from(
      new Set(refsRaw.map((r) => String(r || "").trim()).filter((r) => r.length > 0))
    );
    if (cleanedRefs.length === 0) {
      rejected.push({ raw, stage: "S4_ref_grounding", reason: "Zero evidence_refs cited." });
      continue;
    }
    const hallucinated = cleanedRefs.filter((r) => !validRefs.has(r));
    if (hallucinated.length > 0) {
      rejected.push({
        raw,
        stage: "S4_ref_grounding",
        reason: `Hallucinated or non-existent refs rejected: ${hallucinated.join(", ")}`,
      });
      continue;
    }

    // Stage 5: Forbidden guilt attribution / profiling filter
    const combinedText = `${title} ${summary} ${String(obj.alternative_explanation ?? "")} ${String(
      obj.human_verification_needed ?? ""
    )}`;
    const forbiddenHit = FORBIDDEN_GUILT_PATTERNS.find((pat) => pat.test(combinedText));
    if (forbiddenHit) {
      rejected.push({
        raw,
        stage: "S5_forensic_safety",
        reason: "Blocked guilt attribution, suspect profiling, or conclusive legal claim.",
      });
      continue;
    }

    // Stage 6: Mandatory alternative explanation & human verification step
    const alt = String(obj.alternative_explanation ?? "").trim();
    const verify = String(obj.human_verification_needed ?? obj.suggested_action ?? "").trim();
    if (alt.length < 10 || verify.length < 10) {
      rejected.push({
        raw,
        stage: "S6_completeness",
        reason: "Missing substantive alternative_explanation or human_verification_needed.",
      });
      continue;
    }

    // Stage 7: Deduplication
    const sig = `${expectedCategory}|${cleanedRefs.slice().sort().join(",")}|${title.toLowerCase().slice(0, 48)}`;
    if (seenSignatures.has(sig)) {
      rejected.push({ raw, stage: "S7_deduplication", reason: "Duplicate advisory suggestion." });
      continue;
    }
    seenSignatures.add(sig);

    accepted.push({
      suggestion_id: `S${String(seq++).padStart(3, "0")}`,
      type: expectedCategory,
      severity,
      title,
      summary,
      evidence_refs: cleanedRefs,
      alternative_explanation: alt,
      human_verification_needed: verify,
      source_engine: sourceEngine,
    });
  }

  return { accepted, rejected };
}

export function sanitizeGroqError(text: string): string {
  const key = process.env.GROQ_API_KEY?.trim();
  if (key && key.length >= 6) {
    return text.split(key).join("[REDACTED_GROQ_KEY]");
  }
  return text;
}

function parseRetryDelayMs(res: Response, attempt: number): number {
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter) {
    const sec = Number(retryAfter);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(12_000, Math.round(sec * 1000) + 250);
    }
  }
  return Math.min(10_000, 1500 * Math.pow(2, attempt) + Math.round(Math.random() * 400));
}

export async function callGroqJson(params: {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ parsed: Record<string, unknown>; model: string }> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not configured on the server.");
  }
  const model = getGroqModelName();
  const fetcher = params.fetchImpl ?? fetch;

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 50_000);
    try {
      const res = await fetcher(GROQ_CHAT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: params.temperature ?? 0.1,
          max_tokens: params.maxTokens ?? 4096,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: params.systemPrompt },
            { role: "user", content: params.userPrompt },
          ],
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 429 && attempt < 2) {
        await new Promise((r) => setTimeout(r, parseRetryDelayMs(res, attempt)));
        continue;
      }
      if (!res.ok) {
        const bodyTxt = sanitizeGroqError(await res.text().catch(() => ""));
        throw new Error(`Groq HTTP ${res.status}: ${bodyTxt.slice(0, 260)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error("Groq returned empty completion content.");
      const parsed = JSON.parse(content) as Record<string, unknown>;
      return { parsed, model };
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < 2 && /abort|429|rate|network|fetch|503|502/i.test(lastError.message)) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  throw lastError ?? new Error("Groq API call failed.");
}

export interface GroqChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

export interface GroqToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export async function callGroqChat(params: {
  messages: GroqChatMessage[];
  tools?: GroqToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  message: GroqChatMessage;
  model: string;
  rate_limited?: boolean;
}> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not configured on the server.");
  }
  const model = getGroqModelName();
  const fetcher = params.fetchImpl ?? fetch;

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const payload: Record<string, unknown> = {
        model,
        temperature: params.temperature ?? 0.2,
        max_tokens: params.maxTokens ?? 1800,
        messages: params.messages,
      };
      if (params.tools && params.tools.length > 0) {
        payload.tools = params.tools;
        payload.tool_choice = "auto";
      }

      const res = await fetcher(GROQ_CHAT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 429 && attempt < 2) {
        await new Promise((r) => setTimeout(r, parseRetryDelayMs(res, attempt)));
        continue;
      }
      if (!res.ok) {
        const bodyTxt = sanitizeGroqError(await res.text().catch(() => ""));
        throw new Error(`Groq HTTP ${res.status}: ${bodyTxt.slice(0, 260)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: GroqChatMessage }>;
      };
      const msg = data.choices?.[0]?.message;
      if (!msg) throw new Error("Groq returned empty assistant message.");
      return { message: msg, model };
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < 2 && /abort|429|rate|network|fetch|503|502/i.test(lastError.message)) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  throw lastError ?? new Error("Groq chat API call failed.");
}

const CATEGORY_GUIDANCE: Record<AnalysisCategory, string> = {
  spatial_inconsistency:
    "Identify ONLY concrete spatial or physical-location discrepancies between mapped evidence coordinates, photographic vantage points, and narrative field notes. Ignore pure timeline or non-spatial issues.",
  timeline_contradiction:
    "Identify ONLY concrete temporal contradictions, overlapping incompatible witness accounts, or sequence impossibilities across confirmed timeline entries and notes.",
  contextual_contradiction:
    "Identify ONLY concrete factual or contextual inconsistencies across witness accounts, physical evidence records, and scene observations (e.g., entry/exit claims vs. physical state).",
};

export interface TierBRunOutcome {
  suggestions: ValidatedTierBSuggestion[];
  completed_categories: AnalysisCategory[];
  ineligible_categories: Array<{ category: AnalysisCategory; reason: string }>;
  failed_categories: Array<{ category: AnalysisCategory; error: string }>;
  rejected_by_validator: number;
  model: string;
}

/**
 * Executes 1-category-per-call live Groq Tier B analysis gated by the deterministic
 * Semantic Gate and audited by the 7-Stage Validator Gate.
 */
export async function runLiveGroqTierB(params: {
  context: SemanticGateCaseContext;
  categories?: AnalysisCategory[];
  fetchImpl?: typeof fetch;
}): Promise<TierBRunOutcome> {
  const requested = params.categories?.length ? params.categories : ALL_ANALYSIS_CATEGORIES;
  const gate = evaluateSemanticGate(params.context, requested);
  const completed: AnalysisCategory[] = [];
  const failed: Array<{ category: AnalysisCategory; error: string }> = [];
  const allAccepted: ValidatedTierBSuggestion[] = [];
  let rejectedCount = 0;
  let modelUsed = getGroqModelName();

  const allowedRefList = Array.from(params.context.valid_refs).sort();
  const compactContext = {
    case: params.context.case,
    photos: params.context.photos,
    evidence: params.context.evidence,
    spatial_summary: params.context.spatial_summary,
    timeline: params.context.timeline,
    notes: params.context.notes,
    valid_refs_allowlist: allowedRefList,
  };

  for (const cat of gate.eligible) {
    const systemPrompt = [
      "You are an impartial forensic consistency review assistant operating under strict evidentiary boundaries.",
      "Rules:",
      "1. NEVER attribute guilt, name a perpetrator, profile suspects, or assert conclusions of fact.",
      "2. ONLY cite exact references present in `valid_refs_allowlist`. Never invent IDs.",
      "3. Return strictly valid JSON: { \"suggestions\": [ { \"type\": \"" +
        cat +
        "\", \"severity\": \"high|medium|low\", \"title\": \"...\", \"summary\": \"...\", \"evidence_refs\": [\"...\"], \"alternative_explanation\": \"...\", \"human_verification_needed\": \"...\" } ] }.",
      "4. If no genuine inconsistency exists for this category, return { \"suggestions\": [] }.",
      CATEGORY_GUIDANCE[cat],
    ].join("\n");

    const userPrompt = `Analyze ONLY category "${cat}" for this case context:\n${JSON.stringify(
      compactContext,
      null,
      2
    )}`;

    try {
      const { parsed, model } = await callGroqJson({
        systemPrompt,
        userPrompt,
        fetchImpl: params.fetchImpl,
      });
      modelUsed = model;
      const rawArr = Array.isArray(parsed.suggestions) ? parsed.suggestions : [];
      const validated = validateTierBSuggestions(
        rawArr,
        cat,
        params.context.valid_refs,
        `Groq Live (${model})`,
        allAccepted.length + 1
      );
      allAccepted.push(...validated.accepted);
      rejectedCount += validated.rejected.length;
      completed.push(cat);
    } catch (err) {
      failed.push({
        category: cat,
        error: sanitizeGroqError(err instanceof Error ? err.message : String(err)),
      });
    }
  }

  return {
    suggestions: allAccepted,
    completed_categories: completed,
    ineligible_categories: gate.ineligible,
    failed_categories: failed,
    rejected_by_validator: rejectedCount,
    model: modelUsed,
  };
}

/**
 * Module 5 Live Groq Structured Context Extractor with strict verbatim source_excerpt verification.
 * Any extracted item whose `source_excerpt` does not appear verbatim in the note text is discarded.
 */
export async function extractCandidatesWithGroq(params: {
  noteText: string;
  noteType: string;
  author: string;
  fetchImpl?: typeof fetch;
}): Promise<{ candidates: ExtractedCandidateDraft[]; model: string; rejected_ungrounded: number }> {
  const systemPrompt = [
    "You extract structured investigative facts from a single crime scene field note.",
    `Allowed categories: ${CONTEXT_CATEGORIES.join(", ")}.`,
    "CRITICAL GROUNDING RULE: Every item's `source_excerpt` MUST be an exact, verbatim substring copied character-for-character from the input note text.",
    "Preserve uncertainty explicitly; never fabricate times, speakers, or biological identifications.",
    "Return strictly valid JSON: { \"candidates\": [ { \"category\": \"...\", \"content\": \"...\", \"source_excerpt\": \"...\", \"attribution\": \"...\", \"temporal_expression\": \"string or null\" } ] }",
  ].join("\n");

  const userPrompt = `Note type: ${params.noteType}\nAuthor: ${params.author}\nNote text:\n"""\n${params.noteText}\n"""`;

  const { parsed, model } = await callGroqJson({
    systemPrompt,
    userPrompt,
    fetchImpl: params.fetchImpl,
  });

  const rawItems = Array.isArray(parsed.candidates) ? parsed.candidates : [];
  const accepted: ExtractedCandidateDraft[] = [];
  let rejectedUngrounded = 0;

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const excerpt = String(obj.source_excerpt ?? "").trim();
    const content = String(obj.content ?? "").trim();
    if (!excerpt || !content || !params.noteText.includes(excerpt)) {
      rejectedUngrounded += 1;
      continue;
    }
    const rawCat = String(obj.category ?? "observation").trim();
    const category: ContextCategory = (CONTEXT_CATEGORIES as readonly string[]).includes(rawCat)
      ? (rawCat as ContextCategory)
      : "observation";
    const attribution = String(obj.attribution ?? params.author).trim() || params.author;
    const temporal =
      obj.temporal_expression && String(obj.temporal_expression).trim()
        ? String(obj.temporal_expression).trim()
        : null;

    accepted.push({
      category,
      content,
      source_excerpt: excerpt,
      attribution,
      temporal_expression: temporal,
    });
  }

  return { candidates: accepted, model, rejected_ungrounded: rejectedUngrounded };
}
