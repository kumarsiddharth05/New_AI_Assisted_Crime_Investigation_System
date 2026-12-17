import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAgentCaseBrief,
  cleanAssistantResponse,
  executeAgentTool,
  extractValidCitedRefs,
  mergeContinuation,
  runInvestigativeAgentTurn,
  type AgentCaseSnapshot,
} from "./investigativeAgent.ts";

function buildHarborSnapshot(): AgentCaseSnapshot {
  const validRefs = new Set([
    "note.N001",
    "context.CTX001",
    "context.CTX002",
    "context.CTX003",
    "context.CTX004",
    "context.CTX005",
    "timeline.T1",
    "timeline.T2",
    "timeline.T3",
    "evidence.E1",
    "photo.P001",
    "plane.PL01",
  ]);
  return {
    case_id: "case_harbor",
    title: "Harbor Room Investigation",
    lead_investigator: "Det. Mara Lin",
    summary: "Disturbance and injury investigation in Room 4B.",
    notes: [
      {
        note_id: "N001",
        ref: "note.N001",
        title: "Initial Scene Field Note",
        note_type: "field_note",
        author: "Det. Mara Lin",
        content:
          "Mr. Thomas Reed had a 4 cm laceration above his left eyebrow.\nElena Bruness stated she saw Marcus Hayes leave Room 4B around 21:02.\nMarcus Hayes claimed he left at 20:45.",
        created_at: "2026-12-15T22:00:00Z",
      },
    ],
    entities: [
      {
        entity_id: "ENT001",
        canonical_name: "Thomas Reed",
        aliases: ["Mr. Thomas Reed", "Mr. Reed"],
        role: "victim",
        attributes: ["4 cm eyebrow laceration", "right forearm bruising"],
        source_ref: "note.N001",
        source_excerpt: "Mr. Thomas Reed had a 4 cm laceration above his left eyebrow.",
      },
      {
        entity_id: "ENT002",
        canonical_name: "Elena Bruness",
        aliases: ["Ms. Bruness"],
        role: "witness",
        attributes: ["Adjacent guest, Room 4A"],
        source_ref: "note.N001",
        source_excerpt: "Elena Bruness stated she saw Marcus Hayes leave Room 4B around 21:02.",
      },
      {
        entity_id: "ENT003",
        canonical_name: "Marcus Hayes",
        aliases: ["Mr. Hayes"],
        role: "associate",
        attributes: [],
        source_ref: "note.N001",
        source_excerpt: "Marcus Hayes claimed he left at 20:45.",
      },
    ],
    context_entries: [
      {
        context_id: "CTX001",
        ref: "context.CTX001",
        category: "investigator_observation",
        content: "Mr. Thomas Reed sustained a 4 cm laceration above his left eyebrow and right forearm bruising.",
        source_ref: "note.N001",
        source_excerpt: "Mr. Thomas Reed had a 4 cm laceration above his left eyebrow.",
        attribution: "Det. Mara Lin",
        status: "active",
        verification_status: "auto_extracted",
      },
      {
        context_id: "CTX002",
        ref: "context.CTX002",
        category: "witness_statement",
        content: "Elena Bruness reported seeing Marcus Hayes hurriedly leave Room 4B around 21:02.",
        source_ref: "note.N001",
        source_excerpt: "Elena Bruness stated she saw Marcus Hayes leave Room 4B around 21:02.",
        attribution: "Elena Bruness",
        status: "active",
        temporal_expression: "around 21:02",
        temporal_precision: "approximate",
      },
      {
        context_id: "CTX003",
        ref: "context.CTX003",
        category: "witness_statement",
        content: "Marcus Hayes claimed he left Room 4B at 20:45 and did not return.",
        source_ref: "note.N001",
        source_excerpt: "Marcus Hayes claimed he left at 20:45.",
        attribution: "Marcus Hayes",
        status: "active",
        temporal_expression: "20:45",
        temporal_precision: "exact",
      },
      {
        context_id: "CTX004",
        ref: "context.CTX004",
        category: "temporal_information",
        content: "Keycard log records Marcus Hayes exiting the lobby at 21:03.",
        source_ref: "note.N001",
        source_excerpt: "Keycard log records Marcus Hayes exiting the lobby at 21:03.",
        attribution: "Security Log",
        status: "active",
        temporal_expression: "21:03",
        temporal_precision: "exact",
      },
      {
        context_id: "CTX005",
        ref: "context.CTX005",
        category: "uncertainty",
        content: "Serology confirmation on the doorway stain is still pending.",
        source_ref: "note.N001",
        source_excerpt: "Serology confirmation on the doorway stain is still pending.",
        attribution: "Det. Mara Lin",
        status: "active",
      },
    ],
    timeline_events: [
      {
        ref: "timeline.T1",
        time_label: "20:45",
        precision: "exact",
        start_minutes: 20 * 60 + 45,
        end_minutes: null,
        description: "Marcus Hayes claims he departed Room 4B.",
        source_ref: "note.N001",
        attribution: "Marcus Hayes",
        event_time_role: "reference_to_earlier_event",
      },
      {
        ref: "timeline.T2",
        time_label: "Approx. 21:02",
        precision: "approximate",
        start_minutes: 21 * 60 + 2,
        end_minutes: null,
        description: "Elena Bruness reports seeing Marcus Hayes leave Room 4B.",
        source_ref: "note.N001",
        attribution: "Elena Bruness",
        event_time_role: "reference_to_earlier_event",
      },
      {
        ref: "timeline.T3",
        time_label: "21:03",
        precision: "exact",
        start_minutes: 21 * 60 + 3,
        end_minutes: null,
        description: "Keycard log records Marcus Hayes exiting the lobby.",
        source_ref: "note.N001",
        attribution: "Security Log",
        event_time_role: "occurrence",
      },
    ],
    overlapping_timeline_pairs: [],
    photos: [{ photo_id: "P001", ref: "photo.P001", label: "Harbor Room Overview", width: 640, height: 480 }],
    evidence_items: [
      {
        evidence_id: "E1",
        ref: "evidence.E1",
        label: "Folding Knife",
        category: "weapon",
        disposition: "confirmed",
        photo_ref: "photo.P001",
        notes: "Observed on oak floor near doorway.",
      },
    ],
    spatial_planes: [
      {
        plane_id: "PL01",
        plane_ref: "plane.PL01",
        name: "Room 4B Floor",
        calibration_state: "rectified_unscaled",
        unit: "relative",
        plane_width: 1.33,
        plane_length: 1.0,
        positions: [
          {
            position_id: "POS001",
            evidence_ref: "evidence.E1",
            label: "Folding Knife",
            geometry_type: "point",
            plane_xy: [0.42, 0.31],
            unit: "relative",
            in_supported_region: true,
            placement_status: "mapped",
            limitation_note: null,
          },
        ],
        measurements: [],
      },
    ],
    valid_refs: validRefs,
  };
}

