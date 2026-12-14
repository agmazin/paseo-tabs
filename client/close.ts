import { installReopen } from "./reopen";
import { getPaseoClient } from "@getpaseo/plugin/client";
import { installClosePolicy, type CloseRequest } from "./close-policy.web";
import { closeSelection, closeSelectionByAction, moduleCandidateIds, type CloseTab } from "../shared/close";

declare const window: any;
declare const document: any;
declare const fetch: any;
type Store = { getState: () => any; subscribe: (callback: (state: any) => void) => () => void };
const VERSION = "0.7.1";
const hasCurrentNativePolicy = () => !!window.__paseoNativeTabCloseVersion && window.__paseoNativeTabCloseVersion !== "0.4.0";
const TAB = '[data-testid^="workspace-tab-"][aria-selected]';
const AGENT_CLOSE = '[data-testid^="workspace-agent-close-"]';

export function observeCloseAgent(api: any, agent: { id: string; workspaceId?: string }, removed = false) {
  const state = window.__paseoTabsClose;
  if (!state) return;
  if (removed) {
    if (state.agents.get(agent.id)?.api === api) state.agents.delete(agent.id);
    return;
  }
  state.agents.set(agent.id, { api, workspaceId: agent.workspaceId });
}

export function releaseCloseAgents(api: any) {
  const agents = window.__paseoTabsClose?.agents;
  if (!agents) return;
  for (const [id, entry] of agents) if (entry.api === api) agents.delete(id);
}

