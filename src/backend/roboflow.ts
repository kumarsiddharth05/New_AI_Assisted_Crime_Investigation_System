/**
 * Live Roboflow Serverless SAM 3 Concept-Segmentation Client (Module 2, Step R1/R2).
 *
 * Calls `POST https://serverless.roboflow.com/sam3/concept_segment` (server-side only),
 * dynamically batches prompts into <= 16 concepts per request, decodes COCO RLE / polygon
 * masks, enforces API-key non-leakage, and executes the deterministic 8-step post-processing
 * pipeline so machine candidates enter the workspace strictly as `unreviewed`.
 */

import {
  buildActiveVocabulary,
  decodeCocoRle,
  FORENSIC_VOCAB_VERSION,
  postprocessSam3Predictions,
  rasterizePolygonMask,
  type ProcessedSam3Candidate,
  type RawSam3Prediction,
} from "./forensicVocab.ts";

const DEFAULT_ROBOFLOW_SAM3_URL = "https://serverless.roboflow.com/sam3/concept_segment";
const ALLOWED_ROBOFLOW_HOSTS = new Set([
  "serverless.roboflow.com",
  "detect.roboflow.com",
  "outline.roboflow.com",
]);
const MAX_PROMPTS_PER_BATCH = 16;

export interface Sam3RunResult {
  backend: "roboflow_sam3";
  endpoint_host: string;
  vocabulary_version: string;
  prompts_sent: number;
  batch_count: number;
  raw_count: number;
  retained_count: number;
  suppressed_count: number;
  latency_ms: number;
  retained: ProcessedSam3Candidate[];
  suppressed: ProcessedSam3Candidate[];
}

export function isRoboflowConfigured(): boolean {
  return Boolean(process.env.ROBOFLOW_API_KEY && process.env.ROBOFLOW_API_KEY.trim().length > 0);
}

function getValidatedRoboflowUrl(): URL {
  const raw = (process.env.ROBOFLOW_SAM3_API_URL || DEFAULT_ROBOFLOW_SAM3_URL).trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Invalid ROBOFLOW_SAM3_API_URL configuration.");
  }
  if (parsed.protocol !== "https:" || !ALLOWED_ROBOFLOW_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `ROBOFLOW_SAM3_API_URL host '${parsed.hostname}' is not in the allowed Roboflow HTTPS host allowlist.`
    );
  }
  return parsed;
}

