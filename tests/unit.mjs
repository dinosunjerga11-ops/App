// Unit tests for the pure layout logic — no PDF, no browser.
import assert from "node:assert/strict";
import { toLines } from "../src/textlayer.js";
import { segment } from "../src/xycut.js";
import { detectTable, tableToMarkdown } from "../src/tables.js";
import {
  bodyTextSize, headingScale, findRunningText, isFolio, blockToNodes,
} from "../src/structure.js";
import { createFontAudit, classifyPage } from "../src/fonts.js";

const run = (text, x, baseline, { size = 10, font = "F1" } = {}) => ({
  text, x0: x, x1: x + text.length * size * 0.5, baseline,
  top: baseline - size * 0.8, bottom: baseline + size * 0.25, size, font, dir: "ltr",
});

export const cases = {
  "joins kerned runs without inventing spaces"() {
    const [line] = toLines([run("Mark", 100, 100), run("down", 120, 100)]);
    assert.equal(line.text, "Markdown");
  },

  "inserts a space across a word gap"() {
    const [line] = toLines([run("Hello", 100, 100), run("world", 128, 100)]);
    assert.equal(line.text, "Hello world");
  },

  "splits wide gaps into separate segments"() {
    const [line] = toLines([run("Model", 60, 100), run("Accuracy", 240, 100)]);
    assert.equal(line.segments.length, 2);
  },

  "reads right-to-left lines in logical order"() {
    // Visually: [ثالث][ثاني][أول] laid out left→right on the page.
    const lines = toLines([
      run("ثالث", 100, 100), run("ثاني", 140, 100), run("أول", 180, 100),
    ]);
    assert.equal(lines[0].rtl, true);
    assert.equal(lines[0].text, "أول ثاني ثالث");
  },

  "reads columns top-to-bottom, left-to-right"() {
    const lines = [];
    for (let i = 1; i <= 6; i++) {
      lines.push(...toLines([run(`LEFT${i}`, 60, 100 + i * 15)]));
      lines.push(...toLines([run(`RIGHT${i}`, 340, 100 + i * 15)]));
    }
    const blocks = segment(lines, { width: 612, height: 792 });
    const order = blocks.flatMap((b) => b.lines.map((l) => l.text)).join(" ");
    assert.match(order, /LEFT1.*LEFT6.*RIGHT1.*RIGHT6/s);
  },

  "separates columns that share a baseline"() {
    // Two columns typeset on the same baselines: reading the merged line would
    // interleave them, so the cut has to happen on segments.
    const lines = [];
    for (let i = 1; i <= 8; i++) {
      lines.push(...toLines([
        run(`left column prose line ${i} runs on`, 60, 100 + i * 14),
        run(`right column prose line ${i} runs on`, 330, 100 + i * 14),
      ]));
    }
    const blocks = segment(lines, { width: 612, height: 792 });
    const order = blocks.flatMap((b) => b.lines.map((l) => l.text)).join(" | ");
    assert.match(order, /left column prose line 8.*right column prose line 1/s);
  },

  "keeps a banner heading out of the first column"() {
    const lines = toLines([run("Asymmetric Columns", 60, 60, { size: 18 })]);
    for (let i = 1; i <= 8; i++) {
      lines.push(...toLines([
        run(`left column prose line ${i} runs on`, 60, 120 + i * 14),
        run(`right column prose line ${i} runs on`, 330, 120 + i * 14),
      ]));
    }
    const blocks = segment(lines, { width: 612, height: 792 });
    assert.equal(blocks[0].lines.length, 1);
    assert.equal(blocks[0].lines[0].text, "Asymmetric Columns");
  },

  "does not promote long body lines to headings"() {
    const lines = [
      toLines([run("Results", 60, 60, { size: 18 })])[0],
      ...[0, 1, 2].map((i) => toLines([
        run("a wrapped body line that is far too long to be a heading", 60, 100 + i * 14),
      ])[0]),
    ];
    const bodySize = bodyTextSize(lines);
    const ctx = { bodySize, scale: headingScale(lines, bodySize), fontNames: new Map() };
    const block = { lines, x0: 60, x1: 400, top: 50, bottom: 150 };
    const nodes = blockToNodes(block, ctx);
    assert.equal(nodes.filter((n) => n.type === "heading").length, 1);
    assert.equal(nodes.filter((n) => n.type === "paragraph").length, 1);
  },

  "reconstructs an aligned table"() {
    const lines = [];
    const rows = [
      ["Model", "Dataset", "Accuracy"],
      ["Baseline", "CIFAR-10", "72.1%"],
      ["Ours", "CIFAR-10", "81.4%"],
    ];
    rows.forEach((cells, r) => {
      lines.push(...toLines(cells.map((c, i) => run(c, 60 + i * 160, 100 + r * 18))));
    });
    const block = {
      lines, x0: 60, x1: 460,
      top: lines[0].top, bottom: lines[lines.length - 1].bottom,
    };
    const table = detectTable(block, { rulesH: [], rulesV: [] }, { bodySize: 10 });
    assert.ok(table, "expected a table");
    assert.equal(table.columns, 3);
    const md = tableToMarkdown(table);
    assert.match(md, /\| Baseline \| CIFAR-10 \| 72\.1% \|/);
  },

  "does not mistake a paragraph for a table"() {
    const lines = [0, 1, 2].map((i) =>
      toLines([run("a plain wrapped sentence of prose", 60, 100 + i * 14)])[0]);
    const block = { lines, x0: 60, x1: 400, top: 90, bottom: 140 };
    assert.equal(detectTable(block, null, { bodySize: 10 }), null);
  },

  "derives body size from character mass, not line count"() {
    const lines = [
      toLines([run("T", 60, 40, { size: 24 })])[0],
      ...[0, 1, 2].map((i) =>
        toLines([run("a much longer body text line here", 60, 80 + i * 14, { size: 11 })])[0]),
    ];
    assert.equal(bodyTextSize(lines), 11);
    assert.equal(headingScale(lines, 11).get(24), 1);
  },

  "fingerprints running headers across pages"() {
    const pages = [1, 2, 3, 4].map((n) => ({
      height: 792,
      lines: [
        toLines([run("Confidential Draft", 60, 30)])[0],
        toLines([run(`Page ${n}`, 300, 760)])[0],
        toLines([run(`unique body text ${n}`, 60, 400)])[0],
      ],
    }));
    const running = findRunningText(pages);
    assert.ok(running.has("confidential draft"));
    assert.ok(running.has("page #"));
    assert.ok(!running.has("unique body text #"));
    assert.ok(isFolio("Page 12"));
  },

  "flags fonts whose text layer is garbled"() {
    const audit = createFontAudit();
    audit.observe("good", "The quick brown fox jumps over the lazy dog repeatedly.");
    audit.observe("bad", " ");
    const report = audit.report();
    assert.equal(report.get("good").broken, false);
    assert.equal(report.get("bad").broken, true);

    const lines = [
      { runs: [{ font: "bad", text: "x".repeat(80) }] },
      { runs: [{ font: "good", text: "y".repeat(10) }] },
    ];
    assert.equal(classifyPage(lines, report).mode, "image");
  },
};

export async function runUnit() {
  let failed = 0;
  for (const [name, fn] of Object.entries(cases)) {
    try {
      await fn();
      console.log(`  ok   ${name}`);
    } catch (err) {
      failed++;
      console.log(`  FAIL ${name}\n       ${err.message}`);
    }
  }
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runUnit().then((f) => process.exit(f ? 1 : 0));
}
