// Builds the PDFs the end-to-end test converts. Every layout feature the
// pipeline claims to handle gets a page here.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { makePng } from "./png.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, "fixtures");

const W = 612;
const H = 792;
const HEADER = "Deep Structural Neural Mapping — Confidential Draft";
export const HOSTILE = '<img src=x onerror=alert(1)><script>alert(2)</script>';

export async function build() {
  const pdf = await PDFDocument.create();
  const body = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const furniture = (page, n) => {
    page.drawText(HEADER, { x: 60, y: 750, size: 8, font: body, color: rgb(0.4, 0.4, 0.4) });
    page.drawText(`Page ${n}`, { x: 300, y: 40, size: 8, font: body, color: rgb(0.4, 0.4, 0.4) });
  };

  // --- page 1: heading hierarchy and flowing paragraphs --------------------
  const p1 = pdf.addPage([W, H]);
  furniture(p1, 1);
  p1.drawText("Deep Structural Neural Mapping", { x: 60, y: 690, size: 24, font: bold });
  p1.drawText("A study in layout-aware extraction", { x: 60, y: 655, size: 14, font: bold });
  const para1 = [
    "Deep learning strategies often fail when executing unstructured inputs",
    "directly. The extraction engine must therefore reason about geometry",
    "before it reasons about text.",
  ];
  para1.forEach((line, i) => {
    p1.drawText(line, { x: 60, y: 615 - i * 15, size: 11, font: body });
  });
  const para2 = [
    "A second paragraph follows after a wider gap, and should not be merged",
    "into the first one by the converter.",
  ];
  para2.forEach((line, i) => {
    p1.drawText(line, { x: 60, y: 540 - i * 15, size: 11, font: body });
  });

  // --- page 2: two columns and an embedded image --------------------------
  const p2 = pdf.addPage([W, H]);
  furniture(p2, 2);
  p2.drawText("Asymmetric Columns", { x: 60, y: 690, size: 18, font: bold });
  // Real prose, not stub labels: a two-column page and a two-column table are
  // only told apart by what sits in the columns.
  for (let i = 1; i <= 12; i++) {
    p2.drawText(`LEFTCOL ${i}: layout geometry is resolved before text.`,
      { x: 60, y: 640 - i * 14, size: 9, font: body });
    p2.drawText(`RIGHTCOL ${i}: columns must never interleave here.`,
      { x: 330, y: 640 - i * 14, size: 9, font: body });
  }
  const png = await pdf.embedPng(
    makePng(200, 150, (x, y) => [(x * 255 / 200) | 0, (y * 255 / 150) | 0, ((x ^ y) & 0xff)]),
  );
  p2.drawImage(png, { x: 60, y: 300, width: 120, height: 90 });

  // --- page 3: a ruled table and a bullet list ----------------------------
  const p3 = pdf.addPage([W, H]);
  furniture(p3, 3);
  p3.drawText("Results", { x: 60, y: 690, size: 18, font: bold });
  const cols = [60, 220, 360, 470];
  const rows = [
    ["Model", "Dataset", "Accuracy", "Params"],
    ["Baseline", "CIFAR-10", "72.1%", "11M"],
    ["Ours", "CIFAR-10", "81.4%", "9M"],
    ["Ours+aug", "ImageNet", "76.8%", "9M"],
  ];
  rows.forEach((row, r) => {
    const y = 650 - r * 18;
    row.forEach((cell, c) => {
      p3.drawText(cell, { x: cols[c], y, size: 10, font: r === 0 ? bold : body });
    });
  });
  p3.drawLine({
    start: { x: 60, y: 645 }, end: { x: 545, y: 645 },
    thickness: 0.7, color: rgb(0.3, 0.3, 0.3),
  });

  const bullets = [
    "The first observation about the table above.",
    "The second observation, which is longer.",
    "The third and final observation.",
  ];
  bullets.forEach((text, i) => {
    p3.drawText(`• ${text}`, { x: 60, y: 520 - i * 16, size: 11, font: body });
  });

  // --- page 4: hostile text, to prove it is never treated as markup --------
  const p4 = pdf.addPage([W, H]);
  furniture(p4, 4);
  p4.drawText("Untrusted content", { x: 60, y: 690, size: 18, font: bold });
  p4.drawText(HOSTILE, { x: 60, y: 650, size: 11, font: body });

  await mkdir(OUT, { recursive: true });
  await writeFile(resolve(OUT, "sample.pdf"), await pdf.save());
  return resolve(OUT, "sample.pdf");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  build().then((p) => console.log(`fixtures: ${p}`));
}
