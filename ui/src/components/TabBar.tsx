import { useEffect, useRef, useState } from 'react';
import { MAX_OPEN_TABS, type Tab, type TabEntry } from '../lib/tabs';

function PinIcon({ filled = false }: { filled?: boolean }): JSX.Element {
  return (
    <svg
      className="ud-pin-icon"
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1 1 1 0 0 0-1-1H8a1 1 0 0 0-1 1 1 1 0 0 0 1 1 1 1 0 0 1 1 1z" />
    </svg>
  );
}

export function TabBar({
  entries,
  activeId,
  titleFor,
  onActivate,
  onClose,
  onTogglePin,
  onCloseOthers,
  onCloseRight,
  onCloseAll,
}: {
  entries: TabEntry[];
  activeId: string;
  titleFor: (tab: Tab) => string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onTogglePin: (id: string) => void;
  onCloseOthers: (id: string) => void;
  onCloseRight: (id: string) => void;
  onCloseAll: () => void;
}): JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeId, entries.length]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const activeEntry = entries.find((e) => e.tab.id === activeId) ?? entries[0];

  return (
    <div className="ud-tabbar">
      <div className="ud-tabbar-scroll" role="tablist" aria-label="Workspace tabs" ref={scrollRef}>
        {entries.map((entry) => {
          const { tab, pinned } = entry;
          const active = tab.id === activeId;
          const title = titleFor(tab);
          return (
            <div
              key={tab.id}
              ref={active ? activeTabRef : undefined}
              className={`ud-tab${active ? ' is-active' : ''}${pinned ? ' is-pinned' : ''}`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="ud-tab-label"
                title={title}
                onClick={() => onActivate(tab.id)}
                onAuxClick={(event) => {
                  if (event.button === 1 && !pinned) onClose(tab.id);
                }}
              >
                {pinned ? (
                  <span className="ud-tab-pin-indicator" aria-hidden="true">
                    <PinIcon filled />
                  </span>
                ) : null}
                <span className="ud-tab-title">{title}</span>
              </button>
              <button
                type="button"
                className={`ud-tab-icon-btn ud-tab-pin-btn${pinned ? ' is-pinned' : ''}`}
                aria-label={pinned ? `Unpin ${title}` : `Pin ${title}`}
                aria-pressed={pinned}
                title={pinned ? 'Unpin tab (protected from closing)' : 'Pin tab (protect from closing)'}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePin(tab.id);
                }}
              >
                <PinIcon filled={pinned} />
              </button>
              {!pinned && entries.length > 1 ? (
                <button
                  type="button"
                  className="ud-tab-icon-btn ud-tab-close"
                  aria-label={`Close ${title}`}
                  title="Close tab"
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(tab.id);
                  }}
                >
                  ×
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="ud-tabbar-actions" ref={menuRef}>
        <button
          type="button"
          className="ud-tabbar-menu-btn"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="All open tabs and bulk actions"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span className="ud-tabbar-menu-label">Tabs</span>
          <span className="ud-tabbar-count">
            {entries.length}/{MAX_OPEN_TABS}
          </span>
          <span aria-hidden="true" className={`ud-caret${menuOpen ? ' is-open' : ''}`}>
            ▾
          </span>
        </button>

        {menuOpen ? (
          <div className="ud-tabbar-menu" role="menu" aria-label="Open tabs">
            <div className="ud-tabbar-menu-head">
              Open tabs
              <span>
                {entries.length} of {MAX_OPEN_TABS} · oldest unpinned tab closes automatically
              </span>
            </div>
            <div className="ud-tabbar-menu-list">
              {entries.map((entry) => {
                const title = titleFor(entry.tab);
                const active = entry.tab.id === activeId;
                return (
                  <div
                    key={entry.tab.id}
                    className={`ud-tabbar-menu-item${active ? ' is-active' : ''}`}
                    role="menuitem"
                  >
                    <button
                      type="button"
                      className="ud-tabbar-menu-main"
                      onClick={() => {
                        onActivate(entry.tab.id);
                        setMenuOpen(false);
                      }}
                    >
                      <span className="ud-tabbar-menu-title">{title}</span>
                      {active ? <span className="ud-tabbar-menu-active">active</span> : null}
                    </button>
                    <button
                      type="button"
                      className={`ud-tab-icon-btn${entry.pinned ? ' is-pinned' : ''}`}
                      aria-label={entry.pinned ? `Unpin ${title}` : `Pin ${title}`}
                      title={entry.pinned ? 'Unpin' : 'Pin'}
                      onClick={() => onTogglePin(entry.tab.id)}
                    >
                      <PinIcon filled={entry.pinned} />
                    </button>
                    {!entry.pinned && entries.length > 1 ? (
                      <button
                        type="button"
                        className="ud-tab-icon-btn"
                        aria-label={`Close ${title}`}
                        title="Close"
                        onClick={() => onClose(entry.tab.id)}
                      >
                        ×
                      </button>
                    ) : (
                      <span className="ud-tabbar-menu-spacer" aria-hidden="true" />
                    )}
                  </div>
                );
              })}
            </div>
            <div className="ud-tabbar-menu-foot">
              <button
                type="button"
                onClick={() => {
                  onCloseOthers(activeEntry?.tab.id ?? activeId);
                  setMenuOpen(false);
                }}
              >
                Close others
              </button>
              <button
                type="button"
                onClick={() => {
                  onCloseRight(activeEntry?.tab.id ?? activeId);
                  setMenuOpen(false);
                }}
              >
                Close to the right
              </button>
              <button
                type="button"
                className="is-danger"
                onClick={() => {
                  onCloseAll();
                  setMenuOpen(false);
                }}
              >
                Close all
              </button>
            </div>
            <p className="ud-tabbar-menu-note">
              Close others / to the right / all keep pinned tabs open.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
