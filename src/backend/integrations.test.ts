/**
 * Unit & integration tests for:
 * - Module 2 Forensic Vocabulary, COCO LEB128 RLE & polygon decoding, 8-step SAM 3 post-processing,
 *   and Roboflow Serverless SAM 3 client batching + secret redaction
 * - Module 1 Semantic Gate, 7-Stage Validator Gate, 1-category-per-call Live Groq Tier B,
 *   and Module 5 verbatim-grounded Groq context extraction
 * - Real PNG & JPEG encode/decode + EXIF orientation normalization + real-photo orthorectification
 * - Draft-07 case_context.json authority firewall export & SQLite restart persistence
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BASE_FORENSIC_CONCEPTS,
  buildActiveVocabulary,
  decodeCocoRle,
  postprocessSam3Predictions,
  rasterizePolygonMask,
  validateConceptDisplayLabel,
} from "./forensicVocab.ts";
import {
  evaluateSemanticGate,
  extractCandidatesWithGroq,
  runLiveGroqTierB,
  validateTierBSuggestions,
  type SemanticGateCaseContext,
} from "./groq.ts";
import {
  applyExifOrientationRgb,
  decodeImageToCanonicalRgb,
  encodeJpegRgb,
  encodePngRgb,
} from "./image.ts";
import { runRoboflowSam3Detection, sanitizeSecret } from "./roboflow.ts";
import { WorkspaceStore } from "./workspaceStore.ts";
import {
  routeChatCompletion,
  routeChatStreamCompletion,
  routeJsonCompletion,
  sanitizeLlmError,
  type GeminiInvoker,
} from "./llmRouter.ts";

function makeSolidPatternRgb(width: number, height: number): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      rgb[idx] = (x * 4) % 256;
      rgb[idx + 1] = (y * 4) % 256;
      rgb[idx + 2] = x < width / 2 ? 40 : 210;
    }
  }
  return rgb;
}

test("Forensic vocabulary enforces Suspected bloodstain safeguard and 3-layer composition", () => {
  assert.equal(BASE_FORENSIC_CONCEPTS.length, 30);
  const defaultVocab = buildActiveVocabulary({ includeContextual: false });
  assert.equal(defaultVocab.length, 18);
  const fullVocab = buildActiveVocabulary({
    includeContextual: true,
    customPrompts: ["crowbar", "bloodstain"],
  });
  assert.equal(fullVocab.length, 31); // 30 base + 1 new custom ("bloodstain" deduped)
  assert.throws(() => validateConceptDisplayLabel("Confirmed blood"), /biological|Suspected/i);
  assert.equal(validateConceptDisplayLabel("Suspected bloodstain"), "Suspected bloodstain");
});

test("decodeCocoRle decodes uncompressed and LEB128 compressed RLE in Fortran column-major order", () => {
  // 3 rows x 4 cols: column 0 has pixels (0,0)=0, (1,0)=1, (2,0)=1; column 1 has (0,1)=1, rest 0
  // Column-major bit sequence: [0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0] -> runs [1, 3, 8]
  const maskArr = decodeCocoRle([1, 3, 8], 3, 4);
  assert.equal(maskArr[0 * 4 + 0], 0);
  assert.equal(maskArr[1 * 4 + 0], 1);
  assert.equal(maskArr[2 * 4 + 0], 1);
  assert.equal(maskArr[0 * 4 + 1], 1);
  assert.equal(maskArr[1 * 4 + 1], 0);

  // Compressed COCO RLE encoding for runs [1, 3, 8]:
  // 1 -> char(48+1)='1', 3 -> char(48+3)='3', 8 -> char(48+8)='8' (length <= 2 before push -> no delta)
  const maskStr = decodeCocoRle("138", 3, 4);
  assert.deepEqual(maskStr, maskArr);

  // Test m > 2 delta rule: runs [1, 2, 1, 2] -> encoded values [1, 2, 1, (2-2)=0] -> "1210"
  const maskDelta = decodeCocoRle("1210", 3, 2);
  // col 0: (0,0)=0, (1,0)=1, (2,0)=1; col 1: (0,1)=0, (1,1)=1, (2,1)=1
  assert.equal(maskDelta[0 * 2 + 0], 0);
  assert.equal(maskDelta[1 * 2 + 0], 1);
  assert.equal(maskDelta[2 * 2 + 0], 1);
  assert.equal(maskDelta[0 * 2 + 1], 0);
  assert.equal(maskDelta[1 * 2 + 1], 1);
  assert.equal(maskDelta[2 * 2 + 1], 1);
});

test("rasterizePolygonMask & 8-step postprocessSam3Predictions enforce same-class NMS, cross-class preservation, and bloodstain safeguard", () => {
  const w = 100;
  const h = 100;
  const vocab = buildActiveVocabulary({ includeContextual: false });
  const polyA = rasterizePolygonMask(
    [[[20, 20], [50, 20], [50, 50], [20, 50]]],
    w,
    h
  );
  const polyB = rasterizePolygonMask(
    [[[22, 22], [50, 22], [50, 50], [22, 50]]],
    w,
    h
  );

  const { retained, suppressed } = postprocessSam3Predictions(
    [
      {
        raw_id: "r1",
        source_prompt: "knife",
        confidence: 0.88,
        bbox_xyxy: [20, 20, 50, 50],
        mask: polyA,
      },
      {
        // Same class overlapping >= 0.50 -> must be suppressed
        raw_id: "r2",
        source_prompt: "knife",
        confidence: 0.72,
        bbox_xyxy: [22, 22, 50, 50],
        mask: polyB,
      },
      {
        // Different class overlapping same region -> MUST be preserved!
        raw_id: "r3",
        source_prompt: "red stain",
        confidence: 0.81,
        bbox_xyxy: [20, 20, 50, 50],
        mask: polyA,
      },
      {
        // Below threshold -> must be suppressed
        raw_id: "r4",
        source_prompt: "wallet",
        confidence: 0.1,
        bbox_xyxy: [60, 60, 80, 80],
        mask: null,
      },
    ],
    w,
    h,
    vocab,
    { defaultConfidenceThreshold: 0.25 }
  );

  assert.equal(retained.length, 2);
  assert.equal(suppressed.length, 2);
  const stain = retained.find((c) => c.canonical_label === "bloodstain");
  assert.ok(stain, "red stain should map to canonical bloodstain");
  assert.equal(stain.display_label, "Suspected bloodstain");
  assert.equal(stain.connected_components, 1);
  assert.ok(suppressed.some((s) => s.raw_id === "r2" && s.suppressed_by_raw_id === "r1"));
});

test("runRoboflowSam3Detection batches 30 concepts into <=16 batches and redacts secrets on error", async () => {
  const prevKey = process.env.ROBOFLOW_API_KEY;
  process.env.ROBOFLOW_API_KEY = "rf_test_secret_token_987654";
  try {
    let batchCalls = 0;
    const batchSizes: number[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      batchCalls += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as { prompts?: Array<{ text: string }> };
      batchSizes.push(body.prompts?.length ?? 0);
      return new Response(
        JSON.stringify({
          prompt_results: [
            {
              prompt: { text: "knife" },
              predictions:
                batchCalls === 1
                  ? [
                      {
                        confidence: 0.91,
                        masks: [[[10, 10], [40, 10], [40, 40], [10, 40]]],
                      },
                    ]
                  : [],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const png = encodePngRgb(makeSolidPatternRgb(64, 64), 64, 64);
    const result = await runRoboflowSam3Detection({
      imageBytes: png,
      imageWidth: 64,
      imageHeight: 64,
      includeContextual: true,
      fetchImpl: mockFetch,
    });

    assert.equal(batchCalls, 2);
    assert.ok(batchSizes.every((n) => n <= 16));
    assert.equal(result.retained.length, 1);
    assert.equal(result.retained[0].canonical_label, "knife");

    const sanitized = sanitizeSecret("Failed https://serverless.roboflow.com?api_key=rf_test_secret_token_987654");
    assert.ok(!sanitized.includes("rf_test_secret_token_987654"));
    assert.ok(sanitized.includes("REDACTED"));
  } finally {
    if (prevKey === undefined) delete process.env.ROBOFLOW_API_KEY;
    else process.env.ROBOFLOW_API_KEY = prevKey;
  }
});

test("evaluateSemanticGate & 7-stage validateTierBSuggestions enforce refs, neutral language, and category isolation", () => {
  const ctx: SemanticGateCaseContext = {
    case: { id: "CASE-1", title: "Test", type: "burglary" },
    photos: [{ ref: "photo.P1", room: "office" }],
    detections: [],
    evidence: [{ ref: "evidence.E1", label: "Knife", description: "Metal blade", photo_refs: ["photo.P1"] }],
    notes: [{ ref: "note.N1", note_type: "observation", author: "Det. A", text: "Door locked at 22:00." }],
    timeline: [],
    spatial_summary: ["evidence.E1 on floor (1.20, 2.30) m"],
    valid_refs: new Set(["photo.P1", "evidence.E1", "note.N1"]),
  };

  const gate = evaluateSemanticGate(ctx);
  assert.ok(gate.eligible.includes("spatial_inconsistency"));
  assert.ok(gate.ineligible.some((x) => x.category === "timeline_contradiction"));

  const validated = validateTierBSuggestions(
    [
      {
        type: "spatial_inconsistency",
        severity: "medium",
        title: "Valid location discrepancy",
        summary: "Note N1 reports the blade on the desk while mapped evidence.E1 is on the floor.",
        evidence_refs: ["evidence.E1", "note.N1"],
        alternative_explanation: "Item may have been displaced prior to photography.",
        human_verification_needed: "Inspect desk surface photographs and first-responder logs.",
      },
      {
        // Hallucinated ref -> Stage 4 rejection
        type: "spatial_inconsistency",
        severity: "high",
        title: "Hallucinated ref test",
        summary: "References a nonexistent item evidence.E99 in the hallway.",
        evidence_refs: ["evidence.E99"],
        alternative_explanation: "None",
        human_verification_needed: "Check hallway",
      },
      {
        // Guilt attribution -> Stage 5 rejection
        type: "spatial_inconsistency",
        severity: "high",
        title: "Guilt attribution test",
        summary: "This proves that the suspect is guilty and committed the burglary.",
        evidence_refs: ["evidence.E1", "note.N1"],
        alternative_explanation: "Could be coincidence",
        human_verification_needed: "Verify alibi",
      },
      {
        // Wrong category -> Stage 2 rejection
        type: "timeline_contradiction",
        severity: "low",
        title: "Wrong category test",
        summary: "Timeline item slipped into a spatial category call.",
        evidence_refs: ["note.N1"],
        alternative_explanation: "Clock drift",
        human_verification_needed: "Sync clocks",
      },
    ],
    "spatial_inconsistency",
    ctx.valid_refs,
    "Groq Live (test)"
  );

  assert.equal(validated.accepted.length, 1);
  assert.equal(validated.rejected.length, 3);
  assert.deepEqual(
    validated.rejected.map((r) => r.stage).sort(),
    ["S2_category_lock", "S4_ref_grounding", "S5_forensic_safety"]
  );
});

test("runLiveGroqTierB enforces 1-category-per-call & extractCandidatesWithGroq discards non-verbatim excerpts", async () => {
  const prevKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "gsk_test_fake_key_12345";
  try {
    const calledCategories: string[] = [];
    const mockTierBFetch: typeof fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ content: string }>;
      };
      const userMsg = payload.messages[1]?.content ?? "";
      const m = userMsg.match(/Analyze ONLY category "([^"]+)"/);
      const cat = m ? m[1] : "unknown";
      calledCategories.push(cat);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  suggestions: [
                    {
                      type: cat,
                      severity: "medium",
                      title: `Lead for ${cat}`,
                      summary: `Cross-check between note.N1 and note.N2 regarding ${cat}.`,
                      evidence_refs: ["note.N1", "note.N2"],
                      alternative_explanation: "Witnesses may have observed different clocks.",
                      human_verification_needed: "Verify building access controller logs.",
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const ctx: SemanticGateCaseContext = {
      case: { id: "CASE-2", title: "Office Entry", type: "burglary" },
      photos: [{ ref: "photo.P1", room: "office" }],
      detections: [],
      evidence: [{ ref: "evidence.E1", label: "Crowbar", description: "Steel bar", photo_refs: ["photo.P1"] }],
      notes: [
        { ref: "note.N1", note_type: "witness_statement", author: "Guard", text: "Door locked at 22:00." },
        { ref: "note.N2", note_type: "observation", author: "Det. A", text: "Door ajar at 22:10." },
      ],
      timeline: [
        { ref: "timeline.T1", time_label: "22:00", precision: "exact", description: "Door locked" },
        { ref: "timeline.T2", time_label: "22:10", precision: "exact", description: "Door ajar" },
      ],
      spatial_summary: ["evidence.E1 (0.5, 1.0) m"],
      valid_refs: new Set(["photo.P1", "evidence.E1", "note.N1", "note.N2", "timeline.T1", "timeline.T2"]),
    };

    const tierB = await runLiveGroqTierB({ context: ctx, fetchImpl: mockTierBFetch });
    assert.deepEqual(calledCategories, [
      "spatial_inconsistency",
      "timeline_contradiction",
      "contextual_contradiction",
    ]);
    assert.equal(tierB.suggestions.length, 3);
    assert.equal(tierB.rejected_by_validator, 0);

    // Module 5 extraction verbatim grounding test
    const noteText = "Guard Maria Chen stated she locked the north gate at 21:45 and heard glass break at 22:12.";
    const mockExtractFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  candidates: [
                    {
                      category: "witness_statement",
                      content: "Guard locked north gate at 21:45.",
                      source_excerpt: "locked the north gate at 21:45",
                      attribution: "Guard Maria Chen",
                      temporal_expression: "21:45",
                    },
                    {
                      category: "observation",
                      content: "Hallucinated claim not in text.",
                      source_excerpt: "suspect fled in a blue sedan",
                      attribution: "Unknown",
                      temporal_expression: null,
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const ext = await extractCandidatesWithGroq({
      noteText,
      noteType: "witness_statement",
      author: "Det. Rao",
      fetchImpl: mockExtractFetch,
    });
    assert.equal(ext.candidates.length, 1);
    assert.equal(ext.rejected_ungrounded, 1);
    assert.equal(ext.candidates[0].source_excerpt, "locked the north gate at 21:45");
  } finally {
    if (prevKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevKey;
  }
});

test("Real PNG/JPEG decoding, EXIF orientation 6 rotation, real-photo orthorectification, Draft-07 export & SQLite persistence", () => {
  // 1) EXIF orientation 6 swaps 40x20 -> 20x40
  const rawRgb = makeSolidPatternRgb(40, 20);
  const rotated = applyExifOrientationRgb(rawRgb, 40, 20, 6);
  assert.equal(rotated.width, 20);
  assert.equal(rotated.height, 40);

  // 2) Real PNG & JPEG decode round-trip
  const sceneRgb = makeSolidPatternRgb(160, 120);
  const pngBytes = encodePngRgb(sceneRgb, 160, 120);
  const jpegBytes = encodeJpegRgb(sceneRgb, 160, 120, 90);
  const decodedPng = decodeImageToCanonicalRgb(pngBytes, "image/png", 1);
  const decodedJpeg = decodeImageToCanonicalRgb(jpegBytes, "image/jpeg", 1);
  assert.equal(decodedPng.width, 160);
  assert.equal(decodedPng.height, 120);
  assert.equal(decodedJpeg.width, 160);
  assert.equal(decodedJpeg.height, 120);

  // 3) Full WorkspaceStore persistence & Draft-07 firewall export with real uploaded JPEG
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forensic-int-test-"));
  const dbPath = path.join(tmpDir, "test.db");
  const assetsDir = path.join(tmpDir, "assets");
  try {
    const store = new WorkspaceStore({ dbPath, assetsDir });
    const c = store.createCase({
      title: "Real Photo Persistence Check",
      location: "North Warehouse",
      investigator: "Det. Patel",
    });

    const ph = store.uploadPhoto(c.case_id, {
      filename: "warehouse_view1.jpg",
      room: "office",
      standpoint: "Doorway looking north",
      data_base64: `data:image/jpeg;base64,${jpegBytes.toString("base64")}`,
    });
    assert.ok(ph.rgb && ph.rgb.length === 160 * 120 * 3, "Uploaded JPEG must decode to canonical RGB");

    // Manual region (unreviewed) + confirmed promoted evidence
    const unrev = store.createManualDetection(c.case_id, ph.photo_id, {
      label: "Unreviewed shadow",
      bbox_xyxy: [10, 10, 40, 40],
      auto_confirm: false,
    });
    const conf = store.createManualDetection(c.case_id, ph.photo_id, {
      label: "Pried door latch",
      bbox_xyxy: [60, 40, 110, 80],
      auto_confirm: true,
    });
    const ev = store.promoteDetectionToEvidence(c.case_id, conf.ref, {
      label: "Pried Door Latch",
      description: "Tool marks along steel strike plate.",
    });

    // Real annotated plate & exhibit crop PNG generation on uploaded JPEG
    const annotatedPng = store.getAnnotatedPlateBytes(c.case_id, ph.photo_id, true);
    const cropPng = store.getEvidenceCropBytes(c.case_id, ev.ref);
    assert.ok(annotatedPng.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
    assert.ok(cropPng && cropPng.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));

    // Real orthorectification on uploaded JPEG
    const plane = store.createPlane(c.case_id, {
      name: "Office Floor",
      surface_type: "floor",
      calibration_state: "metric_calibrated",
      width_m: 4.0,
      length_m: 3.0,
      confirm: true,
    });
    const cal = store.createCalibrationDraft(c.case_id, {
      photo_id: ph.photo_id,
      plane_id: plane.plane.plane_id,
      method: "four_point",
      correspondences: [
        { u: 20, v: 20, label: "TL" },
        { u: 140, v: 20, label: "TR" },
        { u: 150, v: 110, label: "BR" },
        { u: 10, v: 110, label: "BL" },
      ],
    });
    store.confirmCalibration(c.case_id, cal.revision.calibration_revision_id, {
      actor: "Det. Patel",
    });

    // Export Draft-07 case_context.json and verify authority firewall & zero raw mask arrays
    const exported = store.exportDraft07CaseContext(c.case_id);
    const jsonStr = JSON.stringify(exported);
    assert.ok(!jsonStr.includes(unrev.ref), "Unreviewed detection must never leak into Draft-07 export");
    assert.ok(!jsonStr.includes("maskPngBytes"), "Raw mask bytes must never appear in Draft-07 export");
    assert.equal(exported.evidence.length, 1);
    assert.equal(exported.evidence[0].ref, ev.ref);

    // Re-open WorkspaceStore from SQLite to confirm decoded RGB hydration across restarts
    const reloaded = new WorkspaceStore({ dbPath, assetsDir });
    const reloadedCase = reloaded.requireCase(c.case_id);
    const reloadedPhoto = reloaded.getPhoto(reloadedCase, ph.photo_id);
    assert.ok(reloadedPhoto.rgb && reloadedPhoto.rgb.length === 160 * 120 * 3);
    const reloadedCrop = reloaded.getEvidenceCropBytes(c.case_id, ev.ref);
    assert.ok(reloadedCrop && reloadedCrop.length > 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("llmRouter fails over invisibly across Groq -> Cloudflare -> Gemini -> NVIDIA and redacts all provider secrets", async () => {
  const envNames = [
    "GROQ_API_KEY",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "GEMINI_API_KEY",
    "NVIDIA_API_KEY",
    "ROBOFLOW_API_KEY",
  ] as const;
  const saved = new Map<string, string | undefined>(envNames.map((k) => [k, process.env[k]]));

  process.env.GROQ_API_KEY = "gsk_secret_groq_abc123";
  process.env.CLOUDFLARE_ACCOUNT_ID = "cf_acct_secret_xyz789";
  process.env.CLOUDFLARE_API_TOKEN = "cf_tok_secret_uvw456";
  process.env.GEMINI_API_KEY = "AIza_secret_gemini_999";
  process.env.NVIDIA_API_KEY = "nvapi_secret_nvidia_888";
  process.env.ROBOFLOW_API_KEY = "rf_secret_roboflow_777";

  try {
    // 1) All 6 provider secrets must be redacted in errors
    const dirty =
      "Error using gsk_secret_groq_abc123 cf_acct_secret_xyz789 cf_tok_secret_uvw456 AIza_secret_gemini_999 nvapi_secret_nvidia_888 rf_secret_roboflow_777";
    const clean = sanitizeLlmError(dirty);
    for (const secret of [
      "gsk_secret_groq_abc123",
      "cf_acct_secret_xyz789",
      "cf_tok_secret_uvw456",
      "AIza_secret_gemini_999",
      "nvapi_secret_nvidia_888",
      "rf_secret_roboflow_777",
    ]) {
      assert.equal(clean.includes(secret), false, `Secret ${secret} must be redacted`);
    }

    // 2) Groq & Cloudflare fail -> Gemini succeeds on routeJsonCompletion
    const callOrder: string[] = [];
    const mockFetchFailGroqAndCf: typeof fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.includes("groq.com")) {
        callOrder.push("groq");
        return new Response("groq rate limit", { status: 429 });
      }
      if (urlStr.includes("cloudflare.com")) {
        callOrder.push("cloudflare");
        return new Response("cf unavailable", { status: 503 });
      }
      callOrder.push("nvidia");
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ ok: true, from: "nvidia" }) } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const geminiOkInvoker: GeminiInvoker = async () => {
      callOrder.push("gemini");
      return {
        text: JSON.stringify({ ok: true, from: "gemini" }),
        toolCalls: [],
        finishReason: "stop",
      };
    };

    const jsonRes = await routeJsonCompletion({
      systemPrompt: "Return JSON",
      userPrompt: "Ping",
      fetchImpl: mockFetchFailGroqAndCf,
      geminiInvoker: geminiOkInvoker,
    });
    assert.equal(jsonRes.provider, "gemini");
    assert.equal(jsonRes.parsed.from, "gemini");
    assert.deepEqual(callOrder, ["groq", "cloudflare", "gemini"]);

    // 3) Groq, Cloudflare, and Gemini fail -> NVIDIA succeeds on routeChatCompletion
    const chatOrder: string[] = [];
    const geminiFailInvoker: GeminiInvoker = async () => {
      chatOrder.push("gemini");
      throw new Error("gemini quota exceeded");
    };
    const mockFetchAllTheWayToNvidia: typeof fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.includes("groq.com")) {
        chatOrder.push("groq");
        return new Response("down", { status: 502 });
      }
      if (urlStr.includes("cloudflare.com")) {
        chatOrder.push("cloudflare");
        return new Response("down", { status: 502 });
      }
      chatOrder.push("nvidia");
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "NVIDIA backup answer" }, finish_reason: "stop" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const chatRes = await routeChatCompletion({
      messages: [{ role: "user", content: "Check status" }],
      fetchImpl: mockFetchAllTheWayToNvidia,
      geminiInvoker: geminiFailInvoker,
    });
    assert.equal(chatRes.provider, "nvidia");
    assert.equal(chatRes.message.content, "NVIDIA backup answer");
    assert.deepEqual(chatOrder, ["groq", "cloudflare", "gemini", "nvidia"]);

    // 4) Streaming failover when Groq & Cloudflare fail before emitting any token -> Gemini streams cleanly
    const streamedTokens: string[] = [];
    const streamGeminiOk: GeminiInvoker = async ({ onToken }) => {
      onToken?.("Hello ");
      onToken?.("world.");
      return { text: "Hello world.", toolCalls: [], finishReason: "stop" };
    };
    const streamRes = await routeChatStreamCompletion({
      messages: [{ role: "user", content: "Stream check" }],
      fetchImpl: mockFetchFailGroqAndCf,
      geminiInvoker: streamGeminiOk,
      onToken: (t) => streamedTokens.push(t),
    });
    assert.equal(streamRes.provider, "gemini");
    assert.equal(streamRes.message.content, "Hello world.");
    assert.deepEqual(streamedTokens, ["Hello ", "world."]);
  } finally {
    for (const k of envNames) {
      const prev = saved.get(k);
      if (prev === undefined) delete process.env[k];
      else process.env[k] = prev;
    }
  }
});

