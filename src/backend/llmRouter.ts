/**
 * Multi-Provider Inference Failover Router (Server-Side Only).
 *
 * Executes LLM JSON, Chat, and Streaming Chat calls invisibly across configured
 * inference providers in strict priority order:
 *   1. Groq (openai/gpt-oss-120b) — GROQ_API_KEY
 *   2. Cloudflare Workers AI (@cf/openai/gpt-oss-120b) — CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN
 *   3. Google Gemini (gemini-3.6-flash via @google/genai Interactions API) — GEMINI_API_KEY
 *   4. NVIDIA NIM (nvidia/nemotron-3-ultra-550b-a55b) — NVIDIA_API_KEY
 */

import { GoogleGenAI } from "@google/genai";

export type LlmProviderId = "groq" | "cloudflare" | "gemini" | "nvidia";

export interface LlmChatMessage {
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

export interface LlmToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmChatResponse {
  message: LlmChatMessage;
  model: string;
  provider?: LlmProviderId;
  finish_reason: string | null;
  rate_limited?: boolean;
}

export type GeminiInvoker = (params: {
  model: string;
  systemInstruction?: string;
  messages: LlmChatMessage[];
  tools?: LlmToolDefinition[];
  jsonMode?: boolean;
  maxTokens: number;
  temperature: number;
  stream?: boolean;
  onToken?: (delta: string) => void;
}) => Promise<{
  text: string | null;
  toolCalls: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  finishReason: string | null;
}>;

const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";

const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";
const DEFAULT_CLOUDFLARE_MODEL = "@cf/openai/gpt-oss-120b";
const DEFAULT_GEMINI_MODEL = "gemini-3.6-flash";
const DEFAULT_NVIDIA_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";

function nonEmptyEnv(name: string): string {
  return (process.env[name] ?? "").trim();
}

export function getProviderConfigs(): Array<{
  provider: LlmProviderId;
  model: string;
  configured: boolean;
}> {
  const groqKey = nonEmptyEnv("GROQ_API_KEY");
  const cfAcct = nonEmptyEnv("CLOUDFLARE_ACCOUNT_ID");
  const cfToken = nonEmptyEnv("CLOUDFLARE_API_TOKEN");
  const geminiKey = nonEmptyEnv("GEMINI_API_KEY");
  const nvidiaKey = nonEmptyEnv("NVIDIA_API_KEY");

  return [
    {
      provider: "groq",
      model: nonEmptyEnv("LLM_MODEL") || DEFAULT_GROQ_MODEL,
      configured: groqKey.length > 0,
    },
    {
      provider: "cloudflare",
      model: nonEmptyEnv("CLOUDFLARE_LLM_MODEL") || DEFAULT_CLOUDFLARE_MODEL,
      configured: cfAcct.length > 0 && cfToken.length > 0,
    },
    {
      provider: "gemini",
      model: nonEmptyEnv("GEMINI_MODEL") || DEFAULT_GEMINI_MODEL,
      configured: geminiKey.length > 0,
    },
    {
      provider: "nvidia",
      model: nonEmptyEnv("NVIDIA_MODEL") || DEFAULT_NVIDIA_MODEL,
      configured: nvidiaKey.length > 0,
    },
  ];
}

export function getConfiguredProviders(): LlmProviderId[] {
  return getProviderConfigs()
    .filter((c) => c.configured)
    .map((c) => c.provider);
}

export function isAnyLlmConfigured(): boolean {
  return getConfiguredProviders().length > 0;
}

export function getPrimaryLlmModelName(): string {
  const first = getProviderConfigs().find((c) => c.configured);
  return first?.model || (nonEmptyEnv("LLM_MODEL") || DEFAULT_GROQ_MODEL);
}

export function getMissingLlmEnvVars(): string[] {
  const missing: string[] = [];
  if (!nonEmptyEnv("GROQ_API_KEY")) missing.push("GROQ_API_KEY");
  if (!nonEmptyEnv("CLOUDFLARE_ACCOUNT_ID")) missing.push("CLOUDFLARE_ACCOUNT_ID");
  if (!nonEmptyEnv("CLOUDFLARE_API_TOKEN")) missing.push("CLOUDFLARE_API_TOKEN");
  if (!nonEmptyEnv("GEMINI_API_KEY")) missing.push("GEMINI_API_KEY");
  if (!nonEmptyEnv("NVIDIA_API_KEY")) missing.push("NVIDIA_API_KEY");
  return missing;
}

export function sanitizeLlmError(text: string): string {
  let out = text;
  const secrets: Array<[string, string]> = [
    ["GROQ_API_KEY", "[REDACTED_GROQ_KEY]"],
    ["CLOUDFLARE_API_TOKEN", "[REDACTED_CF_TOKEN]"],
    ["CLOUDFLARE_ACCOUNT_ID", "[REDACTED_CF_ACCOUNT]"],
    ["GEMINI_API_KEY", "[REDACTED_GEMINI_KEY]"],
    ["NVIDIA_API_KEY", "[REDACTED_NVIDIA_KEY]"],
    ["ROBOFLOW_API_KEY", "[REDACTED_ROBOFLOW_KEY]"],
  ];
  for (const [envName, label] of secrets) {
    const val = nonEmptyEnv(envName);
    if (val && val.length >= 6) {
      out = out.split(val).join(label);
    }
  }
  return out;
}

function parseRetryDelayMs(res: Response, attempt: number): number {
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter) {
    const sec = Number(retryAfter);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(15_000, Math.round(sec * 1000) + 200);
    }
  }
  return Math.min(6_000, 1000 * Math.pow(2, attempt) + Math.round(Math.random() * 250));
}

