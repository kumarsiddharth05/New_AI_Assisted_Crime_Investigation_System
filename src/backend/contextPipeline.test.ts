import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeNoteDocument,
  buildUnifiedTimeline,
  isPureMarkdownHeading,
  parseRichTimeExpression,
  refineExtractedDocument,
  runCoordinatedNoteExtraction,
  splitSentencesSafe,
  verifyExtractionCoverage,
} from "./contextPipeline.ts";

const HARBOR_ROOM_FIELD_NOTE = `# Harbor Room Investigation — Field Note

## Initial Dispatch and Arrival
At 21:04, Harbor Security logged an emergency call from Room 4B regarding a loud disturbance.
Uniformed officers arrived at the Harbor Room corridor at 21:11 and found the hallway door slightly ajar.
Lead investigator Det. Mara Lin entered Room 4B at 21:18 and secured the scene perimeter.

## Victim & Physical Scene Observations
Mr. Thomas Reed was found seated near the west wall with a 4 cm laceration above his left eyebrow and bruising along his right forearm.
Paramedics evaluated Mr. Thomas Reed at 21:24 and transported him to Harbor General Hospital at 21:38.
A folding pocket knife was observed on the oak floor roughly 1.2 meters from the doorway threshold.
A dark leather wallet rested beside the overturned wooden chair near the study desk.
Dr. S. Patel from the forensic unit photographed the blood droplets near the sill at 21:52.

## Witness Accounts
### Elena Bruness (Adjacent Guest, Room 4A)
Elena Bruness was interviewed by Det. Mara Lin at 22:05 in the hotel lobby.
Ms. Bruness stated that she heard raised voices inside Room 4B around 20:50 and a heavy thud at approximately 20:58.
She reported seeing Marcus Hayes leave Room 4B hurriedly around 21:02 carrying a dark canvas bag.

### Marcus Hayes (Business Associate)
Marcus Hayes was interviewed at 22:30 at the Harbor Precinct.
Mr. Hayes claimed that he left Room 4B at 20:45 while Mr. Thomas Reed was uninjured and calm.
He insisted that he never returned to the fourth floor between 20:45 and 21:15.
Security keycard logs show Marcus Hayes's card swiping the fourth-floor stairwell at 20:32 and the lobby exit at 21:03.

## Procedural Actions & Later Documentation
Scene perimeter tape was logged at 21:20 and swab collection completed at 22:15.
CCTV footage from the east elevator was archived at 22:45; the west stairwell camera was offline between 20:40 and 21:10.

## Uncertainties and Pending Verification
It remains unclear whether the folding knife belongs to Mr. Thomas Reed or Marcus Hayes.
Serology testing on the reddish stain near the doorway threshold is pending lab confirmation and cannot be confirmed as human blood at this stage.
Whether Elena Bruness had an unobstructed view of the hallway from Room 4A remains unverified.`;

test("splitSentencesSafe preserves abbreviations (Mr., Dr., Det., Approx., a.m./p.m.) and strips markdown headings", () => {
  const sentences = splitSentencesSafe(
    "Mr. Thomas Reed spoke with Dr. S. Patel around approx. 9:15 p.m. Det. Mara Lin arrived at 21:18."
  );
  assert.equal(sentences.length, 2);
  assert.ok(sentences[0].includes("Mr. Thomas Reed"));
  assert.ok(sentences[0].includes("Dr. S. Patel"));
  assert.ok(sentences[0].includes("approx. 9:15 p.m."));
  assert.ok(sentences[1].startsWith("Det. Mara Lin"));

  assert.equal(isPureMarkdownHeading("## Witness Accounts"), true);
  assert.equal(isPureMarkdownHeading("### Elena Bruness (Adjacent Guest)"), true);
  assert.equal(isPureMarkdownHeading("At 21:04, Harbor Security logged an emergency call."), false);
});

test("parseRichTimeExpression preserves approximate qualifiers and distinguishes exact vs interval", () => {
  const approx = parseRichTimeExpression("around 20:50", "Ms. Bruness heard voices around 20:50.");
  assert.equal(approx.precision, "approximate");
  assert.equal(approx.start_minutes, 20 * 60 + 50);
  assert.ok(approx.time_label.includes("Approx."));

  const exact = parseRichTimeExpression("21:04", "At 21:04, Harbor Security logged a call.");
  assert.equal(exact.precision, "exact");
  assert.equal(exact.start_minutes, 21 * 60 + 4);

  const interval = parseRichTimeExpression("20:45 to 21:15", "between 20:45 and 21:15");
  assert.equal(interval.precision, "interval");
  assert.equal(interval.start_minutes, 20 * 60 + 45);
  assert.equal(interval.end_minutes, 21 * 60 + 15);
  assert.equal(interval.is_unresolved_window, false);

  const uncertainInterval = parseRichTimeExpression("20:45 to 21:15", "uncertain window between 20:45 and 21:15");
  assert.equal(uncertainInterval.is_unresolved_window, true);
});