test("agent deterministic tools retrieve person injuries, witness comparisons, and internal validations accurately", () => {
  const snap = buildHarborSnapshot();

  const reed = executeAgentTool(snap, "get_person_profile", { name: "Thomas Reed" });
  const reedObs = (reed.data.direct_observations_and_records as Array<{ content: string }>);
  assert.ok(reedObs.some((r) => r.content.includes("4 cm laceration")));

  const cmp = executeAgentTool(snap, "compare_accounts", { person_a: "Elena Bruness", person_b: "Marcus Hayes" });
  assert.equal((cmp.data.statements_a as unknown[]).length, 1);
  assert.equal((cmp.data.statements_b as unknown[]).length, 1);
  assert.ok((cmp.data.corroborating_records as Array<{ content: string }>).some((c) => c.content.includes("21:03")));

  const val = executeAgentTool(snap, "check_internal_validations", {});
  assert.equal((val.data.documented_uncertainties as unknown[]).length, 1);
  assert.equal((val.data.unscaled_spatial_planes as unknown[]).length, 1);
});

test("extractValidCitedRefs strips fabricated refs and retains only live case refs", () => {
  const snap = buildHarborSnapshot();
  const refs = extractValidCitedRefs(
    "Per context.CTX001 and timeline.T2 (not evidence.E999 or timeline.T99), see evidence.E1.",
    snap.valid_refs
  );
  assert.deepEqual(refs, ["context.CTX001", "timeline.T2", "evidence.E1"]);
});

