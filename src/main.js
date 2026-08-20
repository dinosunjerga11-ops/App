// UI wiring. Everything here stays DOM-safe: extracted PDF text is only ever
// written through textContent, never innerHTML, so a hostile document cannot
// script the page it is being converted in.

import { convert, DEFAULTS } from "./pipeline.js";

const el = (id) => document.getElementById(id);
const dom = {
  drop: el("drop"), file: el("file"), browse: el("browse"),
  status: el("status"), bar: el("bar-fill"), statusText: el("status-text"),
  error: el("error"), result: el("result"), stats: el("stats"),
  preview: el("preview"), copy: el("copy"),
  downloadMd: el("download-md"), downloadZip: el("download-zip"),
};

let current = null;
let busy = false;

function readOptions() {
  const options = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    const input = el(`opt-${key}`);
    if (!input) continue;
    if (input.type === "checkbox") options[key] = input.checked;
    else if (input.type === "number") options[key] = Number(input.value) || DEFAULTS[key];
    else options[key] = input.value;
  }
  return options;
}

function setProgress(fraction, message) {
  dom.status.hidden = false;
  dom.bar.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
  dom.statusText.textContent = message;
}

function showError(err) {
  dom.error.hidden = false;
  dom.error.textContent = String(err?.message || err);
}

function chip(label, value, good = false) {
  const span = document.createElement("span");
  span.className = good ? "chip good" : "chip";
  const strong = document.createElement("strong");
  strong.textContent = value;
  span.append(`${label} `, strong);
  return span;
}

const nf = new Intl.NumberFormat();
const bytes = (n) => (n < 1024 ? `${n} B`
  : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB`
  : `${(n / 1024 ** 2).toFixed(1)} MB`);

function showResult(result, file) {
  current = { ...result, file };
  const s = result.stats;
  dom.stats.replaceChildren(
    chip("pages", nf.format(s.pages)),
    chip("words", nf.format(s.words)),
    chip("images", `${nf.format(s.images)} (${bytes(s.imageBytes)})`),
    chip("markdown", `~${nf.format(s.markdownTokens)} tokens`),
    chip("same PDF as pages", `~${nf.format(s.pdfVisionTokens)} tokens`),
    chip("saved", `${savingsLabel(s)}`, true),
  );
  if (s.rasterisedPages) {
    dom.stats.append(chip("pages rendered as images", nf.format(s.rasterisedPages)));
  }
  if (s.repairedBands) {
    dom.stats.append(chip("garbled bands rendered", nf.format(s.repairedBands)));
  }
  dom.preview.textContent = result.markdown;
  dom.result.hidden = false;
  globalThis.litedoc.last = current;
}

function savingsLabel(s) {
  if (!s.pdfVisionTokens) return "—";
  const ratio = 1 - s.markdownTokens / s.pdfVisionTokens;
  return ratio > 0 ? `${Math.round(ratio * 100)}%` : "0%";
}

async function run(file) {
  if (busy) return;
  if (!file) return;
  busy = true;
  current = null;
  dom.error.hidden = true;
  dom.result.hidden = true;
  setProgress(0, `Reading ${file.name}…`);

  try {
    const buffer = new Uint8Array(await file.arrayBuffer());
    const options = readOptions();
    const result = await convert(buffer, options, ({ phase, page, total }) => {
      const share = phase === "read" ? 0.85 : 1;
      setProgress((page / total) * share,
        phase === "read" ? `Reading page ${page} of ${total}…` : `Rendering page ${page}…`);
    });
    setProgress(1, `Done — ${file.name}`);
    showResult(result, file);
  } catch (err) {
    dom.status.hidden = true;
    showError(err);
  } finally {
    busy = false;
  }
}

function baseName(file) {
  return (file?.name || "document").replace(/\.pdf$/i, "") || "document";
}

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

dom.browse.addEventListener("click", () => dom.file.click());
dom.drop.addEventListener("click", (e) => {
  if (e.target !== dom.browse) dom.file.click();
});
dom.drop.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dom.file.click(); }
});
dom.file.addEventListener("change", () => run(dom.file.files[0]));

for (const type of ["dragenter", "dragover"]) {
  dom.drop.addEventListener(type, (e) => {
    e.preventDefault();
    dom.drop.classList.add("over");
  });
}
for (const type of ["dragleave", "drop"]) {
  dom.drop.addEventListener(type, (e) => {
    e.preventDefault();
    dom.drop.classList.remove("over");
  });
}
dom.drop.addEventListener("drop", (e) => run(e.dataTransfer?.files?.[0]));

dom.copy.addEventListener("click", async () => {
  if (!current) return;
  try {
    await navigator.clipboard.writeText(current.markdown);
    dom.copy.textContent = "Copied";
    setTimeout(() => { dom.copy.textContent = "Copy Markdown"; }, 1500);
  } catch (err) {
    showError(err);
  }
});

dom.downloadMd.addEventListener("click", () => {
  if (!current) return;
  save(new Blob([current.markdown], { type: "text/markdown" }), `${baseName(current.file)}.md`);
});

dom.downloadZip.addEventListener("click", async () => {
  if (!current || !globalThis.JSZip) return;
  dom.downloadZip.disabled = true;
  try {
    const zip = new globalThis.JSZip();
    zip.file("document.md", current.markdown);
    for (const [name, blob] of current.images) zip.file(name, blob);
    const out = await zip.generateAsync(
      { type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } },
      (meta) => setProgress(meta.percent / 100, `Packing ZIP… ${Math.round(meta.percent)}%`),
    );
    save(out, `${baseName(current.file)}.zip`);
    setProgress(1, "ZIP ready");
  } catch (err) {
    showError(err);
  } finally {
    dom.downloadZip.disabled = false;
  }
});

// Expose the pipeline for the end-to-end test harness.
globalThis.litedoc = { convert, last: null };
