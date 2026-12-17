import test from "node:test";
import assert from "node:assert/strict";
import { parseMarkdownBlocks } from "./markdownParser.ts";

test("parseMarkdownBlocks parses complete Markdown tables including long dash dividers", () => {
  const md = [
    "Here is how the two statements compare:",
    "",
    "| Witness | Stated Time | Key Detail | Corroboration |",
    "| :--- | :---: | --- | ---: |",
    "| Elena Bruness | ~21:02 | Saw Marcus leave Room 4B | Lobby keycard at 21:03 |",
    "| Marcus Hayes | 20:45 | Claimed he left early | Conflicts with keycard log |",
    "",
    "The 17-minute discrepancy warrants follow-up.",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].type, "paragraph");
  assert.equal(blocks[1].type, "table");
  if (blocks[1].type === "table") {
    assert.deepEqual(blocks[1].headers, ["Witness", "Stated Time", "Key Detail", "Corroboration"]);
    assert.deepEqual(blocks[1].alignments, ["left", "center", "left", "right"]);
    assert.equal(blocks[1].rows.length, 2);
    assert.equal(blocks[1].rows[0][0], "Elena Bruness");
    assert.equal(blocks[1].rows[1][1], "20:45");
  }
  assert.equal(blocks[2].type, "paragraph");
  assert.ok(blocks[2].type === "paragraph" && blocks[2].text.includes("17-minute discrepancy"));
});

test("parseMarkdownBlocks parses ordered lists, nested bullets, blockquotes, and headings", () => {
  const md = [
    "### Key Leads",
    "1. Check lobby CCTV around 21:03.",
    "  - Pull camera 2 hallway angle",
    "  - Confirm keycard badge number",
    "2. Re-interview Elena Bruness.",
    "",
    "> Focus on whether the door was locked from outside.",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks[0].type, "heading");
  assert.equal(blocks[1].type, "list");
  if (blocks[1].type === "list") {
    assert.equal(blocks[1].ordered, true);
    assert.equal(blocks[1].items.length, 2);
    assert.deepEqual(blocks[1].items[0].children, [
      "Pull camera 2 hallway angle",
      "Confirm keycard badge number",
    ]);
  }
  assert.equal(blocks[2].type, "blockquote");
});