// The Metro id of the layout store differs between Paseo builds: the cache is kept per entry bundle,
// and a store counts only if it holds the agent tabs visible on screen (another build's id may point to a lookalike).
const bundleKey = () => {
  const scripts = [...(document.scripts ?? [])].map((script: any) => String(script.src ?? "").split(/[?#]/)[0]).filter(Boolean);
  const src = scripts.find(item => /\/index-[0-9a-f]+\.js$/i.test(item)) ?? scripts.at(-1);
  return `paseo-tabs.layout-module.v2:${src?.slice(src.lastIndexOf("/") + 1) ?? "unknown"}`;
};
export const isLayoutStore = (value: any): value is Store => {
  if (typeof value?.getState !== "function" || typeof value?.subscribe !== "function") return false;
  const state = value.getState();
  return !!state?.layoutByWorkspace && ["hideAgent", "unhideAgent", "closeTab", "openTab"].every(key => typeof state[key] === "function");
};
export const holdsVisibleTabs = (store: Store) => {
  const visibleTabs = [...document.querySelectorAll(TAB)].map((node: any) => String(node.getAttribute("data-testid") ?? "").slice("workspace-tab-".length)).filter(Boolean);
  const visibleAgents = [...document.querySelectorAll(AGENT_CLOSE)].map((node: any) => String(node.getAttribute("data-testid") ?? "").slice("workspace-agent-close-".length)).filter(Boolean);
  if (!visibleTabs.length && !visibleAgents.length) return true;
  const tabs = Object.values(store.getState().layoutByWorkspace).flatMap((layout: any) => panes(layout.root).flatMap(pane => pane.tabs as CloseTab[]));
  const knownTabs = new Set(tabs.map(tab => tab.tabId));
  const knownAgents = new Set(tabs.flatMap(tab => tab.target?.kind === "agent" && tab.target.agentId ? [tab.target.agentId] : []));
  return visibleTabs.some(id => knownTabs.has(id)) || visibleAgents.some(id => knownAgents.has(id));
};

function cachedStore(): Store | null {
  try {
    window.localStorage.removeItem("paseo-tabs.layout-module.v1");
    const id = Number(window.localStorage.getItem(bundleKey()));
    if (!id) return null;
    for (const value of Object.values(window.__r?.(id) ?? {}) as any[]) if (isLayoutStore(value)) return value;
  } catch {}
  return null;
}

function discoverStoreFromFiber(skip?: Store): Store | null {
  try {
    const root = document.getElementById?.("root");
    const key = root && Object.keys(root).find(item => item.startsWith("__reactContainer$"));
    const container = key && root[key];
    const pending = [container?.stateNode?.current ?? container];
    const seen = new Set<any>();
    let first: Store | null = null;
    const inspect = (candidate: any): Store | null => {
      if (!candidate || (typeof candidate !== "object" && typeof candidate !== "function")) return null;
      if (candidate !== skip && isLayoutStore(candidate)) {
        if (holdsVisibleTabs(candidate)) return candidate;
        first ??= candidate;
      }
      return null;
    };
    while (pending.length) {
      const fiber = pending.pop();
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);
      const hit = inspect(fiber.memoizedProps?.value) ?? inspect(fiber.memoizedProps?.store);
      if (hit) return hit;
      for (let hook = fiber.memoizedState, steps = 0; hook && steps < 40; hook = hook.next, steps++) {
        const direct = inspect(hook.memoizedState) ?? inspect(hook.memoizedState?.store);
        if (direct) return direct;
      }
      pending.push(fiber.child, fiber.sibling);
    }
    return first;
  } catch { return null; }
}

export async function discoverLayoutStore(skip?: Store): Promise<Store | null> {
  if (!skip) {
    const cached = cachedStore();
    if (cached && holdsVisibleTabs(cached)) return cached;
  }
  // Wait briefly for the workspace tab strip so candidates can be verified against visible tabs.
  for (let i = 0; i < 25 && !document.querySelector(`${TAB}, ${AGENT_CLOSE}`); i++)
    await new Promise(resolve => window.setTimeout(resolve, 120));
  let first: Store | null = null;
  const metro = window.__r;
  if (typeof metro === "function") {
    const scripts = [...(document.scripts ?? [])].filter((script: any) => !!script.src);
    const ordered = [
      ...scripts.filter((script: any) => /\/static\/js\/|\/index-[0-9a-f]+\.js/i.test(script.src)),
      ...scripts.filter((script: any) => !/\/static\/js\/|\/index-[0-9a-f]+\.js/i.test(script.src)),
    ];
    for (const script of ordered) {
      let text = "";
      try {
        const response = await fetch(script.src);
        if (!response.ok) continue;
        text = await response.text();
      } catch { continue; }
      for (const id of moduleCandidateIds(text)) {
        let exports: any;
        try { exports = metro(id); } catch { continue; }
        for (const value of Object.values(exports ?? {}) as any[]) {
          if (value === skip || !isLayoutStore(value)) continue;
          if (!holdsVisibleTabs(value)) { first ??= value; continue; }
          try { window.localStorage.setItem(bundleKey(), String(id)); } catch {}
          return value;
        }
      }
    }
  }
  return discoverStoreFromFiber(skip) ?? first;
}

function panes(root: any): any[] {
  if (!root) return [];
  if (root.kind === "pane") return [root.pane];
  return (root.group?.children ?? []).flatMap(panes);
}

export async function closeAgentTab(api: any, request: CloseRequest, policy = installClosePolicy()) {
  if (!policy) return false;
  const handle = api.agents.ref(request.agentId);
  let invalidated = false;
  const matches = () => {
    const agent = handle.current();
    return agent?.id === request.agentId && agent.workspaceId === request.workspaceKey.slice(request.workspaceKey.indexOf(":") + 1);
  };
  const active = () => !invalidated && matches() && !handle.current().archivedAt;
  const stop = handle.subscribe((update: any) => {
    if (update.kind === "remove" || !matches() || handle.current().archivedAt) {
      invalidated = true;
      policy.cancel();
    }
  });
  try {
    await handle.refresh();
    if (!matches()) { console.warn("[paseo-tabs] close: tab and agent workspace differ", { key: request.workspaceKey, agent: handle.current()?.workspaceId }); return false; }
    if (handle.current().archivedAt) {
      if (request.canHide === false) return false;
      policy.close(request);
      return true;
    }
    if (invalidated) return false;
    const choice = await policy.choose({ ...request, isCurrent: active });
    if (choice === "cancel" || !active()) return false;
    await handle.refresh();
    if (!active()) return false;
    if (choice === "archive") {
      await handle.archive();
      policy.close(request);
    }
    else if (choice === "close") policy.close(request);
    return true;
  } catch (error) {
    console.warn("[paseo-tabs] Close status unavailable; action cancelled", error);
    return false;
  } finally { stop(); }
}

const findSiblingTab = (node: any) => {
  for (let parent = node?.parentElement, depth = 0; parent && depth < 5; parent = parent.parentElement, depth++) {
    const tabs = parent.querySelectorAll?.(TAB);
    if (tabs?.length === 1) return tabs[0];
    if (tabs?.length > 1) break;
  }
  return null;
};

const findNativeCloseControl = (tabNode: any) => {
  for (let parent = tabNode?.parentElement, depth = 0; parent && depth < 4; parent = parent.parentElement, depth++) {
    if ((parent.querySelectorAll?.(TAB)?.length ?? 0) > 1) break;
    const control = parent.querySelector?.('[data-testid*="close-"], button[aria-label="Закрыть"], button[aria-label="Close"], [role="button"][aria-label="Закрыть"], [role="button"][aria-label="Close"]');
    if (control) return control;
  }
  return null;
};

export function interceptClose(store: Store) {
  let context: { key: string; tabId: string } | null = null;
  const entries = () => Object.entries(store.getState().layoutByWorkspace) as [string, any][];
  const locate = (tabId: string) => {
    for (const [key, layout] of entries()) {
      const pane = panes(layout.root).find(p => p.tabs.some((t: CloseTab) => t.tabId === tabId));
      if (pane) return { key, pane, tab: pane.tabs.find((t: CloseTab) => t.tabId === tabId) as CloseTab };
    }
    return null;
  };
  // Some tabs carry their own id in the layout, not "agent_<id>": find them by the agent, the open workspace first.
  const locateAgent = (agentId: string) => {
    const route = window.location.pathname.match(/\/workspace\/([^/]+)/)?.[1];
    const all = entries().sort(([a], [b]) => Number(!!route && b.endsWith(`:${route}`)) - Number(!!route && a.endsWith(`:${route}`)));
    for (const [key, layout] of all) {
      for (const pane of panes(layout.root)) {
        const tab = pane.tabs.find((t: CloseTab) => t.target?.kind === "agent" && t.target.agentId === agentId);
        if (tab) return { key, pane, tab: tab as CloseTab };
      }
    }
    return null;
  };
  const fromNode = (node: any) => {
    const closeButton = node?.closest?.(AGENT_CLOSE);
    if (closeButton) {
      const agentId = closeButton.getAttribute("data-testid").slice("workspace-agent-close-".length);
      const siblingTab = findSiblingTab(closeButton);
      const byTab = siblingTab ? locate(siblingTab.getAttribute("data-testid").slice("workspace-tab-".length)) : null;
      return byTab ?? locate(`agent_${agentId}`) ?? locateAgent(agentId);
    }
    const button = node?.closest?.(TAB);
    return button ? locate(button.getAttribute("data-testid").slice("workspace-tab-".length)) : null;
  };
  const stop = (event: any) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const close = async (key: string, tabs: CloseTab[]) => {
    for (const tab of tabs) {
      const id = tab.target.agentId;
      if (!id) continue;
      try {
        const api = window.__paseoTabsClose.resolveHost(key.slice(0, key.indexOf(":")));
        const choice = await closeAgentTab(api, { workspaceKey: key, tabId: tab.tabId, agentId: id,
          title: document.querySelector(`[data-testid="workspace-tab-${tab.tabId}"]`)?.getAttribute("aria-label") });
        if (!choice) return;
      } catch (error) { console.warn("[paseo-tabs] Cannot resolve close status; action cancelled", error); return; }
    }
  };
  const closeSelectionTabs = (key: string, selection: CloseTab[]) => {
    void close(key, selection.filter(t => t.target.kind === "agent"));
    for (const tab of selection.filter(t => t.target.kind !== "agent")) {
      const nativeTab = [...document.querySelectorAll(TAB)].find((node: any) => node.getAttribute("data-testid") === `workspace-tab-${tab.tabId}`) as any;
      findNativeCloseControl(nativeTab)?.click();
    }
  };
  const click = (event: any) => {
    if (hasCurrentNativePolicy()) return;
    const cross = event.target?.closest?.(AGENT_CLOSE);
    if (cross) {
      stop(event);
      try {
        const found = fromNode(event.target);
        if (event.type === "click" && found?.tab.target.kind === "agent") void close(found.key, [found.tab]);
        else if (event.type === "click") {
          const route = window.location.pathname.match(/\/workspace\/([^/]+)/)?.[1];
          const here = entries().filter(([key]) => !route || key.endsWith(`:${route}`)).map(([key, layout]) => [key, panes(layout.root).map((pane: any) => pane.tabs.map((t: any) => `${t.tabId}>${t.target?.kind}:${t.target?.agentId ?? ""}`))]);
          console.warn("[paseo-tabs] close: tab not found in layout, looking for the store again", cross.getAttribute("data-testid"), found?.tab.target.kind,
            "sibling", findSiblingTab(cross)?.getAttribute("data-testid"), "layout", JSON.stringify(here).slice(0, 1500));
          window.__paseoTabsClose.rediscover?.(cross.getAttribute("data-testid"));
        }
      } catch (error) { console.warn("[paseo-tabs] Cannot resolve close target; action cancelled", error); }
      return;
    }
    const found = fromNode(event.target);
    if (found?.tab.target.kind === "agent") {
      const button = event.target.closest?.(AGENT_CLOSE);
      if (event.button === 1 || button) {
        stop(event);
        if (event.type === "click" || event.type === "auxclick") void close(found.key, [found.tab]);
        return;
      }
    }
    if (event.type !== "click") return;
    const item = event.target.closest?.('[data-testid^="workspace-tab-context-"], [role="menuitem"], [data-menu-item="true"]');
    if (!item) return;
    const testId = String(item.getAttribute?.("data-testid") ?? "");
    const parsed = testId.match(/^workspace-tab-context-(.+)-(close-others|close-left|close-right|close-above|close-below|close)$/);
    const targetTabId = parsed ? parsed[1] : context?.tabId;
    if (!targetTabId) return;
    const foundContext = locate(targetTabId);
    if (!foundContext) return;
    const selection = parsed
      ? closeSelectionByAction(foundContext.pane.tabs, targetTabId, parsed[2])
      : (context ? closeSelection(foundContext.pane.tabs, targetTabId, item.textContent?.trim() ?? "") : null);
    if (!selection || !selection.some(tab => tab.target.kind === "agent")) { context = null; return; }
    stop(event);
    context = null;
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    closeSelectionTabs(foundContext.key, selection);
  };
  const menu = (event: any) => {
    const found = fromNode(event.target);
    context = found ? { key: found.key, tabId: found.tab.tabId } : null;
  };
  const findActive = () => {
    const route = window.location.pathname.match(/\/h\/([^/]+)\/workspace\/([^/]+)/);
    const workspace = route ? entries().find(([key]) => key === `${decodeURIComponent(route[1])}:${decodeURIComponent(route[2])}`) : null;
    const pane = workspace ? panes(workspace[1].root).find(p => p.id === workspace[1].focusedPaneId) : null;
    return pane ? locate(pane.focusedTabId) : fromNode(document.querySelector(`${TAB}[aria-selected="true"]`));
  };
  const closeCurrent = () => {
    if (hasCurrentNativePolicy()) return false;
    if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return true;
    const found = findActive();
    if (!found || found.tab.target.kind !== "agent") return false;
    void close(found.key, [found.tab]);
    return true;
  };
  const closeRelative = (action: "close-others" | "close-left" | "close-right") => {
    if (hasCurrentNativePolicy()) return false;
    if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return true;
    const found = findActive();
    if (!found) return false;
    const selection = closeSelectionByAction(found.pane.tabs, found.tab.tabId, action);
    if (!selection || !selection.some(tab => tab.target.kind === "agent")) return false;
    closeSelectionTabs(found.key, selection);
    return true;
  };
  const key = (event: any) => {
    if (event.key === "Escape") context = null;
    if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "w" || event.shiftKey || event.altKey) return;
    if (closeCurrent()) stop(event);
  };
  for (const type of ["pointerdown", "mousedown", "click", "auxclick"]) window.addEventListener(type, click, true);
  window.addEventListener("contextmenu", menu, true);
  window.addEventListener("keydown", key, true);
  return { closeCurrent, closeRelative, dispose: () => {
    for (const type of ["pointerdown", "mousedown", "click", "auxclick"]) window.removeEventListener(type, click, true);
    window.removeEventListener("contextmenu", menu, true);
    window.removeEventListener("keydown", key, true);
  } };
}

function interceptDegradedClose() {
  const resolveContext = (agentId: string, node?: any) => {
    const route = window.location.pathname.match(/\/h\/([^/]+)\/workspace\/([^/]+)/);
    const known = window.__paseoTabsClose?.agents?.get(agentId);
    const serverId = route ? decodeURIComponent(route[1]) : null;
    const workspaceId = route ? decodeURIComponent(route[2]) : known?.workspaceId;
    if (!workspaceId) return null;
    const api = serverId ? window.__paseoTabsClose?.resolveHost?.(serverId) : (known?.api ?? [...(window.__paseoTabsClose?.apis ?? [])][0]);
    if (!api) return null;
    const siblingTab = findSiblingTab(node);
    const tabId = siblingTab ? String(siblingTab.getAttribute("data-testid") ?? "").slice("workspace-tab-".length) : `agent_${agentId}`;
    const title = siblingTab?.getAttribute?.("aria-label") ?? document.querySelector(`[data-testid="workspace-tab-agent_${agentId}"]`)?.getAttribute?.("aria-label");
    return { api, workspaceKey: `${serverId ?? "local"}:${workspaceId}`, tabId, agentId, title };
  };
  const click = (event: any) => {
    if (hasCurrentNativePolicy()) return;
    const cross = event.target?.closest?.(AGENT_CLOSE);
    if (!cross) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== "click") return;
    const agentId = String(cross.getAttribute("data-testid") ?? "").slice("workspace-agent-close-".length);
    const target = agentId ? resolveContext(agentId, cross) : null;
    if (target) void closeAgentTab(target.api, { ...target, canHide: false });
  };
  const closeCurrent = () => {
    if (hasCurrentNativePolicy()) return false;
    if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return true;
    const active = document.querySelector(`${TAB}[aria-selected="true"]`);
    const cross = findNativeCloseControl(active);
    const testId = String(cross?.getAttribute?.("data-testid") ?? "");
    if (!testId.startsWith("workspace-agent-close-")) return false;
    const agentId = testId.slice("workspace-agent-close-".length);
    const target = agentId ? resolveContext(agentId, cross) : null;
    if (target) void closeAgentTab(target.api, { ...target, canHide: false });
    return true;
  };
  const key = (event: any) => {
    if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "w" || event.shiftKey || event.altKey) return;
    if (closeCurrent()) { event.preventDefault(); event.stopImmediatePropagation(); }
  };
  for (const type of ["pointerdown", "mousedown", "click", "auxclick"]) window.addEventListener(type, click, true);
  window.addEventListener("keydown", key, true);
  return { closeCurrent, closeRelative: () => false, dispose: () => {
    for (const type of ["pointerdown", "mousedown", "click", "auxclick"]) window.removeEventListener(type, click, true);
    window.removeEventListener("keydown", key, true);
  } };
}

