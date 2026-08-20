// Dependency-free static server for local development.
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PORT) || 8080;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".ttf": "font/ttf",
};

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const target = join(root, normalize(path).replace(/^(\.\.[/\\])+/, ""));
  if (!target.startsWith(root)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const info = await stat(target);
    const file = info.isDirectory() ? join(target, "index.html") : target;
    res.writeHead(200, {
      "content-type": TYPES[extname(file)] || "application/octet-stream",
      // Mirrors the meta CSP, plus the directives a meta tag cannot carry.
      "content-security-policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; " +
        "font-src 'self'; connect-src 'self' blob:; worker-src 'self' blob:; " +
        "form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, () => console.log(`litedoc: http://127.0.0.1:${port}/`));
