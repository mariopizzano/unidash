import { useCallback, useEffect, useReducer } from 'react';
import {
  initialTabsState,
  loadPersistedTabs,
  savePersistedTabs,
  tabsReducer,
  type Tab,
  type TabEntry,
  type TabsNotice,
} from '../lib/tabs';

function storage(): Storage | undefined {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

export interface UseTabsResult {
  entries: TabEntry[];
  activeId: string;
  activeEntry: TabEntry;
  notice: TabsNotice | null;
  open: (tab: Tab) => void;
  activate: (id: string) => void;
  close: (id: string) => void;
  togglePin: (id: string) => void;
  closeOthers: (id: string) => void;
  closeRight: (id: string) => void;
  closeAll: () => void;
  clearNotice: () => void;
}

export function useTabs(): UseTabsResult {
  const [state, dispatch] = useReducer(tabsReducer, undefined, () =>
    initialTabsState(loadPersistedTabs(storage())),
  );

  useEffect(() => {
    savePersistedTabs(storage(), { entries: state.entries, activeId: state.activeId });
  }, [state.entries, state.activeId]);

  const open = useCallback((tab: Tab) => {
    dispatch({ type: 'open', tab, now: Date.now() });
  }, []);
  const activate = useCallback((id: string) => {
    dispatch({ type: 'activate', id, now: Date.now() });
  }, []);
  const close = useCallback((id: string) => dispatch({ type: 'close', id }), []);
  const togglePin = useCallback((id: string) => dispatch({ type: 'toggle-pin', id }), []);
  const closeOthers = useCallback((id: string) => dispatch({ type: 'close-others', id }), []);
  const closeRight = useCallback((id: string) => dispatch({ type: 'close-right', id }), []);
  const closeAll = useCallback(() => dispatch({ type: 'close-all' }), []);
  const clearNotice = useCallback(() => dispatch({ type: 'clear-notice' }), []);

  const activeEntry =
    state.entries.find((e) => e.tab.id === state.activeId) ?? state.entries[0]!;

  return {
    entries: state.entries,
    activeId: activeEntry.tab.id,
    activeEntry,
    notice: state.notice,
    open,
    activate,
    close,
    togglePin,
    closeOthers,
    closeRight,
    closeAll,
    clearNotice,
  };
}
