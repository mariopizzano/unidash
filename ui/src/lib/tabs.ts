export type DcSub = 'summary' | 'coverage' | 'retention' | 'jobs' | 'sources' | 'audit';
export type NodeSub =
  | 'summary'
  | 'guests'
  | 'storage'
  | 'tasks'
  | 'create'
  | 'create-vm'
  | 'restore';

export type Tab =
  | { id: string; kind: 'dc'; sub: DcSub }
  | { id: string; kind: 'node'; sourceId: string; sub: NodeSub }
  | { id: string; kind: 'guest'; uid: string }
  | { id: string; kind: 'container'; uid: string }
  | { id: string; kind: 'npm' }
  | { id: string; kind: 'pbs-store'; sourceId: string; store: string }
  | { id: string; kind: 'plugins' }
  | { id: string; kind: 'plugin'; pluginId: string; tabId: string };

export interface TabEntry {
  tab: Tab;
  pinned: boolean;
  lastUsed: number;
}

export const MAX_OPEN_TABS = 10;
export const DEFAULT_TAB: Tab = { id: 'dc:summary', kind: 'dc', sub: 'summary' };
export const TABS_STORAGE_KEY = 'unidash.tabs.v1';

const DC_SUBS: readonly string[] = ['summary', 'coverage', 'retention', 'jobs', 'sources', 'audit'];
const NODE_SUBS: readonly string[] = [
  'summary',
  'guests',
  'storage',
  'tasks',
  'create',
  'create-vm',
  'restore',
];

export function isValidTab(value: unknown): value is Tab {
  if (typeof value !== 'object' || value === null) return false;
  const t = value as Record<string, unknown>;
  if (typeof t.id !== 'string' || t.id.length === 0) return false;
  if (t.kind === 'dc') return typeof t.sub === 'string' && DC_SUBS.includes(t.sub);
  if (t.kind === 'node') {
    return (
      typeof t.sourceId === 'string' &&
      t.sourceId.length > 0 &&
      typeof t.sub === 'string' &&
      NODE_SUBS.includes(t.sub)
    );
  }
  if (t.kind === 'guest' || t.kind === 'container') {
    return typeof t.uid === 'string' && t.uid.length > 0;
  }
  if (t.kind === 'npm' || t.kind === 'plugins') return true;
  if (t.kind === 'plugin') {
    return (
      typeof t.pluginId === 'string' &&
      t.pluginId.length > 0 &&
      typeof t.tabId === 'string' &&
      t.tabId.length > 0
    );
  }
  if (t.kind === 'pbs-store') {
    return (
      typeof t.sourceId === 'string' &&
      t.sourceId.length > 0 &&
      typeof t.store === 'string' &&
      t.store.length > 0
    );
  }
  return false;
}

function isValidEntry(value: unknown): value is TabEntry {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Record<string, unknown>;
  return (
    isValidTab(e.tab) &&
    typeof e.pinned === 'boolean' &&
    typeof e.lastUsed === 'number' &&
    Number.isFinite(e.lastUsed)
  );
}

export interface StoredTabs {
  entries: TabEntry[];
  activeId: string;
}

export function loadPersistedTabs(storage: Storage | undefined): StoredTabs | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(TABS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!Array.isArray(parsed.entries)) return null;
    const seen = new Set<string>();
    const entries: TabEntry[] = [];
    for (const item of parsed.entries) {
      if (!isValidEntry(item)) continue;
      if (seen.has(item.tab.id)) continue;
      seen.add(item.tab.id);
      entries.push(item);
      if (entries.length >= MAX_OPEN_TABS) break;
    }
    if (entries.length === 0) return null;
    if (!entries.some((e) => e.pinned)) entries[0]!.pinned = true;
    const activeId =
      typeof parsed.activeId === 'string' && entries.some((e) => e.tab.id === parsed.activeId)
        ? parsed.activeId
        : entries[0]!.tab.id;
    return { entries, activeId };
  } catch {
    return null;
  }
}

