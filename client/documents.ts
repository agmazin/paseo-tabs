import type { PluginClientContext } from "@getpaseo/plugin/client";
import { documentFile, documentHost, openDocument } from "../shared/documents";

declare const window: any;
declare const document: any;

export function mountDocuments(client: PluginClientContext) {
  if (typeof window === "undefined" || window.paseoDesktop?.platform !== "darwin") return () => {};
  let localHost = "";
  void Promise.all([window.paseoDesktop.invoke("desktop_daemon_status"), client.rpc(documentHost, {})])
    .then(([desktop, host]) => { if (desktop?.serverId === host) localHost = host; })
    .catch(() => {});
  const click = (event: any) => {
    const route = window.location.pathname.match(/^\/h\/([^/]+)\/workspace\/([^/]+)/);
    if (!route || route[1] !== localHost || event.button !== 0 || event.altKey) return;
    const link = event.target.closest?.("a[href],code");
    if (!link?.closest('[data-testid="assistant-message"]')) return;
    const href = link.getAttribute("href");
    let path = href ?? link.textContent.trim();
    if (path.startsWith("file:///")) path = path.slice(7);
    if (/^[\w+.-]+:|^\/\/|^#/.test(path) || /[?#]/.test(path)) return;
    if (href) { try { path = decodeURIComponent(path); } catch { return; } }
    if (!documentFile.test(path)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void client.rpc(openDocument, {workspaceId: route[2], path}).catch(() => {
      const error = document.createElement("span");
      error.setAttribute("role", "alert");
      error.textContent = " Не удалось открыть файл. Проверь путь и права доступа.";
      link.after(error);
      window.setTimeout(() => error.remove(), 6000);
    });
  };
  window.addEventListener("click", click, true);
  return () => window.removeEventListener("click", click, true);
}
