import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createServer } from "node:http";
import { basename } from "node:path";
import { pipeline } from "node:stream/promises";

export async function downloadPage(file: string) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  const token = "/" + randomBytes(32).toString("hex");
  const filename = basename(file);
  const escaped = filename.replace(/[&<>]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!);
  const page = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escaped +
    '</title><style>:root{color-scheme:light dark;font:16px system-ui}main{max-width:42rem;margin:14vh auto;padding:1.5rem}h1{font-size:1.4rem;overflow-wrap:anywhere}a{display:inline-block;padding:.65rem 1rem;border:1px solid GrayText;border-radius:.5rem;color:CanvasText;text-decoration:none}</style><main><h1>' +
    escaped + '</h1><a href="file" download>Скачать файл</a></main></html>';
  let authority = "";
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
    if (req.headers.host !== authority || req.method !== "GET") { res.writeHead(403).end(); return; }
    if (req.url === token + "/") { res.writeHead(200, {"Content-Type":"text/html; charset=utf-8"}).end(page); return; }
    if (req.url !== token + "/file") { res.writeHead(404).end(); return; }
    try {
      const {size} = await handle.stat();
      res.writeHead(200, {"Content-Type":"application/octet-stream", "Content-Length":size,
        "Content-Disposition":"attachment; filename*=UTF-8''" + encodeURIComponent(filename).replace(/['()*]/g, c=>"%"+c.charCodeAt(0).toString(16))});
      await pipeline(handle.createReadStream({start:0,autoClose:false}), res);
    } catch { res.destroy(); }
  });
  try {
    await new Promise<void>((resolve,reject) => {
      server.once("error",reject);
      server.listen(0,"127.0.0.1",resolve);
    });
  } catch (error) { await handle.close(); throw error; }
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("Локальный адрес недоступен");
  authority = "127.0.0.1:" + addr.port;
  const close = () => server.close();
  const expiry = setTimeout(close, 5 * 60_000);
  expiry.unref();
  server.on("close", () => { clearTimeout(expiry); void handle.close(); });
  return { url: "http://" + authority + token + "/", close };
}