test("analyzeNoteDocument inventories Harbor Room sections, people, and all 15+ explicit temporal mentions without markdown pollution", () => {
  const inv = analyzeNoteDocument(HARBOR_ROOM_FIELD_NOTE);
  assert.ok(inv.sections.length >= 5, `expected >=5 sections, got ${inv.sections.length}`);
  assert.ok(
    inv.temporal_mentions.length >= 15,
    `expected >=15 temporal mentions, got ${inv.temporal_mentions.length}`
  );
  for (const s of inv.sentences) {
    assert.equal(isPureMarkdownHeading(s.text), false, `heading leaked into sentences: ${s.text}`);
  }
  const canonicalNames = inv.people_mentions.map((p) => p.canonical_name);
  assert.ok(canonicalNames.some((n) => n.includes("Thomas Reed")), `missing Thomas Reed in ${canonicalNames}`);
  assert.ok(canonicalNames.some((n) => n.includes("Elena Bruness")), `missing Elena Bruness in ${canonicalNames}`);
  assert.ok(canonicalNames.some((n) => n.includes("Marcus Hayes")), `missing Marcus Hayes in ${canonicalNames}`);
});

test("refineExtractedDocument protects witness attribution, uncertainty classification, approximate precision, and contradiction-safe deduplication", () => {
  const inv = analyzeNoteDocument(HARBOR_ROOM_FIELD_NOTE);
  const refined = refineExtractedDocument({
    rawEntities: [
      { canonical_name: "Thomas Reed", aliases: ["Mr. Reed", "Mr. Thomas Reed"], role: "victim", attributes: ["4 cm eyebrow laceration"] },
      { canonical_name: "Elena Bruness", aliases: ["Ms. Bruness"], role: "witness", attributes: ["Room 4A"] },
      { canonical_name: "Marcus Hayes", aliases: ["Mr. Hayes"], role: "associate", attributes: [] },
    ],
    rawRecords: [
      // Markdown heading accidentally returned by model -> must be rejected
      {
        category: "case_note",
        content: "## Witness Accounts",
        source_excerpt: "## Witness Accounts",
        attribution: "Det. Mara Lin",
      },
      // Witness statement misclassified as investigator observation -> must be corrected to witness_statement
      {
        category: "investigator_observation",
        content: "Ms. Bruness stated that she heard raised voices inside Room 4B around 20:50.",
        source_excerpt: "Ms. Bruness stated that she heard raised voices inside Room 4B around 20:50 and a heavy thud at approximately 20:58.",
        attribution: "Det. Mara Lin",
        is_timeline_event: true,
        temporal_expression: "20:50",
        temporal_precision: "exact", // Wrongly downgraded from approximate -> must be restored to approximate!
      },
      // Exact duplicate from same source -> must be deduplicated
      {
        category: "witness_statement",
        content: "Ms. Bruness stated that she heard raised voices inside Room 4B around 20:50.",
        source_excerpt: "Ms. Bruness stated that she heard raised voices inside Room 4B around 20:50 and a heavy thud at approximately 20:58.",
        attribution: "Elena Bruness",
        is_timeline_event: true,
        temporal_expression: "around 20:50",
        temporal_precision: "approximate",
      },
      // Competing witness statement from Marcus Hayes -> must NEVER be deduplicated against Bruness!
      {
        category: "witness_statement",
        content: "Mr. Hayes claimed that he left Room 4B at 20:45 while Mr. Thomas Reed was uninjured and calm.",
        source_excerpt: "Mr. Hayes claimed that he left Room 4B at 20:45 while Mr. Thomas Reed was uninjured and calm.",
        attribution: "Marcus Hayes",
        is_timeline_event: true,
        temporal_expression: "20:45",
        temporal_precision: "exact",
      },
      // Uncertainty misclassified as investigator_observation -> must become uncertainty!
      {
        category: "investigator_observation",
        content: "Serology testing on the reddish stain near the doorway threshold is pending lab confirmation and cannot be confirmed as human blood at this stage.",
        source_excerpt: "Serology testing on the reddish stain near the doorway threshold is pending lab confirmation and cannot be confirmed as human blood at this stage.",
        attribution: "Det. Mara Lin",
      },
    ],
    noteText: HARBOR_ROOM_FIELD_NOTE,
    noteType: "field_note",
    author: "Det. Mara Lin",
    inventory: inv,
  });

  // Markdown heading removed
  assert.equal(
    refined.records.some((r) => r.content.includes("## Witness Accounts")),
    false
  );
  // Duplicate removed
  assert.ok(refined.duplicates_removed >= 1);
  // Bruness statement corrected to witness_statement AND approximate precision preserved
  const bruness = refined.records.find((r) => r.content.includes("raised voices"));
  assert.ok(bruness);
  assert.equal(bruness.category, "witness_statement");
  assert.equal(bruness.temporal_precision, "approximate");
  assert.ok(bruness.attribution.includes("Elena Bruness") || bruness.attribution.includes("Bruness"));
  // Competing Hayes claim preserved
  const hayes = refined.records.find((r) => r.content.includes("20:45"));
  assert.ok(hayes);
  assert.equal(hayes.category, "witness_statement");
  // Uncertainty reclassified
  const unc = refined.records.find((r) => r.content.includes("Serology testing"));
  assert.ok(unc);
  assert.equal(unc.category, "uncertainty");
});

