export interface CloseTab { tabId: string; target: { kind: string; agentId?: string } }

export function moduleCandidateIds(source: string): number[] {
  const ids = new Set<number>();
  for (const chunk of source.split("__d(")) {
    if (!/\bhideAgent\s*[:(]/.test(chunk) || !/\bunhideAgent\s*[:(]/.test(chunk) || !chunk.includes("layoutByWorkspace") || !/\bcloseTab\s*[:(]/.test(chunk)) continue;
    const match = chunk.match(/\},(\d+),(?:\[[\d,\s]*\]|\{[^{}]*\})\)/);
    if (match) ids.add(Number(match[1]));
  }
  return [...ids];
}

export function closeSelectionByAction(tabs: CloseTab[], tabId: string, action: string): CloseTab[] | null {
  const index = tabs.findIndex(tab => tab.tabId === tabId);
  if (index < 0) return null;
  if (action === "close-others") return tabs.filter(tab => tab.tabId !== tabId);
  if (action === "close-left" || action === "close-above") return tabs.slice(0, index);
  if (action === "close-right" || action === "close-below") return tabs.slice(index + 1);
  if (action === "close") return [tabs[index]];
  return null;
}

export function closeSelection(tabs: CloseTab[], tabId: string, label: string): CloseTab[] | null {
  if (/^(Close other tabs|Закрыть другие вкладки|Закрыть остальные вкладки)$/i.test(label)) return closeSelectionByAction(tabs, tabId, "close-others");
  if (/^(Close tabs to the left|Close tabs above|Закрыть вкладки слева|Закрыть вкладки выше)$/i.test(label)) return closeSelectionByAction(tabs, tabId, "close-left");
  if (/^(Close tabs to the right|Close tabs below|Закрыть вкладки справа|Закрыть вкладки ниже)$/i.test(label)) return closeSelectionByAction(tabs, tabId, "close-right");
  if (/^(Close|Close tab|Закрыть|Закрыть вкладку)$/i.test(label)) return closeSelectionByAction(tabs, tabId, "close");
  return null;
}