test("runInvestigativeAgentTurn grounded fallback answers Harbor Room questions with valid citations", async () => {
  const snap = buildHarborSnapshot();
  const res = await runInvestigativeAgentTurn({
    snapshot: snap,
    history: [],
    userMessage: "What do we currently know about Thomas Reed's injuries?",
    useLlm: false,
  });

  assert.ok(res.reply.includes("4 cm laceration"));
  assert.ok(res.cited_refs.includes("context.CTX001"));
  assert.equal(res.tool_traces[0]?.tool, "get_person_profile");

  const cmpRes = await runInvestigativeAgentTurn({
    snapshot: snap,
    history: [],
    userMessage: "Compare Bruness's and Hayes's accounts.",
    useLlm: false,
  });
  assert.ok(cmpRes.reply.includes("21:02"));
  assert.ok(cmpRes.reply.includes("20:45"));
  assert.ok(cmpRes.cited_refs.includes("context.CTX002"));
  assert.ok(cmpRes.cited_refs.includes("context.CTX003"));
});

test("cleanAssistantResponse preserves complete Markdown tables and strips internal tool names", () => {
  const sample = [
    "Here is how their statements line up (see query_timeline and check_internal_validations).",
    "",
    "| Account | Claim | Tension |",
    "|-------------------|-------------------------|------------------------------|",
    "| Elena Bruness | Saw Hayes leave at 21:02 | Matches lobby keycard 21:03 |",
    "| Marcus Hayes | Says he left at 20:45 | 17-minute gap from keycard |",
    "",
    "That 17-minute discrepancy is worth pressing Hayes on next.",
  ].join("\n");

  const cleaned = cleanAssistantResponse(sample);
  assert.ok(cleaned.includes("|-------------------|-------------------------|------------------------------|"));
  assert.ok(cleaned.includes("| Elena Bruness | Saw Hayes leave at 21:02 | Matches lobby keycard 21:03 |"));
  assert.ok(cleaned.includes("| Marcus Hayes | Says he left at 20:45 | 17-minute gap from keycard |"));
  assert.ok(!cleaned.includes("query_timeline"));
  assert.ok(!cleaned.includes("check_internal_validations"));
});

test("mergeContinuation deduplicates overlapping phrases and repeated table headers", () => {
  const part1 =
    "| Person | Time |\n|--------|------|\n| Elena Bruness | 21:02 |";
  const part2 =
    "| Person | Time |\n|--------|------|\n| Marcus Hayes | 20:45 |\n\nWorth verifying lobby footage.";
  const merged = mergeContinuation(part1, part2);

  assert.equal(merged.match(/\| Person \| Time \|/g)?.length, 1);
  assert.ok(merged.includes("| Elena Bruness | 21:02 |"));
  assert.ok(merged.includes("| Marcus Hayes | 20:45 |"));
  assert.ok(merged.includes("Worth verifying lobby footage."));

  const overlapA = "The keycard swipe at 21:03 puts Marcus Hayes in the lobby ";
  const overlapB = "in the lobby 18 minutes after he claims to have left.";
  const mergedOverlap = mergeContinuation(overlapA, overlapB);
  assert.equal(
    mergedOverlap,
    "The keycard swipe at 21:03 puts Marcus Hayes in the lobby 18 minutes after he claims to have left."
  );
});

test("get_full_case_records exposes verbatim notes, unreviewed detections, and open questions", () => {
  const snap = buildHarborSnapshot();
  snap.detections = [
    {
      ref: "det.D1",
      photo_ref: "photo.P001",
      label: "Broken wine glass",
      confidence: 0.72,
      disposition: "unreviewed",
      evidence_ref: null,
    },
  ];
  snap.open_questions = [
    {
      question_id: "Q1",
      question: "Was corridor CCTV backed up for 20:40-21:10?",
      resolved: false,
    },
  ];

  const full = executeAgentTool(snap, "get_full_case_records", { section: "all" });
  const data = full.data as {
    field_notes: Array<{ full_text: string }>;
    unreviewed_photo_detections: Array<{ label: string }>;
    open_questions: Array<{ question: string }>;
  };
  assert.ok(data.field_notes[0].full_text.includes("Elena Bruness stated"));
  assert.equal(data.unreviewed_photo_detections[0]?.label, "Broken wine glass");
  assert.ok(data.open_questions[0]?.question.includes("corridor CCTV"));
});

