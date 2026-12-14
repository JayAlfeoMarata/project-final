// Local server for testing without Vercel:  npm run dev
// No API key is needed. Plans are built from the dataset in model/ (run "npm run train" after editing data/).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { POST } from "./api/plan.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, "public");
const port = Number(process.env.PORT) || 3000;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, "http://localhost");

    if (pathname === "/api/plan") {
      if (req.method !== "POST") return res.writeHead(405).end();
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 20_000) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const response = await POST(
        new Request("http://localhost/api/plan", { method: "POST", body: Buffer.concat(chunks) }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      return res.end(await response.text());
    }

    const file = path.join(publicDir, pathname === "/" ? "index.html" : pathname);
    if (!file.startsWith(publicDir + path.sep)) return res.writeHead(403).end();
    const content = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    res.end(content);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
  }
}).listen(port, () => {
  console.log(`BaratoMeal is running at http://localhost:${port}`);
});