export function registerOnDispatcher(state: any, candidate: any): boolean {
  if (!state || !candidate || typeof candidate !== "object") return false;
  // Paseo >= 0.20 ActionRegistryProvider value: { actions, scopes }
  const actions = candidate.actions;
  const scopes = candidate.scopes;
  if (typeof actions?.registerHandler === "function" && typeof actions?.dispatch === "function") {
    if (state.dispatcher === actions) return true;
    state.stopKeyboard?.();
    const stops: (() => void)[] = [];
    let scope: any = null;
    try {
      if (typeof scopes?.activate === "function") {
        scope = scopes.activate("paseo-tabs/close");
        stops.push(() => { try { scope?.release?.(); } catch {} });
      }
    } catch {}
    const options = scope ? { scope } : {};
    let registered = 0;
    for (const [actionId, run] of [
      ["paseo/workspace.tab.close-current", () => state.closeCurrent?.() ?? false],
      ["paseo/workspace.tab.close-others", () => state.closeRelative?.("close-others") ?? false],
      ["paseo/workspace.tab.close-left", () => state.closeRelative?.("close-left") ?? false],
      ["paseo/workspace.tab.close-right", () => state.closeRelative?.("close-right") ?? false],
    ] as const) {
      try {
        const off = actions.registerHandler(actionId, () => (run() ? undefined : { handled: false }), options);
        if (typeof off === "function") { stops.push(off); registered++; }
      } catch {}
    }
    if (registered > 0) {
      state.dispatcher = actions;
      state.stopKeyboard = () => { for (const off of stops) { try { off(); } catch {} } };
      if (typeof document !== "undefined") document.documentElement?.setAttribute?.("data-paseo-tabs-keyboard", "ready");
      return true;
    }
    for (const off of stops) { try { off(); } catch {} }
    return false;
  }
  // Paseo < 0.20 ActionDispatcher value: { registerHandler, dispatch }
  if (typeof candidate.registerHandler === "function" && typeof candidate.dispatch === "function" && typeof candidate.listActions !== "function") {
    if (state.dispatcher === candidate) return true;
    try {
      const off = candidate.registerHandler({
        handlerId: "paseo-tabs-close-current", actions: ["workspace.tab.close-current"],
        enabled: true, priority: 100_000,
        handle: () => state.closeCurrent?.() ?? false,
      });
      if (typeof off === "function") {
        state.stopKeyboard?.();
        state.dispatcher = candidate;
        state.stopKeyboard = off;
        if (typeof document !== "undefined") document.documentElement?.setAttribute?.("data-paseo-tabs-keyboard", "ready");
        return true;
      }
    } catch {}
  }
  return false;
}

