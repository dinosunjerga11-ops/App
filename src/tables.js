// Table reconstruction from geometry.
//
// The columns of a table are the vertical channels of whitespace that are clear
// on *every* row. Finding them that way handles left-, right- and centre-
// aligned columns alike, and works on unruled tables that a line-detection
// approach would miss entirely. Drawn rules, when present, are used only to
// confirm the shape and to identify a header row.

const MAX_COLUMNS = 12;

/**
 * @returns {{rows: string[][], header: string[]|null, columns: number}|null}
 */
export function detectTable(block, rules, { bodySize = 10 } = {}) {
  const lines = block.lines.filter((l) => l.text.length > 0);
  if (lines.length < 2) return null;

  const boundaries = columnChannels(lines, block, bodySize);
  if (boundaries.length < 1 || boundaries.length + 1 > MAX_COLUMNS) return null;

  const columns = boundaries.length + 1;
  const rows = [];
  for (const line of lines) {
    const cells = new Array(columns).fill("");
    for (const seg of line.segments) {
      const mid = (seg.x0 + seg.x1) / 2;
      let index = 0;
      while (index < boundaries.length && mid > boundaries[index]) index++;
      cells[index] = cells[index] ? `${cells[index]} ${seg.text}` : seg.text;
    }
    rows.push({ cells, line, filled: cells.filter(Boolean).length });
  }

  // Two wide columns of prose are a page layout, not a table.
  if (columns === 2 && meanCellLength(rows) > 40) return null;

  const merged = mergeContinuations(rows);
  const substantial = merged.filter((r) => r.filled >= 2);
  if (substantial.length < 2 || substantial.length / merged.length < 0.6) return null;

  const header = headerRow(merged, rules, bodySize);
  const body = header ? merged.slice(1) : merged;
  if (body.length === 0) return null;

  return {
    columns,
    header: header ? header.cells.map(clean) : null,
    rows: body.map((r) => r.cells.map(clean)),
  };
}

/**
 * x positions where no row has any text — the gaps between columns. Returns the
 * midpoint of each qualifying gap.
 */
function columnChannels(lines, block, bodySize) {
  const spans = [];
  for (const line of lines) {
    for (const seg of line.segments) spans.push([seg.x0, seg.x1]);
  }
  if (spans.length < 4) return [];
  spans.sort((a, b) => a[0] - b[0]);

  const minGap = Math.max(4, bodySize * 0.7);
  const boundaries = [];
  let reach = spans[0][1];
  for (let i = 1; i < spans.length; i++) {
    const [start, end] = spans[i];
    if (start - reach > minGap) boundaries.push((reach + start) / 2);
    reach = Math.max(reach, end);
  }
  return boundaries.filter((x) => x > block.x0 && x < block.x1);
}

// A wrapped cell shows up as a row with a single occupant sitting tight under
// the row above; fold it back into that row rather than emitting a ragged one.
function mergeContinuations(rows) {
  const out = [];
  for (const row of rows) {
    const prev = out[out.length - 1];
    const tight = prev && row.line.top - prev.line.bottom < row.line.size * 0.5;
    if (prev && tight && row.filled < 2 && prev.filled >= 2) {
      row.cells.forEach((text, i) => {
        if (!text) return;
        prev.cells[i] = prev.cells[i] ? `${prev.cells[i]} ${text}` : text;
      });
      prev.filled = prev.cells.filter(Boolean).length;
      prev.line = { ...prev.line, bottom: row.line.bottom };
      continue;
    }
    out.push(row);
  }
  return out;
}

// Only promote row 0 to a header when the document says so — a rule underneath
// it, or bold type. Guessing wrong silently deletes a row of data.
function headerRow(rows, rules, bodySize) {
  const first = rows[0];
  if (!first || first.filled < 2 || rows.length < 2) return null;

  const boldish = first.line.runs.every((r) => /bold|black|heavy|semib/i.test(r.font));
  const ruled = (rules?.rulesH || []).some(
    (r) => r.top > first.line.bottom - bodySize * 0.3 && r.bottom < rows[1].line.top + bodySize * 0.3,
  );
  return boldish || ruled ? first : null;
}

function meanCellLength(rows) {
  const lengths = rows.flatMap((r) => r.cells.filter(Boolean).map((c) => c.length));
  return lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0;
}

function clean(text) {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

export function tableToMarkdown(table) {
  const width = table.columns;
  const pad = (cells) => {
    const row = [...cells];
    while (row.length < width) row.push("");
    return row.slice(0, width);
  };
  const line = (cells) => `| ${pad(cells).join(" | ")} |`;
  const head = table.header ? line(table.header) : line(new Array(width).fill(""));
  const sep = `| ${new Array(width).fill("---").join(" | ")} |`;
  return [head, sep, ...table.rows.map(line)].join("\n");
}
