import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const documentFile = /\.(pdf|docx?|pptx?|xlsx?|od[ptsg]|rtf|epub|pages|numbers|key|zip|7z|rar|gz|tar|bz2|xz|mp[34]|m4[av]|webm|mov|wav|ogg|flac)$/i;
export const documentHost = defineRpc({ name: "documents.host", input: z.object({}), output: z.string() });
export const openDocument = defineRpc({
  name: "documents.open",
  input: z.object({ workspaceId: z.string().min(1), path: z.string().min(1).max(4096) }),
  output: z.object({}),
});
