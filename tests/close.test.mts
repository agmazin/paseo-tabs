import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { closeSelection, closeSelectionByAction, moduleCandidateIds } from "../shared/close.ts";

const tabs = ["a", "b", "c"].map(tabId => ({ tabId, target: { kind: "agent", agentId: tabId } }));

test("close selection preserves pane order and excludes the kept tab", () => {
  assert.deepEqual(closeSelection(tabs, "b", "Закрыть другие вкладки"), [tabs[0], tabs[2]]);
  assert.deepEqual(closeSelection(tabs, "b", "Закрыть вкладки слева"), [tabs[0]]);
  assert.deepEqual(closeSelection(tabs, "b", "Close tabs to the right"), [tabs[2]]);
  assert.deepEqual(closeSelection(tabs, "b", "Закрыть"), [tabs[1]]);
  assert.deepEqual(closeSelectionByAction(tabs, "b", "close-others"), [tabs[0], tabs[2]]);
  assert.deepEqual(closeSelectionByAction(tabs, "b", "close-above"), [tabs[0]]);
  assert.deepEqual(closeSelectionByAction(tabs, "b", "close-below"), [tabs[2]]);
  assert.deepEqual(closeSelectionByAction(tabs, "b", "close"), [tabs[1]]);
  assert.equal(closeSelection(tabs, "b", "Перезагрузить агента"), null);
  assert.equal(closeSelection(tabs, "missing", "Закрыть"), null);
});

test("module discovery handles array deps, object deps, method shorthand, and single-line bundles", () => {
  const arrayDeps = (id: number) => `__d(function(){ hideAgent:1; unhideAgent:1; closeTab:1; layoutByWorkspace:1 },${id},[1,2]);`;
  const objectDeps = (id: number) => `__d(function(){ hideAgent(a,b){}; unhideAgent(a,b){}; closeTab(a,b){}; layoutByWorkspace:{} },${id},{"0":46,"1":2347});`;
  assert.deepEqual(moduleCandidateIds(arrayDeps(12)), [12]);
  assert.deepEqual(moduleCandidateIds(objectDeps(454)), [454]);
  assert.deepEqual(moduleCandidateIds(`${arrayDeps(12)}${objectDeps(454)}`), [12, 454]);
  assert.deepEqual(moduleCandidateIds(arrayDeps(12).replace("unhideAgent:", "renamed:")), []);
});