export function savePersistedTabs(storage: Storage | undefined, state: StoredTabs): void {
  if (!storage) return;
  try {
    storage.setItem(TABS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage can be unavailable in private mode; tabs still work in memory
  }
}

export function clearPersistedTabs(storage: Storage | undefined = safeSessionStorage()): void {
  try {
    storage?.removeItem(TABS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function safeSessionStorage(): Storage | undefined {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

export type TabsNotice =
  | { type: 'evicted'; tab: Tab }
  | { type: 'blocked' };

export interface TabsState {
  entries: TabEntry[];
  activeId: string;
  notice: TabsNotice | null;
}

export type TabsAction =
  | { type: 'open'; tab: Tab; now: number }
  | { type: 'activate'; id: string; now: number }
  | { type: 'close'; id: string }
  | { type: 'toggle-pin'; id: string }
  | { type: 'close-others'; id: string }
  | { type: 'close-right'; id: string }
  | { type: 'close-all' }
  | { type: 'clear-notice' };

export function initialTabsState(saved?: StoredTabs | null): TabsState {
  if (saved && saved.entries.length > 0) {
    return {
      entries: saved.entries,
      activeId: saved.activeId,
      notice: null,
    };
  }
  return {
    entries: [{ tab: DEFAULT_TAB, pinned: true, lastUsed: 0 }],
    activeId: DEFAULT_TAB.id,
    notice: null,
  };
}

function ensureBaseTab(entries: TabEntry[]): TabEntry[] {
  if (entries.length > 0) return entries;
  return [{ tab: DEFAULT_TAB, pinned: true, lastUsed: 0 }];
}

function fallbackActive(entries: TabEntry[], previousIndex: number): string {
  const fallback = entries[Math.min(Math.max(previousIndex, 0), entries.length - 1)] ?? entries[0];
  return fallback ? fallback.tab.id : DEFAULT_TAB.id;
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    case 'open': {
      const existing = state.entries.find((e) => e.tab.id === action.tab.id);
      if (existing) {
        return {
          ...state,
          activeId: existing.tab.id,
          notice: null,
          entries: state.entries.map((e) =>
            e.tab.id === existing.tab.id ? { ...e, lastUsed: action.now } : e,
          ),
        };
      }

      let entries = [...state.entries];
      let evicted: Tab | null = null;

      if (entries.length >= MAX_OPEN_TABS) {
        const candidates = entries
          .filter((e) => !e.pinned && e.tab.id !== state.activeId)
          .sort((a, b) => a.lastUsed - b.lastUsed);
        const victim = candidates[0];
        if (!victim) {
          return { ...state, notice: { type: 'blocked' } };
        }
        entries = entries.filter((e) => e.tab.id !== victim.tab.id);
        evicted = victim.tab;
      }

      const nextEntry: TabEntry = { tab: action.tab, pinned: false, lastUsed: action.now };
      entries.push(nextEntry);
      return {
        entries,
        activeId: action.tab.id,
        notice: evicted ? { type: 'evicted', tab: evicted } : null,
      };
    }

    case 'activate': {
      if (!state.entries.some((e) => e.tab.id === action.id)) return state;
      return {
        ...state,
        activeId: action.id,
        entries: state.entries.map((e) =>
          e.tab.id === action.id ? { ...e, lastUsed: action.now } : e,
        ),
      };
    }

    case 'close': {
      const index = state.entries.findIndex((e) => e.tab.id === action.id);
      if (index < 0) return state;
      const target = state.entries[index]!;
      if (target.pinned) return state;
      if (state.entries.length <= 1) return state;
      const entries = state.entries.filter((e) => e.tab.id !== action.id);
      return {
        ...state,
        entries,
        activeId: state.activeId === action.id ? fallbackActive(entries, index) : state.activeId,
      };
    }

    case 'toggle-pin': {
      return {
        ...state,
        entries: state.entries.map((e) =>
          e.tab.id === action.id ? { ...e, pinned: !e.pinned } : e,
        ),
      };
    }

    case 'close-others': {
      const kept = state.entries.filter((e) => e.pinned || e.tab.id === action.id);
      const entries = ensureBaseTab(kept);
      return {
        ...state,
        entries,
        activeId: entries.some((e) => e.tab.id === state.activeId)
          ? state.activeId
          : action.id,
      };
    }

    case 'close-right': {
      const index = state.entries.findIndex((e) => e.tab.id === action.id);
      if (index < 0) return state;
      const entries = state.entries.filter((e, i) => i <= index || e.pinned);
      return {
        ...state,
        entries,
        activeId: entries.some((e) => e.tab.id === state.activeId)
          ? state.activeId
          : action.id,
      };
    }

    case 'close-all': {
      const pinned = state.entries.filter((e) => e.pinned);
      const entries = ensureBaseTab(
        pinned.length > 0 ? pinned : [{ tab: DEFAULT_TAB, pinned: true, lastUsed: 0 }],
      );
      return {
        ...state,
        entries,
        activeId: entries.some((e) => e.tab.id === state.activeId)
          ? state.activeId
          : entries[0]!.tab.id,
      };
    }

    case 'clear-notice':
      return state.notice ? { ...state, notice: null } : state;

    default:
      return state;
  }
}