export function connectDispatcher() {
  const state = window.__paseoTabsClose;
  if (!state) return;
  if (state.dispatcherFiber?.return && state.dispatcher) return;
  const root = document.getElementById("root");
  const key = root && Object.keys(root).find(item => item.startsWith("__reactContainer$"));
  const container = key && root[key];
  const pending = [container?.stateNode?.current ?? container];
  const seen = new Set();
  while (pending.length) {
    const fiber = pending.pop();
    if (!fiber || seen.has(fiber)) continue;
    seen.add(fiber);
    if (registerOnDispatcher(state, fiber.memoizedProps?.value)) {
      state.dispatcherFiber = fiber;
      return;
    }
    pending.push(fiber.child, fiber.sibling);
  }
}

function startClose(): () => void {
  let disposed = false;
  let release: (() => void) | undefined;
  const install = (store: Store | null) => {
    if (disposed) return;
    if (store) {
      installClosePolicy()?.attachStore(store);
      const stopReopen = installReopen(store);
      const events = interceptClose(store);
      window.__paseoTabsClose.unavailable = false;
      window.__paseoTabsClose.closeCurrent = events.closeCurrent;
      window.__paseoTabsClose.closeRelative = events.closeRelative;
      document.documentElement.setAttribute("data-paseo-tabs-close", "ready");
      document.documentElement.setAttribute("data-paseo-tabs-close-version", VERSION);
      console.warn(`[paseo-tabs] close ready ${VERSION}`);
      release = () => { stopReopen(); events.dispose(); document.documentElement.removeAttribute("data-paseo-tabs-close"); document.documentElement.removeAttribute("data-paseo-tabs-close-version"); };
    }
    else {
      const degraded = interceptDegradedClose();
      window.__paseoTabsClose.unavailable = true;
      window.__paseoTabsClose.closeCurrent = degraded.closeCurrent;
      window.__paseoTabsClose.closeRelative = degraded.closeRelative;
      document.documentElement.setAttribute("data-paseo-tabs-close", "degraded");
      document.documentElement.setAttribute("data-paseo-tabs-close-version", VERSION);
      console.warn("[paseo-tabs] Layout store unavailable; using archive-confirm guard");
      release = () => { degraded.dispose(); document.documentElement.removeAttribute("data-paseo-tabs-close"); document.documentElement.removeAttribute("data-paseo-tabs-close-version"); };
    }
    connectDispatcher();
    const pendingTestId = window.__paseoTabsClose.pendingCloseTestId;
    if (pendingTestId) {
      window.__paseoTabsClose.pendingCloseTestId = null;
      document.querySelector(`[data-testid="${pendingTestId}"]`)?.click();
    }
  };
  let current: Store | null = null;
  const track = (store: Store | null) => { current = store; install(store); };
  window.__paseoTabsClose.rediscover = (closeTestId?: string) => {
    if (disposed) return;
    void discoverLayoutStore(current ?? undefined).then(store => {
      if (!store || store === current || disposed) { console.warn("[paseo-tabs] no other layout store found"); return; }
      release?.();
      track(store);
      console.warn("[paseo-tabs] layout store replaced");
      if (closeTestId) document.querySelector(`[data-testid="${closeTestId}"]`)?.click();
    }).catch(error => console.warn("[paseo-tabs] layout rediscovery failed", error));
  };
  const cached = cachedStore();
  if (cached && holdsVisibleTabs(cached)) track(cached);
  else void discoverLayoutStore().then(track).catch(error => { track(null); console.warn("[paseo-tabs] Layout discovery failed; using archive-confirm guard", error); });
  const timer = window.setInterval(connectDispatcher, 250);
  connectDispatcher();
  return () => { disposed = true; window.clearInterval(timer); release?.(); };
}

