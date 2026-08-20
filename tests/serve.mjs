// Static file server for the tests — the app has to be served over http for ES
// modules and workers to load.
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".bcmap": "application/octet-stream",
  ".ttf": "font/ttf",
  ".pfb": "application/octet-stream",
};

export function serve(root, port = 0) {
  const base = resolve(root);
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const target = join(base, normalize(path).replace(/^(\.\.[/\\])+/, ""));
    if (!target.startsWith(base)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const info = await stat(target);
      const file = info.isDirectory() ? join(target, "index.html") : target;
      res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok({
    server,
    port: server.address().port,
    close: () => new Promise((done) => server.close(done)),
  })));
}