function loadCloseModule() {
  const source = ts.transpileModule(readFileSync(new URL("../client/close.ts", import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} as any };
  runInNewContext(`(function(require,module,exports){${source}\n})`, { console })((id: string) => {
    if (id === "@getpaseo/plugin/client") return {};
    if (id === "./reopen" || id === "./close-policy.web") return {};
    if (id === "../shared/close") return { closeSelection, closeSelectionByAction, moduleCandidateIds };
    throw new Error(id);
  }, module, module.exports);
  return module.exports;
}

test("fallback closes archived root/child locally and cancels stale or unknown status", async () => {
  const closeMod = loadCloseModule();
  for (const parentAgentId of [undefined, "parent"]) for (const scenario of ["archived", "active", "stale", "missing", "wrong-workspace", "refresh-error"]) {
    const calls: string[] = [];
    let current: any = { id: "agent", workspaceId: scenario === "wrong-workspace" ? "other" : "workspace", parentAgentId,
      archivedAt: scenario === "archived" ? "archived" : null };
    if (scenario === "missing") current = null;
    let changed: (update: any) => void = () => {};
    const handle = { current: () => current, refresh: async () => { if (scenario === "refresh-error") throw new Error("fixture fetch failed"); },
      subscribe: (fn: any) => { changed = fn; return () => calls.push("unsubscribe"); }, archive: async () => calls.push("archive") };
    const api = { agents: { ref: (id: string) => { assert.equal(id, "agent"); return handle; } } };
    const policy = { close: () => calls.push("close"), cancel: () => calls.push("cancel"), choose: async (request: any) => {
      calls.push("choose");
      if (scenario === "stale") { current = { ...current, archivedAt: "archived" }; changed({ kind: "upsert", agent: current }); assert.equal(request.isCurrent(), false); }
      return "archive";
    } };
    await closeMod.closeAgentTab(api, { workspaceKey: "host:workspace", agentId: "agent", tabId: "tab" }, policy);
    assert.deepEqual(calls, scenario === "archived" ? ["close", "unsubscribe"] : scenario === "active" ? ["choose", "archive", "close", "unsubscribe"] :
      scenario === "stale" ? ["choose", "cancel", "unsubscribe"] : ["unsubscribe"]);
  }
});

test("closePolicy.closeAgent closes tabs across workspaces and sheets when an agent is archived externally", () => {
  const policySource = ts.transpileModule(readFileSync(new URL("../client/close-policy.web.ts", import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} as any };
  const events: string[] = [];
  const state: any = {
    hiddenAgentIdsByWorkspace: {},
    layoutByWorkspace: {
      "srv_a:wks_1": { root: { kind: "pane", pane: { tabs: [{ tabId: "dialogs-1", target: { kind: "agent", agentId: "a1" } }] } } },
      "srv_a:wks_2": { root: { kind: "pane", pane: { tabs: [{ tabId: "tab_2", target: { kind: "agent", agentId: "a2" } }] } } },
      "srv_b:wks_9": { root: { kind: "pane", pane: { tabs: [{ tabId: "tab_9", target: { kind: "agent", agentId: "a1" } }] } } },
    },
    sheetsByWorkspace: {
      "srv_a:wks_1": [{ tab: { tabId: "sheet_1", target: { kind: "agent", agentId: "a1" } } }],
    },
    unpinAgent: (k: string, id: string) => events.push(`unpin:${k}:${id}`),
    hideAgent: (k: string, id: string) => events.push(`hide:${k}:${id}`),
    closeTab: (k: string, t: string) => events.push(`close:${k}:${t}`),
  };
  const store = { getState: () => state, subscribe: () => () => {} };
  const win: any = { location: { pathname: "/h/srv_a/workspace/wks_1" }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
  const doc: any = { documentElement: { setAttribute() {} } };
  runInNewContext(`(function(require,module,exports){${policySource}\n})`, { console, window: win, document: doc })(
    () => ({}), module, module.exports,
  );
  const policy = module.exports.installClosePolicy();
  policy.attachStore(store);
  events.length = 0;
  policy.closeAgent("a1", "wks_1");
  assert.deepEqual(events, [
    "unpin:srv_a:wks_1:a1",
    "hide:srv_a:wks_1:a1",
    "close:srv_a:wks_1:dialogs-1",
    "close:srv_a:wks_1:sheet_1",
  ]);
});

test("registerOnDispatcher intercepts Paseo 0.20+ ActionRegistry ahead of native archive and passes through non-agent tabs", () => {
  const closeMod = loadCloseModule();
  const activeScopes: any[] = [];
  const scopes = {
    activate(name: string, opts: { covers?: boolean } = {}) {
      const entry = { activation: { scope: name, release: () => { const i = activeScopes.indexOf(entry); if (i >= 0) activeScopes.splice(i, 1); } }, covers: !!opts.covers };
      activeScopes.push(entry);
      return entry.activation;
    },
    depthOf(scope: any) {
      const cover = activeScopes.findLast((item: any) => item.covers);
      if (scope === null) return cover ? null : 0;
      const visible = cover ? activeScopes.slice(activeScopes.indexOf(cover)) : activeScopes;
      const idx = visible.findIndex((item: any) => item.activation === scope);
      return idx < 0 ? null : idx + 1;
    },
  };
  const handlers = new Map<string, Array<{ fn: (e: any) => any; scope: any }>>();
  const actions = {
    registerHandler(actionId: string, fn: (e: any) => any, opts: { scope?: any } = {}) {
      assert.match(actionId, /^[a-z0-9-]+\/[a-z0-9._-]+$/i);
      const entry = { fn, scope: opts.scope ?? null };
      handlers.set(actionId, [...(handlers.get(actionId) ?? []), entry]);
      return () => { handlers.set(actionId, (handlers.get(actionId) ?? []).filter(item => item !== entry)); };
    },
    dispatch(actionId: string) {
      const ranked = (handlers.get(actionId) ?? [])
        .map(entry => ({ entry, rank: scopes.depthOf(entry.scope) }))
        .filter(item => item.rank !== null)
        .sort((a, b) => (b.rank as number) - (a.rank as number));
      for (const { entry } of ranked) {
        const res = entry.fn({ actionId });
        if (!(typeof res === "object" && res !== null && "handled" in res && !res.handled)) return true;
      }
      return false;
    },
  };
  const log: string[] = [];
  // Native WorkspaceScreen registers BEFORE plugin connects, with scope: null.
  actions.registerHandler("paseo/workspace.tab.close-current", () => { log.push("native-archive-or-close"); });
  actions.registerHandler("paseo/workspace.tab.close-others", () => { log.push("native-close-others"); });

  let isAgentTab = true;
  const state: any = {
    closeCurrent: () => { if (!isAgentTab) return false; log.push("plugin-dialog-current"); return true; },
    closeRelative: (mode: string) => { if (!isAgentTab) return false; log.push(`plugin-dialog-${mode}`); return true; },
  };
  assert.equal(closeMod.registerOnDispatcher(state, { actions, scopes }), true);

  // Agent tab: plugin wins over native handler even though native registered first.
  assert.equal(actions.dispatch("paseo/workspace.tab.close-current"), true);
  assert.equal(actions.dispatch("paseo/workspace.tab.close-others"), true);
  assert.deepEqual(log, ["plugin-dialog-current", "plugin-dialog-close-others"]);

  // Terminal / File tab: plugin passes through ({ handled: false }) to native handler.
  log.length = 0;
  isAgentTab = false;
  assert.equal(actions.dispatch("paseo/workspace.tab.close-current"), true);
  assert.deepEqual(log, ["native-archive-or-close"]);

  // Cleanup restores original state cleanly.
  state.stopKeyboard();
  isAgentTab = true;
  log.length = 0;
  assert.equal(actions.dispatch("paseo/workspace.tab.close-current"), true);
  assert.deepEqual(log, ["native-archive-or-close"]);
});

test("registerOnDispatcher also supports legacy Paseo <0.20 dispatcher", () => {
  const closeMod = loadCloseModule();
  let captured: any = null;
  const legacy = {
    registerHandler(entry: any) { captured = entry; return () => { captured = null; }; },
    dispatch() {},
  };
  const state: any = { closeCurrent: () => true };
  assert.equal(closeMod.registerOnDispatcher(state, legacy), true);
  assert.deepEqual([...captured.actions], ["workspace.tab.close-current"]);
  assert.equal(captured.handle(), true);
  state.stopKeyboard();
  assert.equal(captured, null);
});
