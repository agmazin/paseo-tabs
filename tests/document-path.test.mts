import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readableDocument } from "../server/document-path.ts";
test("resolve chat documents under the workspace or Downloads only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-doc-"));
  const root = join(dir, "workspace"), downloads = join(dir, "Downloads");
  try {
    await mkdir(root); await mkdir(downloads);
    for (const path of [join(root, "отчёт.pdf"), join(downloads, "Мой отчёт.pptx"), join(dir, "outside.pdf")]) await writeFile(path, "fixture");
    assert.ok((await readableDocument("отчёт.pdf", root, downloads)).endsWith("/отчёт.pdf"));
    assert.ok((await readableDocument(join(downloads, "Мой отчёт.pptx"), root, downloads)).endsWith("/Мой отчёт.pptx"));
    await symlink(join(dir, "outside.pdf"), join(root, "link.pdf"));
    for (const path of ["../outside.pdf", "link.pdf", "missing.pdf", root]) await assert.rejects(readableDocument(path, root, downloads));
  } finally { await rm(dir, {recursive:true, force:true}); }
});
