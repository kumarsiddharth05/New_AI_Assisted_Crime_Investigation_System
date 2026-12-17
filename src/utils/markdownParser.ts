export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: Array<{ text: string; children?: string[] }> }
  | { type: "table"; headers: string[]; alignments: Array<"left" | "center" | "right">; rows: string[][] }
  | { type: "blockquote"; lines: string[] }
  | { type: "code"; language: string; code: string }
  | { type: "hr" };

function isTableDividerRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !trimmed.includes("|")) return false;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
  return cells.length >= 2 && cells.every((c) => /^:?-{1,}:?$/.test(c));
}

function parseTableAlignments(line: string): Array<"left" | "center" | "right"> {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => {
      const s = c.trim();
      if (s.startsWith(":") && s.endsWith(":")) return "center";
      if (s.endsWith(":")) return "right";
      return "left";
    });
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isListLine(line: string): boolean {
  return /^\s*(?:[-*•]|\d+[.)])\s+/.test(line);
}

function isOrderedLine(line: string): boolean {
  return /^\s*\d+[.)]\s+/.test(line);
}

function isHrLine(line: string): boolean {
  return /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line);
}

function isHeadingLine(line: string): boolean {
  return /^\s*#{1,4}\s+/.test(line);
}

function isBlockquoteLine(line: string): boolean {
  return /^\s*>\s?/.test(line);
}

function isCodeFenceLine(line: string): boolean {
  return /^\s*```/.test(line);
}

/**
 * Parses Markdown prose (including headings, lists with nested bullets,
 * GFM tables with separators, blockquotes, fenced code blocks, and hrs)
 * into clean structural blocks. Safe on incomplete streaming prefixes.
 */
export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const normalized = raw.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (isCodeFenceLine(line)) {
      const language = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !isCodeFenceLine(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && isCodeFenceLine(lines[i])) {
        i++;
      }
      blocks.push({ type: "code", language, code: codeLines.join("\n") });
      continue;
    }

    // Heading
    if (isHeadingLine(line)) {
      const match = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (match) {
        const level = Math.min(4, Math.max(1, match[1].length)) as 1 | 2 | 3 | 4;
        blocks.push({ type: "heading", level, text: match[2].trim() });
        i++;
        continue;
      }
    }

    // Markdown table (header row with | followed by divider row |---|)
    if (trimmed.includes("|") && i + 1 < lines.length && isTableDividerRow(lines[i + 1])) {
      const headers = parseTableRow(line);
      const alignments = parseTableAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i];
        const rowTrimmed = rowLine.trim();
        if (!rowTrimmed || !rowTrimmed.includes("|") || isHeadingLine(rowLine) || isHrLine(rowLine)) {
          break;
        }
        const cells = parseTableRow(rowLine);
        while (cells.length < headers.length) cells.push("");
        rows.push(cells.slice(0, headers.length));
        i++;
      }
      blocks.push({ type: "table", headers, alignments, rows });
      continue;
    }

    // Horizontal rule
    if (isHrLine(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Blockquote
    if (isBlockquoteLine(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && isBlockquoteLine(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", lines: quoteLines });
      continue;
    }

    // Ordered or unordered list (supports nested sub-bullets indented by >= 2 spaces)
    if (isListLine(line)) {
      const ordered = isOrderedLine(line);
      const baseIndent = (line.match(/^(\s*)/)?.[1] ?? "").length;
      const items: Array<{ text: string; children?: string[] }> = [];

      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (!curTrim) {
          // Stop list on blank line unless next line continues the same list type at base indent
          if (i + 1 < lines.length && isListLine(lines[i + 1])) {
            const nextOrdered = isOrderedLine(lines[i + 1]);
            const nextIndent = (lines[i + 1].match(/^(\s*)/)?.[1] ?? "").length;
            if (nextOrdered === ordered && nextIndent <= baseIndent + 1) {
              i++;
              continue;
            }
          }
          break;
        }

        if (isListLine(cur)) {
          const indent = (cur.match(/^(\s*)/)?.[1] ?? "").length;
          const curOrdered = isOrderedLine(cur);
          const cleaned = cur.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim();
          if (indent >= baseIndent + 2 && items.length > 0) {
            const last = items[items.length - 1];
            last.children = last.children ?? [];
            last.children.push(cleaned);
          } else if (curOrdered === ordered || indent <= baseIndent + 1) {
            if (curOrdered !== ordered && indent <= baseIndent + 1) {
              break;
            }
            items.push({ text: cleaned });
          } else {
            items.push({ text: cleaned });
          }
          i++;
          continue;
        }

        // Wrapped continuation line of previous list item
        if (/^\s{2,}\S/.test(cur) && items.length > 0 && !isHeadingLine(cur) && !isCodeFenceLine(cur)) {
          items[items.length - 1].text += ` ${curTrim}`;
          i++;
          continue;
        }

        break;
      }

      if (items.length > 0) {
        blocks.push({ type: "list", ordered, items });
        continue;
      }
    }

    // Paragraph: collect contiguous prose lines until blank line or block boundary
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (!curTrim) break;
      if (paraLines.length > 0) {
        if (
          isHeadingLine(cur) ||
          isListLine(cur) ||
          isHrLine(cur) ||
          isBlockquoteLine(cur) ||
          isCodeFenceLine(cur) ||
          (curTrim.includes("|") && i + 1 < lines.length && isTableDividerRow(lines[i + 1]))
        ) {
          break;
        }
      }
      paraLines.push(curTrim);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "paragraph", text: paraLines.join(" ") });
    }
  }

  return blocks;
}
