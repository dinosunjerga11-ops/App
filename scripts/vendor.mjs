// Copies the runtime dependencies out of node_modules into vendor/ so the app
// can be served as a plain static directory with no build step and no CDN.
import { cp, mkdir, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nm = (p) => resolve(root, "node_modules", p);
const out = (p) => resolve(root, "vendor", p);

const COPIES = [
  // The legacy build carries the polyfills pdf.js 6 otherwise assumes the
  // browser already has (Map.prototype.getOrInsertComputed and friends).
  ["pdfjs-dist/legacy/build/pdf.min.mjs", "pdfjs/pdf.min.mjs"],
  ["pdfjs-dist/legacy/build/pdf.worker.min.mjs", "pdfjs/pdf.worker.min.mjs"],
  ["pdfjs-dist/cmaps", "pdfjs/cmaps"],
  ["pdfjs-dist/standard_fonts", "pdfjs/standard_fonts"],
  ["jszip/dist/jszip.min.js", "jszip/jszip.min.js"],
];

const exists = (p) => stat(p).then(() => true, () => false);

if (!(await exists(nm("pdfjs-dist")))) {
  console.error("vendor: node_modules/pdfjs-dist missing — run `npm install` first.");
  process.exit(1);
}

await rm(out("."), { recursive: true, force: true });
for (const [from, to] of COPIES) {
  await mkdir(dirname(out(to)), { recursive: true });
  await cp(nm(from), out(to), { recursive: true });
  console.log(`vendor: ${from} -> vendor/${to}`);
}
console.log("vendor: done");