export function sanitizeSecret(text: string): string {
  const key = process.env.ROBOFLOW_API_KEY?.trim();
  let out = text;
  if (key && key.length >= 6) {
    out = out.split(key).join("[REDACTED_ROBOFLOW_KEY]");
  }
  return out.replace(/api_key=[^&\s"']+/gi, "api_key=[REDACTED]");
}

function extractBboxFromMask(
  mask: Uint8Array,
  width: number,
  height: number
): [number, number, number, number] | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const off = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[off + x] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return [minX, minY, maxX + 1, maxY + 1];
}

function parseRoboflowBatchResponse(
  payload: Record<string, unknown>,
  batchPrompts: string[],
  imageWidth: number,
  imageHeight: number,
  startSeq: number
): RawSam3Prediction[] {
  const rawOut: RawSam3Prediction[] = [];
  let seq = startSeq;

  // Handle Roboflow SAM 3 `prompt_results` format AND flat `predictions` format
  const promptResults = Array.isArray(payload.prompt_results) ? payload.prompt_results : null;
  const groups: Array<{ prompt: string; items: Array<Record<string, unknown>> }> = [];

  if (promptResults) {
    promptResults.forEach((entry, idx) => {
      const rec = (entry ?? {}) as Record<string, unknown>;
      const promptText =
        typeof rec.prompt === "string"
          ? rec.prompt
          : typeof (rec.prompt as Record<string, unknown>)?.text === "string"
            ? String((rec.prompt as Record<string, unknown>).text)
            : batchPrompts[idx] ?? "object";
      const items = Array.isArray(rec.predictions) ? (rec.predictions as Array<Record<string, unknown>>) : [];
      groups.push({ prompt: promptText, items });
    });
  } else if (Array.isArray(payload.predictions)) {
    const items = payload.predictions as Array<Record<string, unknown>>;
    for (const item of items) {
      const promptText = String(item.prompt ?? item.class ?? item.label ?? batchPrompts[0] ?? "object");
      groups.push({ prompt: promptText, items: [item] });
    }
  }

  for (const group of groups) {
    for (const pred of group.items) {
      const confidence = Number(pred.confidence ?? pred.score ?? 0);
      let mask: Uint8Array | null = null;

      // 1) Decode COCO RLE mask if returned (`rle` or `mask_rle` or `segmentation`)
      const rleObj = (pred.rle ?? pred.mask_rle ?? pred.segmentation) as
        | { counts?: string | number[]; size?: [number, number] }
        | undefined;
      if (rleObj && typeof rleObj === "object" && rleObj.counts !== undefined) {
        const h = Array.isArray(rleObj.size) ? Number(rleObj.size[0]) : imageHeight;
        const w = Array.isArray(rleObj.size) ? Number(rleObj.size[1]) : imageWidth;
        if (w === imageWidth && h === imageHeight) {
          mask = decodeCocoRle(rleObj.counts, h, w);
        }
      }

      // 2) Or rasterize polygon masks (`masks` or `points`)
      if (!mask && Array.isArray(pred.masks) && pred.masks.length > 0) {
        const polys: Array<Array<[number, number]>> = [];
        for (const ring of pred.masks as unknown[]) {
          if (Array.isArray(ring) && ring.length >= 3) {
            const pts: Array<[number, number]> = [];
            for (const pt of ring as unknown[]) {
              if (Array.isArray(pt) && pt.length >= 2) {
                pts.push([Number(pt[0]), Number(pt[1])]);
              } else if (pt && typeof pt === "object" && "x" in pt && "y" in pt) {
                pts.push([Number((pt as { x: number }).x), Number((pt as { y: number }).y)]);
              }
            }
            if (pts.length >= 3) polys.push(pts);
          }
        }
        if (polys.length > 0) {
          mask = rasterizePolygonMask(polys, imageWidth, imageHeight);
        }
      } else if (!mask && Array.isArray(pred.points) && pred.points.length >= 3) {
        const pts: Array<[number, number]> = (pred.points as Array<{ x: number; y: number }>).map((pt) => [
          Number(pt.x),
          Number(pt.y),
        ]);
        mask = rasterizePolygonMask([pts], imageWidth, imageHeight);
      }

      // 3) Resolve bbox_xyxy
      let bbox: [number, number, number, number] | null = null;
      if (Array.isArray(pred.bbox) && pred.bbox.length === 4) {
        bbox = [Number(pred.bbox[0]), Number(pred.bbox[1]), Number(pred.bbox[2]), Number(pred.bbox[3])];
      } else if (
        typeof pred.x === "number" &&
        typeof pred.y === "number" &&
        typeof pred.width === "number" &&
        typeof pred.height === "number"
      ) {
        bbox = [
          pred.x - pred.width / 2,
          pred.y - pred.height / 2,
          pred.x + pred.width / 2,
          pred.y + pred.height / 2,
        ];
      } else if (mask) {
        bbox = extractBboxFromMask(mask, imageWidth, imageHeight);
      }

      if (!bbox) continue;

      rawOut.push({
        raw_id: `sam3_raw_${String(seq++).padStart(4, "0")}`,
        source_prompt: group.prompt,
        confidence,
        bbox_xyxy: bbox,
        mask,
      });
    }
  }

  return rawOut;
}

export async function runRoboflowSam3Detection(params: {
  imageBytes: Buffer;
  imageWidth: number;
  imageHeight: number;
  includeContextual?: boolean;
  customPrompts?: string[];
  confidenceThreshold?: number;
  fetchImpl?: typeof fetch;
}): Promise<Sam3RunResult> {
  const apiKey = process.env.ROBOFLOW_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "ROBOFLOW_API_KEY is not configured on the server. Set ROBOFLOW_API_KEY in server environment secrets to run live Roboflow SAM 3 concept segmentation, or use the manual bounding-box annotation tool."
    );
  }

  const endpoint = getValidatedRoboflowUrl();
  const vocab = buildActiveVocabulary({
    includeContextual: params.includeContextual,
    customPrompts: params.customPrompts,
  });
  const allPrompts = vocab.map((c) => c.prompts[0]);

  const batches: string[][] = [];
  for (let i = 0; i < allPrompts.length; i += MAX_PROMPTS_PER_BATCH) {
    batches.push(allPrompts.slice(i, i + MAX_PROMPTS_PER_BATCH));
  }

  const base64Image = params.imageBytes.toString("base64");
  const fetcher = params.fetchImpl ?? fetch;
  const started = Date.now();
  const rawPredictions: RawSam3Prediction[] = [];

  for (let b = 0; b < batches.length; b++) {
    const batchPrompts = batches[b];
    const reqUrl = new URL(endpoint.toString());
    reqUrl.searchParams.set("api_key", apiKey);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    let response: Response;
    try {
      response = await fetcher(reqUrl.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          format: "polygon",
          image: { type: "base64", value: base64Image },
          prompts: batchPrompts.map((text) => ({ type: "text", text })),
          output_prob_thresh: params.confidenceThreshold ?? 0.25,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      throw new Error(
        `Roboflow SAM 3 network failure on batch ${b + 1}/${batches.length}: ${sanitizeSecret(
          err instanceof Error ? err.message : String(err)
        )}`
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const errText = sanitizeSecret(await response.text().catch(() => ""));
      throw new Error(
        `Roboflow SAM 3 request failed (HTTP ${response.status}) on batch ${b + 1}/${batches.length}: ${errText.slice(0, 260)}`
      );
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const parsed = parseRoboflowBatchResponse(
      payload,
      batchPrompts,
      params.imageWidth,
      params.imageHeight,
      rawPredictions.length + 1
    );
    rawPredictions.push(...parsed);
  }

  const { retained, suppressed } = postprocessSam3Predictions(
    rawPredictions,
    params.imageWidth,
    params.imageHeight,
    vocab,
    { defaultConfidenceThreshold: params.confidenceThreshold ?? 0.25 }
  );

  return {
    backend: "roboflow_sam3",
    endpoint_host: endpoint.hostname,
    vocabulary_version: FORENSIC_VOCAB_VERSION,
    prompts_sent: allPrompts.length,
    batch_count: batches.length,
    raw_count: rawPredictions.length,
    retained_count: retained.length,
    suppressed_count: suppressed.length,
    latency_ms: Date.now() - started,
    retained,
    suppressed,
  };
}

export interface SurfaceMaskSegment {
  label: string;
  role: "floor" | "wall" | "furniture" | "opening";
  confidence: number;
  bbox_xyxy: [number, number, number, number];
  mask: Uint8Array;
  pixel_count: number;
}

export interface SurfaceSegmentationResult {
  backend: "roboflow_sam3" | "deterministic_fallback";
  latency_ms: number;
  segments: SurfaceMaskSegment[];
  notes: string[];
}

const SURFACE_PROMPT_SPECS: Array<{ prompt: string; role: SurfaceMaskSegment["role"] }> = [
  { prompt: "floor", role: "floor" },
  { prompt: "wooden floor", role: "floor" },
  { prompt: "tiled floor", role: "floor" },
  { prompt: "carpet", role: "floor" },
  { prompt: "rug", role: "floor" },
  { prompt: "wall", role: "wall" },
  { prompt: "doorway", role: "opening" },
  { prompt: "door", role: "opening" },
  { prompt: "table", role: "furniture" },
  { prompt: "desk", role: "furniture" },
  { prompt: "chair", role: "furniture" },
  { prompt: "bed", role: "furniture" },
  { prompt: "sofa", role: "furniture" },
  { prompt: "cabinet", role: "furniture" },
];

/**
 * Single-batch SAM 3 query for architectural surfaces (floor, walls, doorways, and furniture)
 * used by the Automatic Spatial Mapping engine to isolate the traversable floor plane and
 * separate vertical walls/furniture without manual corner clicking.
 */
export async function segmentSceneSurfacesWithSam3(params: {
  imageBytes: Buffer;
  imageWidth: number;
  imageHeight: number;
  confidenceThreshold?: number;
  fetchImpl?: typeof fetch;
}): Promise<SurfaceSegmentationResult> {
  const started = Date.now();
  const apiKey = process.env.ROBOFLOW_API_KEY?.trim();
  if (!apiKey) {
    return {
      backend: "deterministic_fallback",
      latency_ms: Date.now() - started,
      segments: [],
      notes: ["Roboflow API key not configured; using deterministic image-geometry surface estimation."],
    };
  }

  const endpoint = getValidatedRoboflowUrl();
  const prompts = SURFACE_PROMPT_SPECS.map((s) => s.prompt);
  const roleByPrompt = new Map(SURFACE_PROMPT_SPECS.map((s) => [s.prompt.toLowerCase(), s.role]));

  const reqUrl = new URL(endpoint.toString());
  reqUrl.searchParams.set("api_key", apiKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35_000);
  try {
    const response = await (params.fetchImpl ?? fetch)(reqUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "polygon",
        image: { type: "base64", value: params.imageBytes.toString("base64") },
        prompts: prompts.map((text) => ({ type: "text", text })),
        output_prob_thresh: params.confidenceThreshold ?? 0.28,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errText = sanitizeSecret(await response.text().catch(() => ""));
      return {
        backend: "deterministic_fallback",
        latency_ms: Date.now() - started,
        segments: [],
        notes: [`Roboflow surface query returned HTTP ${response.status}; fell back to deterministic floor estimation (${errText.slice(0, 120)}).`],
      };
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const raw = parseRoboflowBatchResponse(
      payload,
      prompts,
      params.imageWidth,
      params.imageHeight,
      1
    );

    const segments: SurfaceMaskSegment[] = [];
    for (const pred of raw) {
      if (!pred.mask) continue;
      let pxCount = 0;
      for (let i = 0; i < pred.mask.length; i++) {
        if (pred.mask[i] > 0) pxCount++;
      }
      if (pxCount < 64) continue;
      const key = pred.source_prompt.trim().toLowerCase();
      const role = roleByPrompt.get(key) ?? "furniture";
      segments.push({
        label: pred.source_prompt.trim(),
        role,
        confidence: pred.confidence,
        bbox_xyxy: pred.bbox_xyxy,
        mask: pred.mask,
        pixel_count: pxCount,
      });
    }

    return {
      backend: "roboflow_sam3",
      latency_ms: Date.now() - started,
      segments,
      notes: [`Segmented ${segments.length} architectural surface/furniture regions via SAM 3.`],
    };
  } catch (err) {
    return {
      backend: "deterministic_fallback",
      latency_ms: Date.now() - started,
      segments: [],
      notes: [
        `Roboflow surface query unavailable (${sanitizeSecret(
          err instanceof Error ? err.message : String(err)
        )}); fell back to deterministic floor estimation.`,
      ],
    };
  } finally {
    clearTimeout(timer);
  }
}