test("runCoordinatedNoteExtraction offline/deterministic mode captures all 15+ Harbor Room timed events and builds true chronological timeline", async () => {
  const result = await runCoordinatedNoteExtraction({
    noteText: HARBOR_ROOM_FIELD_NOTE,
    noteType: "field_note",
    author: "Det. Mara Lin",
    useGroq: false,
  });

  assert.equal(result.coverage.missing_temporal_mentions.length, 0, `missed times: ${result.coverage.missing_temporal_mentions.join(", ")}`);
  assert.ok(result.entities.length >= 3);
  assert.ok(result.records.length >= 15 && result.records.length <= 45, `reasonable record count expected, got ${result.records.length}`);

  // No markdown headings in extracted records
  for (const r of result.records) {
    assert.equal(isPureMarkdownHeading(r.content), false);
    assert.ok(!r.content.startsWith("#"), `markdown prefix in content: ${r.content}`);
    assert.equal(r.verification_status, "auto_extracted");
  }

  // Build unified timeline and verify strict chronological ordering (exact & approximate interleaved!)
  const { events } = buildUnifiedTimeline(
    result.records.map((r, i) => ({
      context_id: `CTX${String(i + 1).padStart(3, "0")}`,
      category: r.category,
      content: r.content,
      source_ref: "note.N001",
      source_excerpt: r.source_excerpt,
      attribution: r.attribution,
      status: "active",
      temporal_expression: r.temporal_expression,
      temporal_precision: r.temporal_precision,
      is_timeline_event: r.is_timeline_event,
      event_time_role: r.event_time_role,
      verification_status: r.verification_status,
    }))
  );

  assert.ok(events.length >= 14, `expected >=14 timed events on timeline, got ${events.length}`);

  // Verify monotonically non-decreasing start_minutes across ALL timed events (both exact AND approximate!)
  const timed = events.filter((e) => e.start_minutes !== null);
  for (let i = 1; i < timed.length; i++) {
    assert.ok(
      timed[i].start_minutes! >= timed[i - 1].start_minutes!,
      `Chronological order violated: ${timed[i - 1].time_label} (${timed[i - 1].start_minutes}) came before ${timed[i].time_label} (${timed[i].start_minutes})`
    );
  }

  // Specifically confirm Approx. 20:50 appears AFTER 20:45 and BEFORE 21:04 (interleaved!)
  const idx2045 = timed.findIndex((e) => e.start_minutes === 20 * 60 + 45);
  const idx2050 = timed.findIndex((e) => e.start_minutes === 20 * 60 + 50);
  const idx2104 = timed.findIndex((e) => e.start_minutes === 21 * 60 + 4);
  assert.ok(idx2045 >= 0 && idx2050 >= 0 && idx2104 >= 0, `expected 20:45, 20:50, 21:04 on timeline`);
  assert.ok(idx2045 < idx2050 && idx2050 < idx2104, `approximate 20:50 must interleave between 20:45 and 21:04`);
  assert.equal(timed[idx2050].precision, "approximate");
});

test("verifyExtractionCoverage detects omitted timestamps so targeted recovery triggers", () => {
  const inv = analyzeNoteDocument(HARBOR_ROOM_FIELD_NOTE);
  const partialCov = verifyExtractionCoverage(inv, []);
  assert.equal(partialCov.is_complete, false);
  assert.ok(partialCov.missing_temporal_mentions.length >= 15);
});

test("case investigator and note author are excluded from People Involved entities", async () => {
  const result = await runCoordinatedNoteExtraction({
    noteText: HARBOR_ROOM_FIELD_NOTE,
    noteType: "observation",
    author: "Det. Mara Lin",
    investigator: "Det. Mara Lin",
    useGroq: false,
  });
  const names = result.entities.map((e) => e.canonical_name.toLowerCase());
  assert.equal(names.some((n) => n.includes("mara lin")), false, `investigator leaked into entities: ${names.join(", ")}`);
  assert.ok(names.some((n) => n.includes("thomas reed")));
  assert.ok(names.some((n) => n.includes("elena bruness")));
});

