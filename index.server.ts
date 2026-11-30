import type { PluginServerContext } from "@getpaseo/plugin/server";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { documentFile, documentHost, openDocument } from "./shared/documents";
import { downloadPage } from "./server/download";
import { readableDocument } from "./server/document-path";

const run = promisify(execFile);
export default function contribute(server: PluginServerContext) {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  server.handle(documentHost, async () => (await readFile(join(home, "server-id"), "utf8")).trim());
  server.handle(openDocument, async ({workspaceId, path}, {paseo}) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (process.platform !== "darwin" || !workspace?.workspaceDirectory || !documentFile.test(path)) throw Error("Файл недоступен");
    const file = await readableDocument(path, workspace.workspaceDirectory, join(homedir(), "Downloads"));
    if (!documentFile.test(file)) throw Error("Формат файла недоступен");
    const profile = workspace.name === "ecoexpert" ? "Profile 4" : workspace.name === "ctg" ? "Profile 2" : "Default";
    const preview = /\.(pdf|mp[34]|m4[av]|webm|mov|wav|ogg|flac)$/i.test(file);
    const download = preview ? null : await downloadPage(file);
    try {
      await run("/usr/bin/open", ["-g", "-na", "Google Chrome", "--args", "--profile-directory=" + profile, download?.url ?? pathToFileURL(file).href]);
    } catch (error) { download?.close(); throw error; }
    return {};
  });
  return () => {};
}
