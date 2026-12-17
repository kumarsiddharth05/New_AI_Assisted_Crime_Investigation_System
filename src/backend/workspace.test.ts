import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkspaceStore } from "./workspaceStore.ts";
import { buildSyntheticDemoScene } from "./image.ts";
import {
  extractGroundedCandidatesFromNote,
  parseTimeExpression,
  reconstructTimelineFromContext,
  runDeterministicTierA,
} from "./analysis.ts";

function makeTempStore(seedIfEmpty = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forensic-casebook-test-"));
  const dbPath = path.join(dir, "investigation.db");
  const assetsDir = path.join(dir, "workspace");
  const store = new WorkspaceStore({ dbPath, assetsDir, seedIfEmpty });
  return { dir, dbPath, assetsDir, store };
}

test("Fresh installation starts with genuine empty workspace (0 cases) and loads demo samples only on explicit request", () => {
  const { dir, dbPath, assetsDir, store } = makeTempStore(false);
  try {
    assert.equal(store.cases.size, 0);
    assert.equal(store.listCaseSummaries().length, 0);

    // User creates their own first investigation from zero
    const created = store.createCase({
      title: "Harbor Warehouse Entry",
      location: "Dock 4, Unit B",
      investigator: "Det. K. Rivera",
    });
    assert.equal(created.case_id, "CASE-001");
    assert.equal(store.cases.size, 1);

    // Explicitly loading demo samples preserves user's case and is idempotent
    const firstLoad = store.loadSampleDemoCases();
    assert.deepEqual(firstLoad.loaded_case_ids, ["CASE-RPT-001", "CASE-MIN-001"]);
    assert.equal(store.cases.size, 3);
    assert.ok(store.cases.has("CASE-001"));

    const secondLoad = store.loadSampleDemoCases();
    assert.deepEqual(secondLoad.loaded_case_ids, []);
    assert.equal(store.cases.size, 3);

    // Restart from disk preserves all 3 cases
    const reopened = new WorkspaceStore({ dbPath, assetsDir, seedIfEmpty: false });
    assert.equal(reopened.cases.size, 3);
    assert.ok(reopened.cases.has("CASE-001"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite persistence survives store restart with SHA-256 integrity intact", async () => {
  const { dir, dbPath, assetsDir, store } = makeTempStore();
  try {
    assert.ok(store.cases.has("CASE-RPT-001"));
    assert.ok(store.cases.has("CASE-MIN-001"));

    // Create a custom note + generate a PDF report revision
    const created = store.createNote("CASE-RPT-001", {
      text: "At 22:45 Officer Patel secured the hallway perimeter.",
      note_type: "scene_log",
      author: "Off. Patel",
    });
    assert.equal(created.revision, 1);

    const gen = await store.generateReport("CASE-RPT-001", {
      title: "Persistence Verification Dossier",
    });
    assert.ok(gen.revision.page_count >= 5);
    assert.equal(gen.revision.is_current_state, true);

    // Re-open store from disk (simulating server restart)
    const reopened = new WorkspaceStore({ dbPath, assetsDir });
    const ws = reopened.getFullCasePayload("CASE-RPT-001");
    assert.equal(ws.integrity.ok, true);
    assert.ok(ws.notes.some((n) => n.ref === created.ref));
    assert.equal(ws.reports.length, 1);
    assert.equal(ws.reports[0].revisions[0].is_current_state, true);

    const rev = reopened.findReportRevision("CASE-RPT-001", gen.revision.report_revision_id);
    assert.equal(rev.pdfBytes.subarray(0, 5).toString("ascii"), "%PDF-");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Authority firewall: unreviewed/dismissed detections and pending/rejected extractions stay excluded", () => {
  const { dir, store } = makeTempStore();
  try {
    const ws = store.getFullCasePayload("CASE-RPT-001");
    const unreviewed = ws.detections.find((d) => d.disposition === "unreviewed");
    assert.ok(unreviewed, "Seed case should include an unreviewed machine detection");

    // Promoting an unreviewed detection must fail
    assert.throws(() => {
      store.promoteDetectionToEvidence("CASE-RPT-001", unreviewed.ref, {});
    });

    // Dismissing without a rationale must fail
    assert.throws(() => {
      store.reviewDetection("CASE-RPT-001", unreviewed.ref, {
        disposition: "dismissed",
        reason: "   ",
      });
    });

    // Extracting candidates stages them as pending and does NOT auto-insert into confirmed_context
    const beforeCtxCount = ws.confirmed_context.length;
    const note = store.createNote("CASE-RPT-001", {
      text: "At 23:10 witness Nadia reported the side gate was locked.",
      note_type: "witness_statement",
      author: "Det. Rao",
    });
    const staged = store.extractCandidatesForNote("CASE-RPT-001", note.ref);
    assert.ok(staged.length >= 1);
    assert.ok(staged.every((c) => c.status === "pending"));

    const afterExtract = store.getFullCasePayload("CASE-RPT-001");
    assert.equal(afterExtract.confirmed_context.length, beforeCtxCount);

    // Rejecting requires a rationale and keeps confirmed_context unchanged
    assert.throws(() => {
      store.reviewExtractionCandidate("CASE-RPT-001", staged[0].candidate_id, {
        decision: "reject",
        rejection_reason: "",
      });
    });
    store.reviewExtractionCandidate("CASE-RPT-001", staged[0].candidate_id, {
      decision: "reject",
      rejection_reason: "Unverified hearsay",
    });
    const afterReject = store.getFullCasePayload("CASE-RPT-001");
    assert.equal(afterReject.confirmed_context.length, beforeCtxCount);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Immutable note revisions preserve history and mark prior report snapshots historical", async () => {
  const { dir, store } = makeTempStore();
  try {
    const rep = await store.generateReport("CASE-RPT-001", { title: "Rev 1 Snapshot" });
    assert.equal(rep.revision.is_current_state, true);

    const beforeWs = store.getFullCasePayload("CASE-RPT-001");
    const n1 = beforeWs.notes.find((n) => n.ref === "note.N1")!;
    const prevRev = n1.revision;
    const prevCount = n1.revisions.length;
    const prevText = n1.text;

    const edited = store.editNote("CASE-RPT-001", "note.N1", {
      text: `${prevText} Addendum: photographed threshold scuffs.`,
      author: "Det. A. Rao",
    });
    assert.equal(edited.revision, prevRev + 1);
    assert.equal(edited.revisions.length, prevCount + 1);
    assert.equal(edited.revisions[prevCount - 1].text, prevText);

    const afterWs = store.getFullCasePayload("CASE-RPT-001");
    assert.equal(afterWs.reports[0].revisions[0].is_current_state, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Minimal incomplete case CASE-MIN-001 generates valid honest PDF without fabricating data", async () => {
  const { dir, store } = makeTempStore();
  try {
    const ws = store.getFullCasePayload("CASE-MIN-001");
    assert.equal(ws.photos.length, 0);
    assert.equal(ws.evidence.length, 0);
    assert.equal(ws.planes.length, 0);

    const gen = await store.generateReport("CASE-MIN-001", { title: "Minimal Honest Dossier" });
    assert.ok(gen.revision.page_count >= 3);
    const rev = store.findReportRevision("CASE-MIN-001", gen.revision.report_revision_id);
    assert.equal(rev.pdfBytes.subarray(0, 5).toString("ascii"), "%PDF-");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Pure deterministic timeline parser, extraction grounding, and Tier A rules", () => {
  const exact = parseTimeExpression("At 22:15 witness heard glass break");
  assert.equal(exact.precision, "exact");
  assert.equal(exact.start_minutes, 22 * 60 + 15);

  const range = parseTimeExpression("Between 22:10 and 22:25 the lamp flickered");
  assert.equal(range.precision, "interval");
  assert.equal(range.start_minutes, 22 * 60 + 10);
  assert.equal(range.end_minutes, 22 * 60 + 25);

  const cands = extractGroundedCandidatesFromNote(
    "At 22:15 neighbor reported hearing a loud crash near the study door. Window latch was intact.",
    "witness_statement",
    "Det. Rao"
  );
  assert.ok(cands.length >= 2);
  for (const c of cands) {
    assert.ok(c.source_excerpt.length > 0);
  }

  const timeline = reconstructTimelineFromContext([
    {
      context_id: "CTX1",
      category: "witness_statement",
      content: "Witness heard impact",
      source_ref: "note.N1",
      attribution: "Neighbor",
      temporal_expression: "22:15",
      status: "active",
    },
    {
      context_id: "CTX2",
      category: "temporal_information",
      content: "Door alarm armed",
      source_ref: "note.N2",
      attribution: "Panel",
      temporal_expression: "22:10-22:20",
      status: "active",
    },
  ]);
  assert.equal(timeline.events.length, 2);
  assert.equal(timeline.overlapping_pairs.length, 1);

  const flags = runDeterministicTierA({
    photos: [{ photo_id: "IMG_001", ref: "photo.IMG_001", room: "study" }],
    evidence: [],
    detections: [
      {
        ref: "det.D1",
        photo_id: "IMG_001",
        label: "knife",
        disposition: "unreviewed",
      },
      {
        ref: "det.D2",
        photo_id: "IMG_001",
        label: "wallet",
        disposition: "dismissed",
        dismissal_reason: "",
      },
    ],
    notes: [
      {
        ref: "note.N1",
        note_type: "observation",
        text: "A crowbar was mentioned by the neighbor near the rear entrance.",
      },
    ],
    timeline: timeline.events,
    confirmed_positions: [],
  });
  assert.ok(flags.some((f) => f.rule === "A1"), "Should catch unreviewed detection (A1)");
  assert.ok(flags.some((f) => f.rule === "A2"), "Should catch dismissed detection without reason (A2)");
  assert.ok(flags.some((f) => f.rule === "A3"), "Should catch unrecorded physical object in notes (A3)");
});

test("Three architectural pillars: idempotent auto-extraction, one-click auto 2D map, and persistent case-aware assistant", async () => {
  const { dir, dbPath, assetsDir, store } = makeTempStore(false);
  try {
    const created = store.createCase({
      title: "Harbor Room Integration Check",
      location: "Harbor Room 404",
      investigator: "Det. K. Mercer",
    });
    const caseId = created.case_id;

    // Pillar 1: Auto-populated extraction + idempotency
    const note = store.createNote(caseId, {
      text:
        "## Initial Scene Response\n" +
        "At 20:42 Mr. Thomas Reed entered Harbor Room 404 via keycard log.\n" +
        "Approx. 20:50 Elena Bruness stated she heard loud shouting and a chair fall from Room 404.\n" +
        "At 21:05 Dr. S. Patel documented a 3cm laceration on Thomas Reed's left forearm.\n" +
        "It remains uncertain whether the balcony latch was unlocked before 20:42.",
      note_type: "observation",
      author: "Det. K. Mercer",
    });

    const ext1 = await store.extractCandidatesForNoteAsync(caseId, note.ref, { use_groq: false });
    assert.ok(ext1.auto_populated_count >= 3, "Should auto-populate context records without manual queue");
    assert.ok(ext1.entities.some((e) => e.canonical_name.includes("Thomas Reed")));
    assert.ok(ext1.timeline.length >= 3, "Should build unified chronological timeline");

    const countBefore = store.getFullCasePayload(caseId).confirmed_context.filter((c) => c.status === "active").length;
    await store.extractCandidatesForNoteAsync(caseId, note.ref, { use_groq: false });
    const countAfter = store.getFullCasePayload(caseId).confirmed_context.filter((c) => c.status === "active").length;
    assert.equal(countAfter, countBefore, "Re-running extraction must be idempotent");

    // Pillar 2: One-click Auto 2D Map (unscaled -> metric upgrade + deduplicated measurements)
    const demoScene = buildSyntheticDemoScene();
    const photo = store.uploadPhoto(caseId, {
      filename: "harbor404.png",
      data_base64: demoScene.pngBytes.toString("base64"),
      room: "Harbor Room 404",
      standpoint: "Doorway looking south",
      actor: "Det. K. Mercer",
    });
    const detKnife = store.createManualDetection(caseId, photo.photo_id, {
      label: "Folding Knife",
      bbox_xyxy: [210, 340, 270, 390],
      auto_confirm: true,
      actor: "Det. K. Mercer",
    });
    const detWallet = store.createManualDetection(caseId, photo.photo_id, {
      label: "Leather Wallet",
      bbox_xyxy: [360, 330, 420, 385],
      auto_confirm: true,
      actor: "Det. K. Mercer",
    });
    const detClock = store.createManualDetection(caseId, photo.photo_id, {
      label: "Wall Clock",
      bbox_xyxy: [440, 40, 520, 115],
      auto_confirm: true,
      actor: "Det. K. Mercer",
    });
    store.promoteDetectionToEvidence(caseId, detKnife.ref, { label: "Folding Knife" });
    store.promoteDetectionToEvidence(caseId, detWallet.ref, { label: "Leather Wallet" });
    store.promoteDetectionToEvidence(caseId, detClock.ref, { label: "Wall Clock" });

    const autoUnscaled = await store.generateAutoSpatialMapAsync(caseId, photo.photo_id, {
      use_sam3_surfaces: false,
    });
    assert.equal(autoUnscaled.calibration_state, "rectified_unscaled");
    assert.ok(
      autoUnscaled.mapped_exhibits.filter((m) => m.placement_status === "mapped").length >= 2,
      "Floor-resting items should project onto floor"
    );
    assert.ok(
      autoUnscaled.mapped_exhibits.filter((m) => m.placement_status === "off_plane").length >= 1,
      "Elevated wall clock should be flagged off-plane"
    );
    assert.equal(autoUnscaled.auto_measurements.length, 0, "Unscaled map must not fabricate metric distances");

    const autoMetric = await store.generateAutoSpatialMapAsync(caseId, photo.photo_id, {
      known_width_m: 4.5,
      known_length_m: 3.8,
      use_sam3_surfaces: false,
    });
    assert.equal(autoMetric.calibration_state, "metric_calibrated");
    assert.equal(autoMetric.auto_measurements.length, 1, "Exactly one deduplicated pairwise distance for 2 floor items");

    // Pillar 3: Persistent case-isolated investigative assistant (offline deterministic fallback)
    const turn = await store.sendAgentMessageAsync(caseId, "What do we know about Thomas Reed's injuries?", {
      use_llm: false,
    });
    assert.equal(turn.used_fallback, true);
    assert.ok(
      turn.assistant_message.content.toLowerCase().includes("laceration") ||
        turn.assistant_message.content.toLowerCase().includes("reed")
    );
    assert.ok(
      turn.assistant_message.cited_refs.length >= 1 &&
        turn.assistant_message.cited_refs.some((r) => r === note.ref || r.startsWith("context.")),
      `Expected grounded case citations, got: ${JSON.stringify(turn.assistant_message.cited_refs)}`
    );

    // Reload store from disk to verify persistence
    const reopened = new WorkspaceStore({ dbPath, assetsDir, seedIfEmpty: false });
    assert.equal(reopened.getAgentMessages(caseId).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Delete photo/evidence/case cleanup, mandatory floorplan dims, per-photo maps, and >100 chat persistence", async () => {
  const { dir, dbPath, assetsDir, store } = makeTempStore(false);
  try {
    const keepCase = store.createCase({ title: "Case To Keep", investigator: "Det. Keep" });
    const created = store.createCase({ title: "Temp Workflow Case", investigator: "Det. K. Mercer" });
    const caseId = created.case_id;

    const demoScene = buildSyntheticDemoScene();
    const photo1 = store.uploadPhoto(caseId, {
      filename: "room_a.png",
      data_base64: demoScene.pngBytes.toString("base64"),
      room: "Room A",
      actor: "Det. K. Mercer",
    });
    const photo2 = store.uploadPhoto(caseId, {
      filename: "room_b.png",
      data_base64: demoScene.pngBytes.toString("base64"),
      room: "Room B",
      actor: "Det. K. Mercer",
    });

    // 6 confirmed floor detections + 1 unreviewed detection on photo1
    for (let i = 0; i < 6; i++) {
      const det = store.createManualDetection(caseId, photo1.photo_id, {
        label: `Floor Item ${i + 1}`,
        bbox_xyxy: [140 + i * 55, 340, 175 + i * 55, 380],
        auto_confirm: true,
        actor: "Det. K. Mercer",
      });
      store.promoteDetectionToEvidence(caseId, det.ref, { label: `Floor Item ${i + 1}` });
    }
    store.createManualDetection(caseId, photo1.photo_id, {
      label: "Unreviewed Chair",
      bbox_xyxy: [50, 300, 110, 380],
      auto_confirm: false,
      actor: "Det. K. Mercer",
    });

    // 2 confirmed floor detections on photo2
    const p2d1 = store.createManualDetection(caseId, photo2.photo_id, {
      label: "Badge",
      bbox_xyxy: [180, 350, 230, 390],
      auto_confirm: true,
      actor: "Det. K. Mercer",
    });
    const p2d2 = store.createManualDetection(caseId, photo2.photo_id, {
      label: "Keyring",
      bbox_xyxy: [340, 350, 390, 390],
      auto_confirm: true,
      actor: "Det. K. Mercer",
    });
    store.promoteDetectionToEvidence(caseId, p2d1.ref, { label: "Badge" });
    store.promoteDetectionToEvidence(caseId, p2d2.ref, { label: "Keyring" });

    // require_dimensions: true rejects missing dimensions
    await assert.rejects(
      () =>
        store.generateAutoSpatialMapAsync(caseId, photo1.photo_id, {
          require_dimensions: true,
          use_sam3_surfaces: false,
        }),
      /width and length/i
    );

    // Generate map for photo1: only the 6 confirmed items (not unreviewed) & pairwise distances for all 6 (15 pairs)
    const map1 = await store.generateAutoSpatialMapAsync(caseId, photo1.photo_id, {
      known_width_m: 6.0,
      known_length_m: 5.0,
      require_dimensions: true,
      use_sam3_surfaces: false,
    });
    assert.equal(map1.mapped_exhibits.length, 6);
    assert.equal(map1.auto_measurements.length, 15, "Should generate pairwise distances for >5 floor exhibits");

    // Generate independent map for photo2
    const map2 = await store.generateAutoSpatialMapAsync(caseId, photo2.photo_id, {
      known_width_m: 4.0,
      known_length_m: 3.5,
      require_dimensions: true,
      use_sam3_surfaces: false,
    });
    assert.notEqual(map1.plane_id, map2.plane_id);
    assert.equal(map2.mapped_exhibits.length, 2);

    // Delete one confirmed evidence item and verify position/detection unlink cleanup
    const beforeEvCount = store.getFullCasePayload(caseId).evidence.length;
    const ev1 = store.getFullCasePayload(caseId).evidence[0];
    store.deleteEvidence(caseId, ev1.ref);
    const afterEvWs = store.getFullCasePayload(caseId);
    assert.equal(afterEvWs.evidence.length, beforeEvCount - 1);
    assert.equal(afterEvWs.evidence.some((e) => e.ref === ev1.ref), false);
    assert.equal(afterEvWs.integrity.ok, true);

    // Delete photo2 and verify photo2 + its plane + photo2-only evidence are removed cleanly
    store.deletePhoto(caseId, photo2.photo_id);
    const afterPhotoWs = store.getFullCasePayload(caseId);
    assert.equal(afterPhotoWs.photos.length, 1);
    assert.equal(afterPhotoWs.planes.some((p) => p.plane.plane_id === map2.plane_id), false);
    assert.equal(afterPhotoWs.evidence.some((e) => e.label === "Badge"), false);
    assert.equal(afterPhotoWs.integrity.ok, true);

    // Persist >100 assistant messages and verify no 100-message truncation
    for (let i = 0; i < 105; i++) {
      store.db.saveAgentMessage({
        message_id: `msg-bulk-${i}`,
        case_id: caseId,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Turn ${i}`,
        cited_refs: [],
        tool_traces: [],
        model: null,
        created_at: new Date(Date.now() + i * 1000).toISOString(),
      });
    }
    // Multi-case entities: both keepCase and caseId can store ENT001 without SQLite primary key collision
    const nKeep = store.createNote(keepCase.case_id, {
      text: "Witness Maria Lopez arrived at 20:15.",
      note_type: "witness_statement",
      author: "Det. Alpha",
    });
    await store.extractCandidatesForNoteAsync(keepCase.case_id, nKeep.ref, { use_groq: false });
    const nTemp = store.createNote(caseId, {
      text: "Witness Elena Bruness arrived at 20:55.",
      note_type: "witness_statement",
      author: "Det. Alpha",
    });
    await store.extractCandidatesForNoteAsync(caseId, nTemp.ref, { use_groq: false });

    const reopened = new WorkspaceStore({ dbPath, assetsDir, seedIfEmpty: false });
    assert.equal(reopened.getAgentMessages(caseId).length, 105);
    assert.ok(reopened.getFullCasePayload(keepCase.case_id).entities.length >= 1);
    assert.ok(reopened.getFullCasePayload(caseId).entities.length >= 1);

    // Delete temp case and confirm kept case remains intact
    reopened.deleteCase(caseId);
    assert.equal(reopened.cases.has(caseId), false);
    assert.equal(reopened.cases.has(keepCase.case_id), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Mandatory key fact verification counts, verifyAllContextEntries, and single Incident Report Time persist properly", async () => {
  const { dir, dbPath, assetsDir, store } = makeTempStore(false);
  try {
    const created = store.createCase({
      title: "Incident Time & Verification Test",
      location: "North Bay Office",
      investigator: "Det. K. Mercer",
      incident_window_start: "2026-12-16T21:15",
      incident_window_end: null,
    });
    const caseId = created.case_id;
    assert.equal(created.incident_window_start, "2026-12-16T21:15");
    assert.equal(created.incident_window_end, null);

    const note = store.createNote(caseId, {
      text: "At 21:20 witness Sarah Chen stated she heard shattering glass from the corridor.",
      note_type: "witness_statement",
      author: "Det. K. Mercer",
    });
    await store.extractCandidatesForNoteAsync(caseId, note.ref, { use_groq: false });

    const beforeSummary = store.listCaseSummaries().find((s) => s.case_id === caseId);
    assert.ok(beforeSummary && (beforeSummary.unverified_context_count ?? 0) >= 1);

    const verified = store.verifyAllContextEntries(caseId, "Det. K. Mercer");
    assert.ok(verified.verified_count >= 1);

    const afterSummary = store.listCaseSummaries().find((s) => s.case_id === caseId);
    assert.equal(afterSummary?.unverified_context_count, 0);

    const report = await store.generateReport(caseId, {
      title: "Verification Dossier",
    });
    const rev = store.findReportRevision(caseId, report.revision.report_revision_id);
    assert.equal(rev.pdfBytes.subarray(0, 5).toString("ascii"), "%PDF-");

    // Re-open store to verify single Incident Report Time & verified status survive restart
    const reopened = new WorkspaceStore({ dbPath, assetsDir, seedIfEmpty: false });
    const persistedCase = reopened.requireCase(caseId);
    assert.equal(persistedCase.incident_window_start, "2026-12-16T21:15");
    assert.equal(persistedCase.incident_window_end, null);
    const persistedSummary = reopened.listCaseSummaries().find((s) => s.case_id === caseId);
    assert.equal(persistedSummary?.unverified_context_count, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});



