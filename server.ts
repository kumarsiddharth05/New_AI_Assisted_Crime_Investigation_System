/**
 * Unified Express + Vite Server for the AI-Assisted Crime Scene Investigation
 * and Evidence Analysis System (Modules 1–6 + Module 8 Investigator Application).
 * Listens on 0.0.0.0:3000 with real SQLite persistence (Node 22 `node:sqlite`).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import { getGroqModelName, isGroqConfigured } from "./src/backend/groq.ts";
import { getConfiguredProviders, isAnyLlmConfigured } from "./src/backend/llmRouter.ts";
import { buildSyntheticDemoScene, encodeMaskRgbaPng, rectifyPlanarImage } from "./src/backend/image.ts";
import {
  CORNER_LABELS,
  DEFAULT_RENDER_PX_PER_UNIT,
  estimateHomography,
  imageToPlane,
  isPointInPolygon,
  planeToImage,
  SpatialValidationError,
  validateSafeId,
  type Correspondence,
} from "./src/backend/math.ts";
import { isRoboflowConfigured } from "./src/backend/roboflow.ts";
import { WorkspaceStore } from "./src/backend/workspaceStore.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CASES_FIXTURES_DIR = path.join(__dirname, "cases");
const DIST_DIR = path.join(__dirname, "dist");

const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const DB_PATH = process.env.WORKSPACE_DB_PATH || path.join(__dirname, "data", "investigation.db");
const ASSETS_DIR = process.env.WORKSPACE_ASSETS_DIR || path.join(__dirname, "data", "workspace");

const app = express();
const store = new WorkspaceStore({ dbPath: DB_PATH, assetsDir: ASSETS_DIR, seedIfEmpty: false });

app.use(express.json({ limit: "24mb" }));

function wrapAsync(fn: (req: Request, res: Response) => Promise<void> | void) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

// ---------------------------------------------------------------------------
// Health & Available Benchmark Fixtures
// ---------------------------------------------------------------------------

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    mode: "investigator_app_m8",
    storage: "node:sqlite",
    migrations: store.db.listMigrations().length,
    llm_configured: isAnyLlmConfigured(),
    configured_providers: getConfiguredProviders(),
    groq_configured: isGroqConfigured(),
    groq_model: getGroqModelName(),
    roboflow_configured: isRoboflowConfigured(),
  });
});

app.get("/api/fixtures", (_req, res) => {
  try {
    const files = fs.existsSync(CASES_FIXTURES_DIR)
      ? fs
          .readdirSync(CASES_FIXTURES_DIR)
          .filter((f) => /^C\d{1,2}\.json$/.test(f))
          .sort((a, b) => Number(a.slice(1, -5)) - Number(b.slice(1, -5)))
      : [];
    const fixtures = files.map((file) => {
      const id = file.replace(/\.json$/, "");
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(CASES_FIXTURES_DIR, file), "utf8"));
        return {
          fixture_id: id,
          case_id: parsed.case?.id ?? id,
          title: parsed.case?.title ?? id,
          case_type: parsed.case?.type ?? "case",
          imported: store.cases.has(`FIX-${id}`),
        };
      } catch {
        return { fixture_id: id, case_id: id, title: id, case_type: "case", imported: store.cases.has(`FIX-${id}`) };
      }
    });
    res.json({ fixtures });
  } catch {
    res.json({ fixtures: [] });
  }
});

app.post(
  "/api/fixtures/:fixtureName/import",
  wrapAsync((req, res) => {
    const rec = store.importCaseFixture(CASES_FIXTURES_DIR, String(req.params.fixtureName || ""));
    res.json({ case_id: rec.case_id, workspace: store.getFullCasePayload(rec.case_id) });
  })
);

app.post(
  "/api/demo/load-samples",
  wrapAsync((_req, res) => {
    const result = store.loadSampleDemoCases();
    res.json({
      loaded_case_ids: result.loaded_case_ids,
      cases: store.listCaseSummaries(),
    });
  })
);

// ---------------------------------------------------------------------------
// Cases & Unified Investigator Workspace Snapshot
// ---------------------------------------------------------------------------

app.get("/api/cases", (_req, res) => {
  res.json({ cases: store.listCaseSummaries() });
});

app.post(
  "/api/cases",
  wrapAsync((req, res) => {
    const rec = store.createCase(req.body ?? {});
    res.status(201).json({ case_id: rec.case_id, workspace: store.getFullCasePayload(rec.case_id) });
  })
);

app.get(
  "/api/cases/:caseId/workspace",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    res.json(store.getFullCasePayload(caseId));
  })
);

app.patch(
  "/api/cases/:caseId",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    store.updateCaseMetadata(caseId, req.body ?? {});
    res.json({ workspace: store.getFullCasePayload(caseId) });
  })
);

app.delete(
  "/api/cases/:caseId",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    store.deleteCase(caseId);
    res.json({ ok: true, deleted_case_id: caseId });
  })
);

app.get(
  "/api/cases/:caseId/export/case-context.json",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const exported = store.exportDraft07CaseContext(caseId);
    const dl = String(req.query.download || "0");
    if (dl === "1" || dl === "true") {
      res.setHeader("Content-Disposition", `attachment; filename="${caseId}_case_context.json"`);
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(exported);
  })
);

app.get(
  "/api/cases/:caseId/resolve-ref",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const ref = String(req.query.ref || "");
    if (!ref.trim()) throw new SpatialValidationError("Query parameter 'ref' is required.");
    res.json(store.resolveCaseReference(caseId, ref));
  })
);

// ---------------------------------------------------------------------------
// Module 2: Photographs, Annotated Plates, Crops, Detections & Evidence
// ---------------------------------------------------------------------------

app.get(
  "/api/cases/:caseId/photos",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const caseRec = store.requireCase(caseId);
    res.json({
      photos: caseRec.photos.map((p) => ({
        photo_id: p.photo_id,
        ref: p.ref,
        room: p.room,
        standpoint: p.standpoint,
        width: p.width,
        height: p.height,
        canonical_width: p.canonical_width,
        canonical_height: p.canonical_height,
        exif_orientation: p.exif_orientation,
        sha256: p.sha256,
        integrity_ok: p.integrity_ok,
        image_url: `/api/cases/${encodeURIComponent(caseId)}/photos/${encodeURIComponent(p.photo_id)}/image.png`,
        annotated_confirmed_url: `/api/cases/${encodeURIComponent(caseId)}/photos/${encodeURIComponent(p.photo_id)}/annotated.png?confirmedOnly=1`,
      })),
    });
  })
);

app.post(
  "/api/cases/:caseId/photos",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const photo = store.uploadPhoto(caseId, req.body ?? {});
    res.status(201).json({
      photo: {
        photo_id: photo.photo_id,
        ref: photo.ref,
        room: photo.room,
        width: photo.width,
        height: photo.height,
        sha256: photo.sha256,
        integrity_ok: photo.integrity_ok,
      },
    });
  })
);

app.delete(
  "/api/cases/:caseId/photos/:photoId",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const photoId = validateSafeId(req.params.photoId, "photo_id");
    res.json(store.deletePhoto(caseId, photoId));
  })
);

app.get(
  "/api/cases/:caseId/photos/:photoId/image.png",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const photoId = validateSafeId(req.params.photoId, "photo_id");
    const caseRec = store.requireCase(caseId);
    const photo = store.getPhoto(caseRec, photoId);
    res.setHeader("Content-Type", photo.mime_type);
    res.setHeader("Cache-Control", "no-store");
    res.send(photo.pngBytes);
  })
);

app.get(
  "/api/cases/:caseId/photos/:photoId/annotated.png",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const photoId = validateSafeId(req.params.photoId, "photo_id");
    const confirmedOnly = String(req.query.confirmedOnly ?? "1") !== "0";
    const bytes = store.getAnnotatedPlateBytes(caseId, photoId, confirmedOnly);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(bytes);
  })
);

app.get(
  "/api/cases/:caseId/evidence/:evRef/crop.png",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const evRef = validateSafeId(req.params.evRef, "evidence_ref");
    const bytes = store.getEvidenceCropBytes(caseId, evRef);
    if (!bytes) {
      throw new SpatialValidationError(`No cropped thumbnail available for '${evRef}'.`, 404);
    }
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(bytes);
  })
);

app.get(
  "/api/cases/:caseId/photos/:photoId/visual-context",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const photoId = validateSafeId(req.params.photoId, "photo_id");
    const caseRec = store.requireCase(caseId);
    const photo = store.getPhoto(caseRec, photoId);
    const photoDets = caseRec.detections.filter((d) => d.photo_id === photo.photo_id);
    const serializeDet = (d: (typeof photoDets)[number]) => ({
      ref: d.ref,
      photo_id: d.photo_id,
      label: d.label,
      disposition: d.disposition,
      dismissal_reason: d.dismissal_reason,
      confidence: d.confidence,
      bbox_xyxy: d.bbox_xyxy,
      evidence_ref: d.evidence_ref,
      mask_path: d.mask_path,
    });
    res.json({
      case_id: caseId,
      photo_id: photo.photo_id,
      canonical_width: photo.canonical_width,
      canonical_height: photo.canonical_height,
      exif_orientation: photo.exif_orientation,
      photo_sha256: photo.sha256,
      confirmed_detections: photoDets.filter((d) => d.disposition === "confirmed").map(serializeDet),
      unreviewed_detections: photoDets.filter((d) => d.disposition === "unreviewed").map(serializeDet),
      dismissed_detections: photoDets.filter((d) => d.disposition === "dismissed").map(serializeDet),
      eligible_evidence: caseRec.evidence.map((e) => ({ ref: e.ref, label: e.label })),
    });
  })
);

app.get(
  "/api/cases/:caseId/photos/:photoId/masks/:detFile",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const photoId = validateSafeId(req.params.photoId, "photo_id");
    const rawFile = String(req.params.detFile || "");
    if (!rawFile.endsWith(".png")) throw new SpatialValidationError("Mask path must end with .png.", 404);
    const detRef = validateSafeId(rawFile.slice(0, -4), "det_ref");
    const caseRec = store.requireCase(caseId);
    const det = caseRec.detections.find((d) => d.photo_id === photoId && d.ref === detRef);
    if (!det || !det.maskPngBytes) throw new SpatialValidationError(`Mask not available for '${detRef}'.`, 404);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(det.maskPngBytes);
  })
);

app.post(
  "/api/cases/:caseId/detections/:detRef/review",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const detRef = validateSafeId(req.params.detRef, "det_ref");
    const det = store.reviewDetection(caseId, detRef, req.body ?? {});
    res.json({ detection: det });
  })
);

app.post(
  "/api/cases/:caseId/detections/:detRef/promote",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const detRef = validateSafeId(req.params.detRef, "det_ref");
    const ev = store.promoteDetectionToEvidence(caseId, detRef, req.body ?? {});
    res.status(201).json({ evidence: ev });
  })
);

app.post(
  "/api/cases/:caseId/photos/:photoId/detect-sam3",
  wrapAsync(async (req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const photoId = validateSafeId(req.params.photoId, "photo_id");
    const body = req.body ?? {};
    const out = await store.runSam3Detection(caseId, photoId, {
      include_contextual: Boolean(body.include_contextual),
      custom_prompts: Array.isArray(body.custom_prompts) ? body.custom_prompts : [],
      confidence_threshold: body.confidence_threshold !== undefined ? Number(body.confidence_threshold) : 0.25,
      actor: body.actor,
    });
    res.status(201).json({
      detections: out.detections.map(({ mask: _m, maskPngBytes: _mp, ...rest }) => rest),
      run_summary: out.run_summary,
    });
  })
);

app.post(
  "/api/cases/:caseId/photos/:photoId/detections/manual",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const photoId = validateSafeId(req.params.photoId, "photo_id");
    const det = store.createManualDetection(caseId, photoId, req.body ?? {});
    const { mask: _m, maskPngBytes: _mp, ...rest } = det;
    res.status(201).json({ detection: rest });
  })
);

app.post(
  "/api/cases/:caseId/evidence",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const ev = store.createManualEvidence(caseId, req.body ?? {});
    res.status(201).json({ evidence: ev });
  })
);

app.patch(
  "/api/cases/:caseId/evidence/:evRef",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const evRef = validateSafeId(req.params.evRef, "evidence_ref");
    const ev = store.updateEvidence(caseId, evRef, req.body ?? {});
    res.json({ evidence: ev });
  })
);

app.delete(
  "/api/cases/:caseId/evidence/:evRef",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const evRef = validateSafeId(req.params.evRef, "evidence_ref");
    res.json(store.deleteEvidence(caseId, evRef));
  })
);

// ---------------------------------------------------------------------------
// Module 5 & 4: Notes, Context Extraction Review & Timeline
// ---------------------------------------------------------------------------

app.post(
  "/api/cases/:caseId/notes",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const note = store.createNote(caseId, req.body ?? {});
    res.status(201).json({ note });
  })
);

app.put(
  "/api/cases/:caseId/notes/:noteRef",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const noteRef = validateSafeId(req.params.noteRef, "note_ref");
    const note = store.editNote(caseId, noteRef, req.body ?? {});
    res.json({ note });
  })
);

app.post(
  "/api/cases/:caseId/notes/:noteRef/extract",
  wrapAsync(async (req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const noteRef = validateSafeId(req.params.noteRef, "note_ref");
    const body = req.body ?? {};
    const out = await store.extractCandidatesForNoteAsync(caseId, noteRef, {
      use_groq: body.use_groq !== false,
      actor: body.actor,
    });
    res.status(201).json(out);
  })
);

app.post(
  "/api/cases/:caseId/extractions/:candidateId/review",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const candidateId = validateSafeId(req.params.candidateId, "candidate_id");
    const out = store.reviewExtractionCandidate(caseId, candidateId, req.body ?? {});
    res.json(out);
  })
);

app.post(
  "/api/cases/:caseId/context",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const ctx = store.addManualContext(caseId, req.body ?? {});
    res.status(201).json({ context: ctx });
  })
);

app.patch(
  "/api/cases/:caseId/context/:contextId",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const contextId = validateSafeId(req.params.contextId, "context_id");
    const ctx = store.updateContextEntry(caseId, contextId, req.body ?? {});
    res.json({ context: ctx });
  })
);

app.patch(
  "/api/cases/:caseId/context/:contextId/withdraw",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const contextId = validateSafeId(req.params.contextId, "context_id");
    const ctx = store.withdrawContextEntry(caseId, contextId, req.body ?? {});
    res.json({ context: ctx });
  })
);

app.post(
  "/api/cases/:caseId/context/verify-all",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const out = store.verifyAllContextEntries(caseId, req.body?.actor);
    res.json(out);
  })
);

app.post(
  "/api/cases/:caseId/timeline/regenerate",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    res.json(store.regenerateTimeline(caseId));
  })
);

// ---------------------------------------------------------------------------
// Module 1: Deterministic Tier A Analysis & Live Groq Tier B Advisory Review
// ---------------------------------------------------------------------------

app.post(
  "/api/cases/:caseId/analysis/run",
  wrapAsync(async (req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    const snap = await store.runCaseAnalysisAsync(caseId, {
      run_tier_b: body.run_tier_b !== false,
      categories: Array.isArray(body.categories) ? body.categories : undefined,
      actor: body.actor,
    });
    res.json({ snapshot: snap });
  })
);

app.post(
  "/api/cases/:caseId/analysis/findings/:suggestionId/review",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const suggestionId = validateSafeId(req.params.suggestionId, "suggestion_id");
    const finding = store.reviewAdvisoryFinding(caseId, suggestionId, req.body ?? {});
    res.json({ finding });
  })
);

// ---------------------------------------------------------------------------
// Pillar 3: Case-Aware Investigative Assistant (Conversational & Grounded)
// ---------------------------------------------------------------------------

app.get(
  "/api/cases/:caseId/agent/messages",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    res.json({ messages: store.getAgentMessages(caseId) });
  })
);

app.post(
  "/api/cases/:caseId/agent/messages",
  wrapAsync(async (req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    const out = await store.sendAgentMessageAsync(caseId, String(body.message ?? ""), {
      use_llm: body.use_llm !== false,
    });
    res.status(201).json(out);
  })
);

app.post("/api/cases/:caseId/agent/messages/stream", async (req, res) => {
  let clientDisconnected = false;
  res.on("close", () => {
    if (!res.writableEnded) {
      clientDisconnected = true;
    }
  });

  const emitSse = (event: string, data: unknown) => {
    if (clientDisconnected || res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    const message = String(body.message ?? "").trim();
    if (!message) {
      res.status(400).json({ error: "Please enter a question for the investigative assistant." });
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const out = await store.sendAgentMessageAsync(caseId, message, {
      use_llm: body.use_llm !== false,
      callbacks: {
        onStatus: (stage, label) => emitSse("status", { stage, label }),
        onToken: (delta) => emitSse("token", { delta }),
      },
    });

    emitSse("done", out);
    if (!res.writableEnded) res.end();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      const status =
        typeof (err as { status?: number })?.status === "number"
          ? (err as { status: number }).status
          : 500;
      res.status(status).json({ error: msg });
      return;
    }
    emitSse("error", { error: msg });
    if (!res.writableEnded) res.end();
  }
});

app.delete(
  "/api/cases/:caseId/agent/messages",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    store.clearAgentMessages(caseId);
    res.json({ ok: true });
  })
);

// ---------------------------------------------------------------------------
// Open Questions & Verification Checklist
// ---------------------------------------------------------------------------

app.post(
  "/api/cases/:caseId/questions",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const q = store.addOpenQuestion(caseId, req.body ?? {});
    res.status(201).json({ question: q });
  })
);

app.patch(
  "/api/cases/:caseId/questions/:questionId",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const questionId = validateSafeId(req.params.questionId, "question_id");
    const q = store.toggleOpenQuestion(caseId, questionId, req.body ?? {});
    res.json({ question: q });
  })
);

// ---------------------------------------------------------------------------
// Module 3: Spatial Planes, Calibrations, Checkpoints, Positions & Measurements
// ---------------------------------------------------------------------------

app.get(
  "/api/cases/:caseId/planes",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    res.json({ planes: store.requireCase(caseId).planes });
  })
);

app.post(
  "/api/cases/:caseId/planes",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    res.json(store.createPlane(caseId, req.body ?? {}));
  })
);

app.post(
  "/api/cases/:caseId/spatial/auto-map",
  wrapAsync(async (req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    const photoId = validateSafeId(body.photo_id, "photo_id");
    const out = await store.generateAutoSpatialMapAsync(caseId, photoId, {
      plane_name: body.plane_name,
      known_width_m:
        body.known_width_m !== undefined && body.known_width_m !== null && body.known_width_m !== ""
          ? Number(body.known_width_m)
          : null,
      known_length_m:
        body.known_length_m !== undefined && body.known_length_m !== null && body.known_length_m !== ""
          ? Number(body.known_length_m)
          : null,
      require_dimensions: Boolean(body.require_dimensions),
      use_sam3_surfaces: body.use_sam3_surfaces !== false,
      actor: body.actor,
    });
    res.status(201).json(out);
  })
);

app.post(
  "/api/cases/:caseId/planes/:planeId/revisions/:revId/confirm",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    validateSafeId(req.params.planeId, "plane_id");
    const revId = validateSafeId(req.params.revId, "plane_revision_id");
    res.json({ revision: store.confirmPlaneRevision(caseId, revId) });
  })
);

app.get(
  "/api/cases/:caseId/planes/:planeId/multiphoto",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const planeId = validateSafeId(req.params.planeId, "plane_id");
    res.json(store.getPlaneMultiphotoSummary(caseId, planeId));
  })
);

app.get(
  "/api/cases/:caseId/calibrations",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const caseRec = store.requireCase(caseId);
    res.json({
      calibrations: caseRec.calibrations.map((c) => ({
        calibration: c.calibration,
        revisions: c.revisions.map((w) => ({
          revision: w.revision,
          status: { is_current: store.isCalibrationCurrent(caseRec, w) },
          control_points: w.control_points,
          checkpoints: w.checkpoints,
        })),
      })),
    });
  })
);

app.post(
  "/api/cases/:caseId/calibrations/draft",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    res.json(
      store.createCalibrationDraft(caseId, {
        photo_id: validateSafeId(body.photo_id, "photo_id"),
        plane_id: validateSafeId(body.plane_id, "plane_id"),
        correspondences: body.correspondences,
        method: body.method,
        pixels_per_unit: body.pixels_per_unit,
        actor: body.actor,
      })
    );
  })
);

app.get(
  "/api/cases/:caseId/calibrations/:calRevId/draft-rectified.png",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const calRevId = validateSafeId(req.params.calRevId, "calibration_revision_id");
    const caseRec = store.requireCase(caseId);
    const png = caseRec.draftRectifiedPngs.get(calRevId);
    if (!png) throw new SpatialValidationError(`Draft rectified preview for '${calRevId}' not found.`, 404);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(png);
  })
);

app.post(
  "/api/cases/:caseId/calibrations/:calRevId/checkpoints",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const calRevId = validateSafeId(req.params.calRevId, "calibration_revision_id");
    res.json(store.addCheckpoint(caseId, calRevId, req.body ?? {}));
  })
);

app.post(
  "/api/cases/:caseId/calibrations/:calRevId/confirm",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const calRevId = validateSafeId(req.params.calRevId, "calibration_revision_id");
    res.json(store.confirmCalibration(caseId, calRevId, req.body ?? {}));
  })
);

app.get(
  "/api/cases/:caseId/assets/:assetFile",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const rawFile = String(req.params.assetFile || "");
    if (!rawFile.endsWith(".png")) throw new SpatialValidationError("Asset path must end with .png.", 404);
    const assetId = validateSafeId(rawFile.slice(0, -4), "asset_id");
    const caseRec = store.requireCase(caseId);
    const asset = caseRec.spatialAssets.get(assetId);
    if (!asset) throw new SpatialValidationError(`Spatial asset '${assetId}' not found.`, 404);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(asset.pngBytes);
  })
);

app.get(
  "/api/cases/:caseId/positions",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const caseRec = store.requireCase(caseId);
    res.json({
      positions: caseRec.positions.map((p) => ({
        position: p.position,
        revisions: p.revisions.map((r) => ({
          revision: r,
          status: { is_current: store.isPositionCurrent(caseRec, r) },
        })),
      })),
    });
  })
);

app.post(
  "/api/cases/:caseId/positions/suggest",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    res.json(
      store.suggestPosition(caseId, {
        photo_id: validateSafeId(body.photo_id, "photo_id"),
        calibration_revision_id: validateSafeId(body.calibration_revision_id, "calibration_revision_id"),
        evidence_id: body.evidence_id ?? null,
        det_ref: body.det_ref ?? null,
        method: body.method,
      })
    );
  })
);

app.post(
  "/api/cases/:caseId/positions/draft",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    res.json(
      store.createPositionDraft(caseId, {
        evidence_id: String(body.evidence_id || ""),
        calibration_revision_id: validateSafeId(body.calibration_revision_id, "calibration_revision_id"),
        image_u: Number(body.image_u),
        image_v: Number(body.image_v),
        det_ref: body.det_ref ?? null,
        positioning_method: body.positioning_method,
        plane_membership_confirmed: body.plane_membership_confirmed,
        off_plane_flag: body.off_plane_flag,
        notes: body.notes ?? null,
        actor: body.actor,
      })
    );
  })
);

app.post(
  "/api/cases/:caseId/positions/off-plane",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    res.json({
      revision: store.markOffPlane(caseId, {
        evidence_id: String(body.evidence_id || ""),
        photo_id: validateSafeId(body.photo_id, "photo_id"),
        calibration_revision_id: validateSafeId(body.calibration_revision_id, "calibration_revision_id"),
        reason: String(body.reason ?? body.off_plane_reason ?? ""),
        det_ref: body.det_ref ?? null,
        actor: body.actor,
      }),
    });
  })
);

app.post(
  "/api/cases/:caseId/positions/:posRevId/confirm",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const posRevId = validateSafeId(req.params.posRevId, "position_revision_id");
    const body = req.body ?? {};
    res.json({ revision: store.confirmPosition(caseId, posRevId, body.plane_membership_confirmed === true) });
  })
);

app.get(
  "/api/cases/:caseId/measurements",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const caseRec = store.requireCase(caseId);
    res.json({
      measurements: caseRec.measurements.map((m) => ({
        measurement: m.measurement,
        status: { is_current: true },
      })),
    });
  })
);

app.post(
  "/api/cases/:caseId/measurements",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    res.json(
      store.measurePositions(caseId, {
        position_revision_id_a: validateSafeId(body.position_revision_id_a, "position_revision_id_a"),
        position_revision_id_b: validateSafeId(body.position_revision_id_b, "position_revision_id_b"),
        measurement_type: body.measurement_type,
        include_uncertainty: body.include_uncertainty,
        uncertainty_config: body.uncertainty_config,
        sigma_control_px: body.sigma_control_px,
        sigma_position_px: body.sigma_position_px,
        n_samples: body.n_samples,
        seed: body.seed,
        save: body.save,
        actor: body.actor,
      })
    );
  })
);

app.post(
  "/api/cases/:caseId/export-selections",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    res.json({
      selection: store.selectExportPosition(
        caseId,
        String(body.evidence_id || ""),
        validateSafeId(body.position_revision_id, "position_revision_id"),
        body.actor
      ),
    });
  })
);

app.get(
  "/api/cases/:caseId/integrity",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const report = store.verifyCaseIntegrity(caseId);
    res.json({ spatial: report, workspace: report });
  })
);

// ---------------------------------------------------------------------------
// Module 6: Forensic PDF Dossier Generation & Immutable Revisions
// ---------------------------------------------------------------------------

app.get(
  "/api/cases/:caseId/reports",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const caseRec = store.requireCase(caseId);
    const liveFp = store.computeCaseSourceFingerprint(caseRec);
    res.json({
      reports: caseRec.reports.map((rpt) => ({
        case_id: rpt.case_id,
        report_id: rpt.report_id,
        title: rpt.title,
        current_revision_id: rpt.current_revision_id,
        created_by: rpt.created_by,
        created_at: rpt.created_at,
        updated_at: rpt.updated_at,
        revisions: rpt.revisions.map(({ pdfBytes: _omit, ...rev }) => ({
          ...rev,
          is_current_state: rev.source_fingerprint_sha256 === liveFp,
          preview_url: `/api/cases/${encodeURIComponent(caseId)}/reports/${encodeURIComponent(rev.report_revision_id)}/pdf`,
          download_url: `/api/cases/${encodeURIComponent(caseId)}/reports/${encodeURIComponent(rev.report_revision_id)}/pdf?download=1`,
        })),
      })),
    });
  })
);

app.post(
  "/api/cases/:caseId/reports/generate",
  wrapAsync(async (req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const body = req.body ?? {};
    const reportId = body.report_id ? validateSafeId(body.report_id, "report_id") : null;
    const { report, revision } = await store.generateReport(caseId, {
      report_id: reportId,
      title: body.title ?? null,
      config: body.config ?? body,
      actor: body.actor,
    });
    const { pdfBytes: _omit, ...revMeta } = revision;
    res.json({
      report: {
        case_id: report.case_id,
        report_id: report.report_id,
        title: report.title,
        current_revision_id: report.current_revision_id,
      },
      revision: {
        ...revMeta,
        preview_url: `/api/cases/${encodeURIComponent(caseId)}/reports/${encodeURIComponent(revision.report_revision_id)}/pdf`,
        download_url: `/api/cases/${encodeURIComponent(caseId)}/reports/${encodeURIComponent(revision.report_revision_id)}/pdf?download=1`,
      },
    });
  })
);

app.get(
  "/api/cases/:caseId/reports/:revId/pdf",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const revId = validateSafeId(req.params.revId, "report_revision_id");
    const rev = store.findReportRevision(caseId, revId);
    const dl = String(req.query.download || "0");
    const disp = dl === "1" || dl === "true" || dl === "yes" ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${disp}; filename="${rev.report_revision_id}.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(rev.pdfBytes);
  })
);

app.get(
  "/api/cases/:caseId/reports/:revId/integrity",
  wrapAsync((req, res) => {
    const caseId = validateSafeId(req.params.caseId, "case_id");
    const revId = validateSafeId(req.params.revId, "report_revision_id");
    const rev = store.findReportRevision(caseId, revId);
    const liveSha = store.db.verifyCaseAssetsIntegrity(caseId);
    res.json({
      ok: liveSha.ok,
      report_revision_id: rev.report_revision_id,
      pdf_sha256: rev.pdf_sha256,
      source_fingerprint_sha256: rev.source_fingerprint_sha256,
    });
  })
);

// ---------------------------------------------------------------------------
// Phase S2 Prototype Compatibility Routes
// ---------------------------------------------------------------------------

app.get("/api/demo-scene", (req, res) => {
  const exif = Number(req.query.exif_orientation ?? 1);
  const scene = buildSyntheticDemoScene(exif);
  store.draftScenes.set(scene.scene_id, scene);
  res.json({
    scene_id: scene.scene_id,
    draft_only: true,
    exif_orientation: scene.exif_orientation,
    canonical_width: scene.width,
    canonical_height: scene.height,
    source_sha256: scene.sha256,
    plane_width_m: scene.plane_width_m,
    plane_length_m: scene.plane_length_m,
    corners_uv: scene.corners_uv,
    suggested_corners: scene.corners_uv.map(([u, v], i) => ({ label: CORNER_LABELS[i], u, v })),
    image_url: `/api/scenes/${scene.scene_id}/image.png`,
    detections: Object.values(scene.detections).map((d) => ({
      det_id: d.det_id,
      evidence_ref: d.evidence_ref,
      label: d.label,
      bbox_xyxy: d.bbox_xyxy,
      anchor_uv: d.anchor_uv,
      true_plane_xy: d.true_plane_xy,
      mask_url: `/api/scenes/${scene.scene_id}/masks/${d.det_id}.png`,
    })),
  });
});

app.get("/api/scenes/:sceneId/image.png", (req, res) => {
  const scene = store.draftScenes.get(req.params.sceneId);
  if (!scene) return res.status(404).json({ error: "Scene not found." });
  res.setHeader("Content-Type", "image/png");
  return res.send(scene.pngBytes);
});

app.get("/api/scenes/:sceneId/masks/:detFile", (req, res) => {
  const scene = store.draftScenes.get(req.params.sceneId);
  const detId = String(req.params.detFile || "").replace(/\.png$/, "");
  const det = scene?.detections[detId];
  if (!scene || !det) return res.status(404).json({ error: "Mask not found." });
  const rgba: [number, number, number, number] = det.det_id === "d1" ? [30, 58, 95, 110] : [146, 64, 14, 110];
  res.setHeader("Content-Type", "image/png");
  return res.send(encodeMaskRgbaPng(det.mask, scene.width, scene.height, rgba));
});

app.post(
  "/api/draft/calibrate",
  wrapAsync((req, res) => {
    const body = req.body ?? {};
    const scene = store.draftScenes.get(String(body.scene_id || ""));
    if (!scene) throw new SpatialValidationError("Scene not found.", 404);
    const calState = String(body.calibration_state || "metric_calibrated");
    const pw = Number(body.plane_width_m ?? body.plane_width ?? 4.0);
    const pl = Number(body.plane_length_m ?? body.plane_length ?? 3.0);
    const rawCorners = body.corners ?? body.correspondences ?? [];
    const planeCoords: Array<[number, number]> =
      calState === "metric_calibrated"
        ? [[0, 0], [pw, 0], [pw, pl], [0, pl]]
        : [[0, 0], [pw / Math.max(pl, 1e-6), 0], [pw / Math.max(pl, 1e-6), 1.0], [0, 1.0]];
    const unit = calState === "metric_calibrated" ? "meters" : "relative";
    const corrs: Correspondence[] = rawCorners.map((c: { u: number; v: number; label?: string }, idx: number) => ({
      imagePoint: { u: Number(c.u), v: Number(c.v) },
      planePoint: { x: planeCoords[idx][0], y: planeCoords[idx][1], unit },
      label: String(c.label || CORNER_LABELS[idx]),
    }));
    const sol = estimateHomography(corrs, scene.width, scene.height, {
      method: "four_point",
      calibrationState: calState,
      planeWidth: pw,
      planeLength: pl,
      aspectRatio: pw / Math.max(pl, 1e-6),
    });
    const rect = rectifyPlanarImage(
      scene.rgb,
      scene.width,
      scene.height,
      sol.H,
      planeCoords[2][0],
      planeCoords[2][1],
      unit,
      DEFAULT_RENDER_PX_PER_UNIT
    );
    const calId = `cal_${Date.now().toString(36)}`;
    store.draftCalibrations.set(calId, {
      calibration_id: calId,
      scene_id: scene.scene_id,
      solution: sol,
      rectPngBytes: rect.pngBytes,
      rectWidth: rect.outputWidth,
      rectHeight: rect.outputHeight,
      pixelsPerUnit: rect.effectivePixelsPerUnit,
      planeWidth: planeCoords[2][0],
      planeLength: planeCoords[2][1],
    });
    res.json({
      calibration_id: calId,
      scene_id: scene.scene_id,
      draft_only: true,
      calibration_state: sol.calibrationState,
      unit: sol.unit,
      quality_state: sol.qualityState,
      rectified_width: rect.outputWidth,
      rectified_height: rect.outputHeight,
      pixels_per_unit: rect.effectivePixelsPerUnit,
      rectified_image_url: `/api/calibrations/${calId}/rectified.png`,
    });
  })
);

app.get("/api/calibrations/:calId/rectified.png", (req, res) => {
  const cal = store.draftCalibrations.get(req.params.calId);
  if (!cal) return res.status(404).json({ error: "Calibration not found." });
  res.setHeader("Content-Type", "image/png");
  return res.send(cal.rectPngBytes);
});

app.post(
  "/api/draft/map-point",
  wrapAsync((req, res) => {
    const body = req.body ?? {};
    const cal = store.draftCalibrations.get(String(body.calibration_id || ""));
    if (!cal) throw new SpatialValidationError("Calibration not found.", 404);
    const pt = { u: Number(body.u), v: Number(body.v) };
    const pln = imageToPlane(cal.solution.H, pt, cal.solution.unit);
    res.json({ plane_x: pln.x, plane_y: pln.y, unit: pln.unit, supported: isPointInPolygon(pt, cal.solution.supportedPolygonPx) });
  })
);

app.post(
  "/api/draft/inverse-map-point",
  wrapAsync((req, res) => {
    const body = req.body ?? {};
    const cal = store.draftCalibrations.get(String(body.calibration_id || ""));
    if (!cal) throw new SpatialValidationError("Calibration not found.", 404);
    const px = body.plane_x !== undefined ? Number(body.plane_x) : Number(body.col) / cal.pixelsPerUnit;
    const py = body.plane_y !== undefined ? Number(body.plane_y) : Number(body.row) / cal.pixelsPerUnit;
    const imgPt = planeToImage(cal.solution.HInv, { x: px, y: py });
    const supported = isPointInPolygon(imgPt, cal.solution.supportedPolygonPx);
    res.status(supported ? 200 : 400).json({ u: imgPt.u, v: imgPt.v, supported });
  })
);

app.all("/api/*", (_req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SpatialValidationError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  const message = err instanceof Error ? err.message : "Internal investigation workspace error.";
  res.status(400).json({ error: message });
});

// ---------------------------------------------------------------------------
// Mount Vite Dev Middleware (dev) or Built Static Dist (production)
// ---------------------------------------------------------------------------

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(DIST_DIR, "index.html"));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Forensic Investigation Workspace listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
