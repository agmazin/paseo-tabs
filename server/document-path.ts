import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export async function readableDocument(input: string, workspace: string, downloads: string) {
  if (input.includes("\0") || input.split("/").some(part => part.startsWith(".") && part !== ".")) throw Error("Недоступный путь");
  const path = await realpath(resolve(workspace, input));
  const roots = await Promise.all([realpath(workspace), realpath(downloads).catch(() => "")]);
  const allowed = roots.some(root => {
    if (!root) return false;
    const rel = relative(root, path);
    return rel && !isAbsolute(rel) && rel.split(sep).every(part => !part.startsWith("."));
  });
  if (!allowed || !(await stat(path)).isFile()) throw Error("Недоступный файл");
  await access(path, constants.R_OK);
  return path;
}