test("runInvestigativeAgentTurn automatically continues when Groq stops with finish_reason='length'", async () => {
  const prevKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-groq-key-unit";
  try {
    const snap = buildHarborSnapshot();
    let callCount = 0;
    const mockFetch = (async () => {
      callCount += 1;
      const body =
        callCount === 1
          ? {
              model: "mock-llama",
              choices: [
                {
                  finish_reason: "length",
                  message: {
                    role: "assistant",
                    content:
                      "Comparing the two timelines (note.N001):\n\n| Person | Stated Departure |\n|--------|------------------|\n| Elena Bruness | Around 21:02 (context.CTX002) |",
                  },
                },
              ],
            }
          : {
              model: "mock-llama",
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content:
                      "| Marcus Hayes | 20:45 (context.CTX003) |\n\nThat puts a 17-minute gap against the 21:03 lobby keycard.",
                  },
                },
              ],
            };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const res = await runInvestigativeAgentTurn({
      snapshot: snap,
      history: [],
      userMessage: "Compare their departure times in a table.",
      useLlm: true,
      fetchImpl: mockFetch,
    });

    assert.equal(callCount, 2);
    assert.equal(res.used_fallback, false);
    assert.ok(res.reply.includes("| Elena Bruness | Around 21:02 (context.CTX002) |"));
    assert.ok(res.reply.includes("| Marcus Hayes | 20:45 (context.CTX003) |"));
    assert.ok(res.reply.includes("17-minute gap"));
  } finally {
    if (prevKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevKey;
  }
});

test("buildAgentCaseBrief includes full verbatim notes up to budget and floor plan coordinates", () => {
  const snap = buildHarborSnapshot();
  const longText = `${snap.notes[0].content}\n${"Additional corridor observation details documented by scene photographer. ".repeat(15)}`;
  snap.notes[0].content = longText;

  const brief = buildAgentCaseBrief(snap);
  assert.ok(brief.includes("FIELD NOTES (complete verbatim text):"));
  assert.ok(brief.includes("Additional corridor observation details"));
  assert.ok(brief.includes("KEY FACTS & WITNESS ACCOUNTS:"));
  assert.ok(brief.includes("(0.42, 0.31) relative"));
});

test("predetermined assistant prompt questions produce thorough grounded answers even on deterministic fallback", async () => {
  const snap = buildHarborSnapshot();

  const q1 = await runInvestigativeAgentTurn({
    snapshot: snap,
    history: [],
    userMessage: "What do you think happened here, and where do the records still leave room for doubt?",
    useLlm: false,
  });
  assert.ok(q1.reply.includes("Direct observations & physical scene"));
  assert.ok(q1.reply.includes("Where the record leaves room for doubt"));
  assert.ok(q1.reply.includes("Serology confirmation"));
  assert.ok(!q1.reply.includes("Let me know which thread"));

  const q4 = await runInvestigativeAgentTurn({
    snapshot: snap,
    history: [],
    userMessage: "How do the physical evidence and floor plan positions line up with the witness accounts?",
    useLlm: false,
  });
  assert.equal(q4.tool_traces[0]?.tool, "query_spatial_evidence");
  assert.ok(q4.reply.includes("Folding Knife"));
  assert.ok(q4.reply.includes("0.42, 0.31"));
  assert.ok(q4.reply.includes("Elena Bruness"));

  const q3 = await runInvestigativeAgentTurn({
    snapshot: snap,
    history: [],
    userMessage: "Where should we investigate further? Is there anything we might have overlooked?",
    useLlm: false,
  });
  assert.ok(q3.reply.includes("timeline holds 3 event(s)"));
  assert.ok(q3.reply.includes("Serology confirmation"));
  assert.ok(q3.reply.includes("Areas worth checking next"));
});