export function mountClose(api?: any): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  installClosePolicy();
  let state = window.__paseoTabsClose;
  if (!state || state.version !== VERSION) {
    state?.dispose();
    state = { version: VERSION, count: 0, apis: new Set(), agents: new Map(), pendingCloseTestId: null };
    window.__paseoTabsClose = state;
    state.closeCurrent = () => {
      if (hasCurrentNativePolicy()) return false;
      return true;
    };
    const earlyClick = (event: any) => {
      if (hasCurrentNativePolicy() || document.documentElement.hasAttribute("data-paseo-tabs-close")) return;
      const button = event.target?.closest?.(AGENT_CLOSE);
      if (!button) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.type === "click") state.pendingCloseTestId = button.getAttribute("data-testid");
    };
    for (const type of ["pointerdown", "mousedown", "click", "auxclick"]) window.addEventListener(type, earlyClick, true);
    const stop = startClose();
    state.dispose = () => {
      state.stopKeyboard?.();
      document.documentElement.removeAttribute("data-paseo-tabs-keyboard");
      for (const type of ["pointerdown", "mousedown", "click", "auxclick"]) window.removeEventListener(type, earlyClick, true);
      stop();
    };
  }
  state.resolveHost = getPaseoClient;
  if (api) state.apis.add(api);
  state.count++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (api) { state.apis.delete(api); installClosePolicy()?.cancel(); }
    if (--state.count > 0) return;
    // Keep the window guard across plugin reload and host reconnection.
    // Replacement by a newer guard disposes this instance atomically.
    state.count = 0;
  };
}
