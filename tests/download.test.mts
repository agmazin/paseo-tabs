import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { get } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { downloadPage } from "../server/download.ts";
test("local download serves only the selected document and preserves its filename and bytes",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"paseo-copy-"));
  const file=join(dir,"Отчёт для команды.pptx");
  await writeFile(file,Buffer.from([0,1,255]));
  const page=await downloadPage(file);
  try {
    assert.equal((await fetch(new URL("/",page.url))).status,404);
    const status = await new Promise<number | undefined>((resolve,reject) => {
      get(page.url, {headers:{host:"elsewhere.local"}}, res => { res.resume(); resolve(res.statusCode); }).on("error",reject);
    });
    assert.equal(status,403);
    assert.match(await (await fetch(page.url)).text(),/Скачать файл/);
    const blob=await fetch(page.url+"file");
    assert.match(decodeURIComponent(blob.headers.get("content-disposition")!),/Отчёт для команды.pptx$/);
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())],[0,1,255]);
  } finally {page.close();await rm(dir,{recursive:true,force:true});}
});