export function extractJsonFromText(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Empty JSON completion content.");
  }
  try {
    const direct = JSON.parse(trimmed) as unknown;
    if (direct && typeof direct === "object" && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // Fall through to fence/brace extraction
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    try {
      const parsed = JSON.parse(fenced[1].trim()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through to brace scan
    }
  }

  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const candidate = trimmed.slice(start, end + 1);
    const parsed = JSON.parse(candidate) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  }
  throw new Error("Model output did not contain a valid JSON object.");
}

function getOpenAiEndpointForProvider(provider: "groq" | "cloudflare" | "nvidia"): {
  url: string;
  apiKey: string;
  model: string;
  label: string;
} {
  if (provider === "groq") {
    return {
      url: GROQ_CHAT_URL,
      apiKey: nonEmptyEnv("GROQ_API_KEY"),
      model: nonEmptyEnv("LLM_MODEL") || DEFAULT_GROQ_MODEL,
      label: "Groq",
    };
  }
  if (provider === "cloudflare") {
    const acct = nonEmptyEnv("CLOUDFLARE_ACCOUNT_ID");
    return {
      url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(acct)}/ai/v1/chat/completions`,
      apiKey: nonEmptyEnv("CLOUDFLARE_API_TOKEN"),
      model: nonEmptyEnv("CLOUDFLARE_LLM_MODEL") || DEFAULT_CLOUDFLARE_MODEL,
      label: "Cloudflare",
    };
  }
  return {
    url: NVIDIA_CHAT_URL,
    apiKey: nonEmptyEnv("NVIDIA_API_KEY"),
    model: nonEmptyEnv("NVIDIA_MODEL") || DEFAULT_NVIDIA_MODEL,
    label: "NVIDIA",
  };
}

async function callOpenAiJsonSingleProvider(params: {
  provider: "groq" | "cloudflare" | "nvidia";
  systemPrompt: string;
  userPrompt: string;
  maxTokens: number;
  temperature: number;
  hasBackupProvider: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ parsed: Record<string, unknown>; model: string; provider: LlmProviderId }> {
  const cfg = getOpenAiEndpointForProvider(params.provider);
  const fetcher = params.fetchImpl ?? fetch;
  const maxAttempts = params.hasBackupProvider ? 1 : 3;

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 50_000);
    try {
      const res = await fetcher(cfg.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          temperature: params.temperature,
          max_tokens: params.maxTokens,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: params.systemPrompt },
            { role: "user", content: params.userPrompt },
          ],
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 429 && attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, parseRetryDelayMs(res, attempt)));
        continue;
      }
      if (!res.ok) {
        const bodyTxt = sanitizeLlmError(await res.text().catch(() => ""));
        throw new Error(`${cfg.label} HTTP ${res.status}: ${bodyTxt.slice(0, 240)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error(`${cfg.label} returned empty completion content.`);
      const parsed = extractJsonFromText(content);
      return { parsed, model: cfg.model, provider: params.provider };
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err : new Error(sanitizeLlmError(String(err)));
      if (attempt < maxAttempts - 1 && /abort|429|rate|network|fetch|503|502/i.test(lastError.message)) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  throw lastError ?? new Error(`${cfg.label} JSON request failed.`);
}

async function callOpenAiChatSingleProvider(params: {
  provider: "groq" | "cloudflare" | "nvidia";
  messages: LlmChatMessage[];
  tools?: LlmToolDefinition[];
  maxTokens: number;
  temperature: number;
  hasBackupProvider: boolean;
  fetchImpl?: typeof fetch;
}): Promise<LlmChatResponse> {
  const cfg = getOpenAiEndpointForProvider(params.provider);
  const fetcher = params.fetchImpl ?? fetch;
  const maxAttempts = params.hasBackupProvider ? 1 : 3;

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 55_000);
    try {
      const payload: Record<string, unknown> = {
        model: cfg.model,
        temperature: params.temperature,
        max_tokens: params.maxTokens,
        messages: params.messages,
      };
      if (params.tools && params.tools.length > 0) {
        payload.tools = params.tools;
        payload.tool_choice = "auto";
      }

      const res = await fetcher(cfg.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 429 && attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, parseRetryDelayMs(res, attempt)));
        continue;
      }
      if (!res.ok) {
        const bodyTxt = sanitizeLlmError(await res.text().catch(() => ""));
        throw new Error(`${cfg.label} HTTP ${res.status}: ${bodyTxt.slice(0, 240)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{
          message?: LlmChatMessage;
          finish_reason?: string | null;
        }>;
      };
      const choice = data.choices?.[0];
      const msg = choice?.message;
      if (!msg) throw new Error(`${cfg.label} returned empty assistant message.`);
      return {
        message: msg,
        model: cfg.model,
        provider: params.provider,
        finish_reason: choice?.finish_reason ?? null,
      };
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err : new Error(sanitizeLlmError(String(err)));
      if (attempt < maxAttempts - 1 && /abort|429|rate|network|fetch|503|502/i.test(lastError.message)) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  throw lastError ?? new Error(`${cfg.label} chat request failed.`);
}

async function callOpenAiStreamSingleProvider(params: {
  provider: "groq" | "cloudflare" | "nvidia";
  messages: LlmChatMessage[];
  tools?: LlmToolDefinition[];
  maxTokens: number;
  temperature: number;
  hasBackupProvider: boolean;
  fetchImpl?: typeof fetch;
  onToken?: (delta: string) => void;
}): Promise<LlmChatResponse & { emittedTokens: number }> {
  const cfg = getOpenAiEndpointForProvider(params.provider);
  const fetcher = params.fetchImpl ?? fetch;
  const maxAttempts = params.hasBackupProvider ? 1 : 3;

  let lastError: Error | null = null;
  let emittedTokens = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 65_000);
    try {
      const payload: Record<string, unknown> = {
        model: cfg.model,
        temperature: params.temperature,
        max_tokens: params.maxTokens,
        stream: true,
        messages: params.messages,
      };
      if (params.tools && params.tools.length > 0) {
        payload.tools = params.tools;
        payload.tool_choice = "auto";
      }

      const res = await fetcher(cfg.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (res.status === 429 && attempt < maxAttempts - 1) {
        clearTimeout(timer);
        await new Promise((r) => setTimeout(r, parseRetryDelayMs(res, attempt)));
        continue;
      }
      if (!res.ok) {
        clearTimeout(timer);
        const bodyTxt = sanitizeLlmError(await res.text().catch(() => ""));
        throw new Error(`${cfg.label} HTTP ${res.status}: ${bodyTxt.slice(0, 240)}`);
      }
      if (!res.body) {
        clearTimeout(timer);
        throw new Error(`${cfg.label} stream returned empty body.`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let content = "";
      let finishReason: string | null = null;
      const toolCallsMap = new Map<
        number,
        { id: string; type: "function"; function: { name: string; arguments: string } }
      >();

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line || !line.startsWith("data:")) return;
        const jsonPart = line.slice(5).trim();
        if (jsonPart === "[DONE]") return;
        try {
          const parsed = JSON.parse(jsonPart) as {
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
          };
          const choice = parsed.choices?.[0];
          if (!choice) return;
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice.delta;
          if (delta?.content) {
            content += delta.content;
            if (toolCallsMap.size === 0) {
              emittedTokens += 1;
              params.onToken?.(delta.content);
            }
          }
          if (Array.isArray(delta?.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = typeof tc.index === "number" ? tc.index : 0;
              const existing = toolCallsMap.get(idx) ?? {
                id: tc.id || `call_${idx}_${Date.now().toString(36)}`,
                type: "function" as const,
                function: { name: "", arguments: "" },
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.function.name += tc.function.name;
              if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
              toolCallsMap.set(idx, existing);
            }
          }
        } catch {
          // Ignore partial SSE chunk
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx: number;
        while ((nlIdx = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, nlIdx);
          buffer = buffer.slice(nlIdx + 1);
          processLine(line);
        }
      }
      if (buffer.trim()) processLine(buffer);
      clearTimeout(timer);

      const toolCalls = Array.from(toolCallsMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v);

      if (!content && toolCalls.length === 0) {
        throw new Error(`${cfg.label} stream completed with empty output.`);
      }

      return {
        message: {
          role: "assistant",
          content: content || null,
          tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        },
        model: cfg.model,
        provider: params.provider,
        finish_reason: finishReason,
        emittedTokens,
      };
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err : new Error(sanitizeLlmError(String(err)));
      if (
        emittedTokens === 0 &&
        attempt < maxAttempts - 1 &&
        /abort|429|rate|network|fetch|503|502/i.test(lastError.message)
      ) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  const errWithState = Object.assign(lastError ?? new Error(`${cfg.label} streaming failed.`), {
    emittedTokens,
  });
  throw errWithState;
}

function safeParseToolArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toGeminiInteractionSteps(messages: LlmChatMessage[]): {
  systemInstruction: string | undefined;
  steps: Array<Record<string, unknown>>;
} {
  const sysParts: string[] = [];
  const steps: Array<Record<string, unknown>> = [];

  for (const m of messages) {
    if (m.role === "system") {
      if (m.content) sysParts.push(m.content);
      continue;
    }
    if (m.role === "user") {
      steps.push({
        type: "user_input",
        content: [{ type: "text", text: m.content ?? "" }],
      });
      continue;
    }
    if (m.role === "assistant") {
      if (m.content) {
        steps.push({
          type: "model_output",
          content: [{ type: "text", text: m.content }],
        });
      }
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          steps.push({
            type: "function_call",
            id: tc.id,
            name: tc.function.name,
            arguments: safeParseToolArgs(tc.function.arguments),
          });
        }
      }
      continue;
    }
    if (m.role === "tool") {
      steps.push({
        type: "function_result",
        call_id: m.tool_call_id || "call_0",
        name: m.name,
        result: m.content ?? "",
      });
    }
  }

  return {
    systemInstruction: sysParts.length > 0 ? sysParts.join("\n\n") : undefined,
    steps,
  };
}

export const defaultGeminiInvoker: GeminiInvoker = async (params) => {
  const apiKey = nonEmptyEnv("GEMINI_API_KEY");
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { "User-Agent": "aistudio-build" },
    },
  });

  const { systemInstruction, steps } = toGeminiInteractionSteps(params.messages);
  const effectiveSystem = [systemInstruction, params.systemInstruction].filter(Boolean).join("\n\n") || undefined;

  const toolDecls = params.tools?.map((t) => ({
    type: "function" as const,
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters,
  }));

  const interactionParams: Record<string, unknown> = {
    model: params.model,
    input: steps.length === 1 && steps[0].type === "user_input"
      ? (steps[0].content as Array<{ type: "text"; text: string }>)[0]?.text ?? ""
      : steps,
    system_instruction: effectiveSystem,
    store: false,
    generation_config: {
      temperature: params.temperature,
      max_output_tokens: params.maxTokens,
    },
  };

  if (toolDecls && toolDecls.length > 0) {
    interactionParams.tools = toolDecls;
  }
  if (params.jsonMode) {
    interactionParams.response_format = { type: "text", mime_type: "application/json" };
  }

  if (params.stream) {
    const stream = await ai.interactions.create({
      ...(interactionParams as unknown as Parameters<typeof ai.interactions.create>[0]),
      stream: true as const,
    });

    let fullText = "";
    const toolCalls: Array<{
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }> = [];
    const argFragments = new Map<number, { id: string; name: string; argsText: string }>();
    let finishReason: string | null = "stop";

    for await (const ev of stream) {
      if (ev.event_type === "error") {
        throw new Error(sanitizeLlmError(JSON.stringify(ev)));
      }
      if (ev.event_type === "step.start" && ev.step.type === "function_call") {
        const fc = ev.step;
        argFragments.set(ev.index, {
          id: fc.id,
          name: fc.name,
          argsText: fc.arguments && Object.keys(fc.arguments).length > 0 ? JSON.stringify(fc.arguments) : "",
        });
      } else if (ev.event_type === "step.delta") {
        if (ev.delta.type === "text" && ev.delta.text) {
          fullText += ev.delta.text;
          if (argFragments.size === 0) {
            params.onToken?.(ev.delta.text);
          }
        } else if (ev.delta.type === "arguments_delta" && ev.delta.arguments) {
          const entry = argFragments.get(ev.index);
          if (entry) entry.argsText += ev.delta.arguments;
        }
      } else if (ev.event_type === "interaction.completed") {
        const inter = ev.interaction;
        if (inter.status === "incomplete" || inter.status === "requires_continuation") {
          finishReason = "length";
        }
        if (Array.isArray(inter.steps)) {
          for (const st of inter.steps) {
            if (st.type === "function_call") {
              toolCalls.push({
                id: st.id,
                type: "function",
                function: {
                  name: st.name,
                  arguments: JSON.stringify(st.arguments ?? {}),
                },
              });
            }
          }
        }
      }
    }

    if (toolCalls.length === 0 && argFragments.size > 0) {
      for (const [, v] of Array.from(argFragments.entries()).sort((a, b) => a[0] - b[0])) {
        toolCalls.push({
          id: v.id,
          type: "function",
          function: { name: v.name, arguments: v.argsText || "{}" },
        });
      }
    }

    return {
      text: fullText || null,
      toolCalls,
      finishReason,
    };
  }

  const nonStreamCall = ai.interactions.create({
    ...(interactionParams as unknown as Record<string, unknown>),
    stream: false,
  } as unknown as Parameters<typeof ai.interactions.create>[0]) as Promise<
    Awaited<ReturnType<typeof ai.interactions.create>> & {
      steps?: Array<{
        type: string;
        id?: string;
        name?: string;
        arguments?: Record<string, unknown>;
        content?: Array<{ type: string; text?: string }>;
      }>;
      output_text?: string;
      status?: string;
    }
  >;
  const interaction = await nonStreamCall;

  const toolCalls: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }> = [];
  const textParts: string[] = [];

  for (const st of interaction.steps ?? []) {
    if (st.type === "function_call" && st.name) {
      toolCalls.push({
        id: st.id ?? `call_${toolCalls.length}`,
        type: "function",
        function: {
          name: st.name,
          arguments: JSON.stringify(st.arguments ?? {}),
        },
      });
    } else if (st.type === "model_output" && Array.isArray(st.content)) {
      for (const c of st.content) {
        if (c.type === "text" && c.text) textParts.push(c.text);
      }
    }
  }

  const combinedText = (interaction.output_text || textParts.join("")).trim() || null;
  const finishReason =
    interaction.status === "incomplete" || interaction.status === "requires_continuation"
      ? "length"
      : "stop";

  return {
    text: combinedText,
    toolCalls,
    finishReason,
  };
};

export async function routeJsonCompletion(params: {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
  geminiInvoker?: GeminiInvoker;
}): Promise<{ parsed: Record<string, unknown>; model: string; provider: LlmProviderId }> {
  const configured = getProviderConfigs().filter((c) => c.configured);
  if (configured.length === 0) {
    throw new Error("No LLM inference provider is configured on the server.");
  }

  const errors: string[] = [];
  const hasBackup = configured.length > 1;
  const maxTokens = params.maxTokens ?? 4096;
  const temperature = params.temperature ?? 0.1;

  for (const cfg of configured) {
    try {
      if (cfg.provider === "gemini") {
        const invoke = params.geminiInvoker ?? defaultGeminiInvoker;
        const out = await invoke({
          model: cfg.model,
          systemInstruction: params.systemPrompt,
          messages: [{ role: "user", content: params.userPrompt }],
          jsonMode: true,
          maxTokens,
          temperature,
          stream: false,
        });
        const parsed = extractJsonFromText(out.text ?? "");
        return { parsed, model: cfg.model, provider: "gemini" };
      }

      return await callOpenAiJsonSingleProvider({
        provider: cfg.provider,
        systemPrompt: params.systemPrompt,
        userPrompt: params.userPrompt,
        maxTokens,
        temperature,
        hasBackupProvider: hasBackup,
        fetchImpl: params.fetchImpl,
      });
    } catch (err) {
      errors.push(`${cfg.provider}: ${sanitizeLlmError(err instanceof Error ? err.message : String(err))}`);
    }
  }

  throw new Error(`All configured LLM providers failed (${errors.join(" | ")})`);
}

export async function routeChatCompletion(params: {
  messages: LlmChatMessage[];
  tools?: LlmToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
  geminiInvoker?: GeminiInvoker;
}): Promise<LlmChatResponse> {
  const configured = getProviderConfigs().filter((c) => c.configured);
  if (configured.length === 0) {
    throw new Error("No LLM inference provider is configured on the server.");
  }

  const errors: string[] = [];
  const hasBackup = configured.length > 1;
  const maxTokens = params.maxTokens ?? 4096;
  const temperature = params.temperature ?? 0.35;

  for (const cfg of configured) {
    try {
      if (cfg.provider === "gemini") {
        const invoke = params.geminiInvoker ?? defaultGeminiInvoker;
        const out = await invoke({
          model: cfg.model,
          messages: params.messages,
          tools: params.tools,
          jsonMode: false,
          maxTokens,
          temperature,
          stream: false,
        });
        if (!out.text && out.toolCalls.length === 0) {
          throw new Error("Gemini returned empty assistant output.");
        }
        return {
          message: {
            role: "assistant",
            content: out.text,
            tool_calls: out.toolCalls.length > 0 ? out.toolCalls : undefined,
          },
          model: cfg.model,
          provider: "gemini",
          finish_reason: out.finishReason,
        };
      }

      return await callOpenAiChatSingleProvider({
        provider: cfg.provider,
        messages: params.messages,
        tools: params.tools,
        maxTokens,
        temperature,
        hasBackupProvider: hasBackup,
        fetchImpl: params.fetchImpl,
      });
    } catch (err) {
      errors.push(`${cfg.provider}: ${sanitizeLlmError(err instanceof Error ? err.message : String(err))}`);
    }
  }

  throw new Error(`All configured LLM providers failed (${errors.join(" | ")})`);
}

export async function routeChatStreamCompletion(params: {
  messages: LlmChatMessage[];
  tools?: LlmToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
  geminiInvoker?: GeminiInvoker;
  onToken?: (delta: string) => void;
}): Promise<LlmChatResponse> {
  const configured = getProviderConfigs().filter((c) => c.configured);
  if (configured.length === 0) {
    throw new Error("No LLM inference provider is configured on the server.");
  }

  const errors: string[] = [];
  const hasBackup = configured.length > 1;
  const maxTokens = params.maxTokens ?? 4096;
  const temperature = params.temperature ?? 0.35;

  for (const cfg of configured) {
    let localEmitted = 0;
    const wrappedOnToken = (delta: string) => {
      if (delta) localEmitted += 1;
      params.onToken?.(delta);
    };

    try {
      if (cfg.provider === "gemini") {
        const invoke = params.geminiInvoker ?? defaultGeminiInvoker;
        const out = await invoke({
          model: cfg.model,
          messages: params.messages,
          tools: params.tools,
          jsonMode: false,
          maxTokens,
          temperature,
          stream: true,
          onToken: wrappedOnToken,
        });
        if (!out.text && out.toolCalls.length === 0) {
          throw new Error("Gemini stream completed with empty output.");
        }
        return {
          message: {
            role: "assistant",
            content: out.text,
            tool_calls: out.toolCalls.length > 0 ? out.toolCalls : undefined,
          },
          model: cfg.model,
          provider: "gemini",
          finish_reason: out.finishReason,
        };
      }

      const res = await callOpenAiStreamSingleProvider({
        provider: cfg.provider,
        messages: params.messages,
        tools: params.tools,
        maxTokens,
        temperature,
        hasBackupProvider: hasBackup,
        fetchImpl: params.fetchImpl,
        onToken: wrappedOnToken,
      });
      return {
        message: res.message,
        model: res.model,
        provider: res.provider,
        finish_reason: res.finish_reason,
      };
    } catch (err) {
      const msg = sanitizeLlmError(err instanceof Error ? err.message : String(err));
      errors.push(`${cfg.provider}: ${msg}`);
      // Only fail over to next provider if no partial tokens were already emitted to client
      if (localEmitted > 0) {
        throw new Error(msg);
      }
    }
  }

  throw new Error(`All configured LLM providers failed (${errors.join(" | ")})`);
}
