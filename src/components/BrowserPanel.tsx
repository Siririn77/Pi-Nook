import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowLeft,
  IconArrowRight,
  IconArrowUpRight,
  IconDots,
  IconExternalLink,
  IconHistory,
  IconPlayerStop,
  IconPlus,
  IconReload,
  IconSearch,
  IconSend,
  IconSettings,
  IconSparkles,
  IconTrash,
  IconWorld,
  IconX,
  IconZoomIn,
  IconZoomOut,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type {
  BrowserFindResult,
  BrowserHistoryEntry,
  BrowserSettings,
  BrowserState,
  BrowserTabInfo,
  PublicSearchConfig,
  SearchQueryResult,
  SearchResultItem,
} from "../types";
import { formatTime, homeShorten } from "../lib/format";
import { isComposingEvent } from "../lib/keyboard";

const WIDTH_KEY = "pi-nook-browser-width-v1";
const MIN_WIDTH = 320;
const MAX_WIDTH = 760;

function loadBrowserWidth(): number {
  try {
    const raw = Number(window.localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= MIN_WIDTH && raw <= MAX_WIDTH) return raw;
  } catch {}
  return 460;
}

function clampWidth(value: number): number {
  const maxByWindow = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - 460));
  return Math.max(MIN_WIDTH, Math.min(maxByWindow, Math.round(value)));
}

function looksLikeBrowserUrl(value: string): boolean {
  const raw = value.trim();
  if (!raw || /\s/.test(raw)) return false;
  if (/^https?:\/\//i.test(raw)) return true;
  if (/^about:blank$/i.test(raw)) return true;
  return /^(?:localhost|\[[0-9a-f:]+\]|(?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#].*)?$/i.test(raw);
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function providerLabel(config: PublicSearchConfig | null, id: string): string {
  if (!id || id === "auto") return "Auto";
  const found = config?.providers.find((provider) => provider.id === id);
  return found?.label || id;
}

// Renderer overlays that can sit above the browser placeholder even when they
// are not part of the global modal/dialogs store (Sidebar rename/confirm,
// ConfirmDialog, extension dialogs, reader/quick-capture, local confirms).
const BLOCKING_OVERLAY_SELECTOR = [
  ".modal-overlay",
  ".popover-backdrop",
  ".permission-overlay",
  ".reader-overlay",
  ".router-confirm-overlay",
  ".plugin-confirm-overlay",
  ".routine-confirm-overlay",
  ".theme-preview-bar",
  ".media-lightbox",
  ".visual-overlay",
  '[role="dialog"][aria-modal="true"]',
  '[role="alertdialog"][aria-modal="true"]',
].join(", ");

function hasBlockingDomOverlay(): boolean {
  if (typeof document === "undefined") return false;
  for (const node of Array.from(document.querySelectorAll<HTMLElement>(BLOCKING_OVERLAY_SELECTOR))) {
    if (node.getClientRects().length > 0) return true;
  }
  return false;
}

function isThemePreviewActive(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.themePreview === "true";
}

export function BrowserPanel() {
  const setBrowserOpen = useApp((s) => s.setBrowserOpen);
  const setModal = useApp((s) => s.setModal);
  const setComposerPatch = useApp((s) => s.setComposerPatch);
  const pushToast = useApp((s) => s.pushToast);
  const modal = useApp((s) => s.modal);
  const dialogs = useApp((s) => s.dialogs);
  const ideOpen = useApp((s) => s.ideOpen);
  const [domOverlayOpen, setDomOverlayOpen] = useState<boolean>(hasBlockingDomOverlay);
  const [themePreviewOpen, setThemePreviewOpen] = useState<boolean>(isThemePreviewActive);
  const [state, setState] = useState<BrowserState | null>(null);
  const [width, setWidth] = useState(loadBrowserWidth);
  const widthRef = useRef(width);
  widthRef.current = width;
  const [address, setAddress] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<BrowserHistoryEntry[]>([]);
  const [searchVisible, setSearchVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResult, setSearchResult] = useState<SearchQueryResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchConfig, setSearchConfig] = useState<PublicSearchConfig | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findResult, setFindResult] = useState<BrowserFindResult | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const historyBlurTimerRef = useRef<number | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const bootstrappedRef = useRef(false);
  const lastAddressUrlRef = useRef("");

  const activeTab = useMemo<BrowserTabInfo | null>(() => {
    if (!state) return null;
    const activeId = state.activeTabId;
    return state.tabs.find((tab) => tab.id === activeId) || state.tabs[0] || null;
  }, [state]);
  const settings = state?.settings || null;
  const blockedByOverlay =
    Boolean(modal) || dialogs.length > 0 || ideOpen || themePreviewOpen || domOverlayOpen;
  const hasPage = Boolean(activeTab && (activeTab.loading || (activeTab.url && activeTab.url !== "about:blank")));

  const refreshSearchConfig = useCallback(() => {
    window.piDesktop.search
      .getConfig()
      .then((config) => setSearchConfig(config))
      .catch(() => {});
  }, []);

  // Subscribe to main-process browser state and bootstrap the first lazy view.
  useEffect(() => {
    let alive = true;
    const unsubscribe = window.piDesktop.browser.onState((next) => {
      if (!alive || !next) return;
      setState(next);
    });
    window.piDesktop.browser
      .state()
      .then(async (initial) => {
        if (!alive || !initial) return;
        setState(initial);
        if (initial.tabs.length === 0 && !bootstrappedRef.current) {
          bootstrappedRef.current = true;
          try {
            const created = await window.piDesktop.browser.createTab({ url: initial.settings.homepage || undefined });
            if (alive && created) {
              const next = await window.piDesktop.browser.state();
              if (alive && next) setState(next);
            }
          } catch (error) {
            if (alive) setErrorText(error instanceof Error ? error.message : String(error));
          }
        }
      })
      .catch((error) => {
        if (alive) setErrorText(error instanceof Error ? error.message : String(error));
      });
    refreshSearchConfig();
    return () => {
      alive = false;
      try {
        unsubscribe();
      } catch {}
    };
  }, [refreshSearchConfig]);

  useEffect(
    () => () => {
      if (historyBlurTimerRef.current !== null) {
        window.clearTimeout(historyBlurTimerRef.current);
        historyBlurTimerRef.current = null;
      }
      try {
        void window.piDesktop.browser.setBounds(null);
      } catch {}
    },
    [],
  );

  // Observe DOM overlays and theme preview so local dialogs (Sidebar /
  // ConfirmDialog / extension dialogs) hide the native WebContentsView too.
  // The observers live only while BrowserPanel is mounted; updates are
  // coalesced to one rAF and state changes only when a boolean flips.
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    let frame = 0;
    const sync = () => {
      frame = 0;
      const nextOverlay = hasBlockingDomOverlay();
      const nextPreview = isThemePreviewActive();
      setDomOverlayOpen((prev) => (prev === nextOverlay ? prev : nextOverlay));
      setThemePreviewOpen((prev) => (prev === nextPreview ? prev : nextPreview));
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(sync);
    };
    const bodyObserver = new MutationObserver(schedule);
    bodyObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "hidden", "aria-hidden", "open", "data-permission-overlay"],
    });
    const rootObserver = new MutationObserver(schedule);
    rootObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme-preview"],
    });
    sync();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      bodyObserver.disconnect();
      rootObserver.disconnect();
    };
  }, []);

  // Sync omnibox with the active tab URL.
  useEffect(() => {
    if (!activeTab) {
      lastAddressUrlRef.current = "";
      setAddress("");
      return;
    }
    if (searchVisible) return;
    const nextUrl = activeTab.url && activeTab.url !== "about:blank" ? activeTab.url : "";
    if (lastAddressUrlRef.current === nextUrl) return;
    lastAddressUrlRef.current = nextUrl;
    if (document.activeElement !== addressRef.current || !nextUrl) {
      setAddress(nextUrl);
    }
  }, [activeTab?.id, activeTab?.url, searchVisible]);

  // Feed the WebContentsView placeholder rect to main (and hide it under modals/search).
  useEffect(() => {
    const send = () => {
      const el = viewportRef.current;
      if (!el || !window.piDesktop?.browser) return;
      const rect = el.getBoundingClientRect();
      const visible = !blockedByOverlay && !searchVisible && Boolean(hasPage) && rect.width > 1 && rect.height > 1;
      void window.piDesktop.browser.setBounds({
        visible,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      });
    };
    send();
    const observer = new ResizeObserver(send);
    if (viewportRef.current) observer.observe(viewportRef.current);
    window.addEventListener("resize", send);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", send);
    };
  }, [blockedByOverlay, searchVisible, hasPage, activeTab?.id, width]);

  // Close panels/popovers on outside click / Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (menuOpen) {
        event.stopPropagation();
        setMenuOpen(false);
      } else if (historyOpen) {
        event.stopPropagation();
        setHistoryOpen(false);
      } else if (findOpen) {
        event.stopPropagation();
        closeFind();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [menuOpen, historyOpen, findOpen]);

  const loadHistory = useCallback(async (query: string) => {
    try {
      const items = await window.piDesktop.browser.history({ query, limit: 8 });
      setHistoryItems(Array.isArray(items) ? items : []);
    } catch {
      setHistoryItems([]);
    }
  }, []);

  const navigateTo = useCallback(
    async (raw: string) => {
      const value = raw.trim();
      if (!value) return;
      setErrorText(null);
      setHistoryOpen(false);
      setSearchVisible(false);
      setMenuOpen(false);
      try {
        if (!activeTab) {
          await window.piDesktop.browser.createTab({ url: value, activate: true });
        } else {
          await window.piDesktop.browser.navigate({ tabId: activeTab.id, url: value });
        }
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : String(error));
      }
    },
    [activeTab],
  );

  const runSearch = useCallback(
    async (raw: string) => {
      const query = raw.trim();
      if (!query) return;
      setHistoryOpen(false);
      setMenuOpen(false);
      setSearchVisible(true);
      setSearchQuery(query);
      setSearching(true);
      setSearchResult(null);
      setErrorText(null);
      const providerSetting = settings?.searchProvider || "auto";
      try {
        const result = await window.piDesktop.search.query({
          query,
          provider: providerSetting !== "auto" ? providerSetting : null,
          limit: 8,
        });
        setSearchResult(result);
      } catch (error) {
        setSearchResult({
          ok: false,
          query,
          provider: "",
          results: [],
          attempts: [],
          cached: false,
          tookMs: 0,
          errors: [error instanceof Error ? error.message : String(error)],
        });
      } finally {
        setSearching(false);
      }
    },
    [settings?.searchProvider],
  );

  const submitAddress = useCallback(
    (raw?: string) => {
      const value = (raw ?? address).trim();
      if (!value) return;
      if (searchVisible) {
        if (looksLikeBrowserUrl(value)) void navigateTo(value);
        else void runSearch(value);
        return;
      }
      if (looksLikeBrowserUrl(value)) void navigateTo(value);
      else void runSearch(value);
    },
    [address, searchVisible, navigateTo, runSearch],
  );

  const closeSearch = useCallback(() => {
    setSearchVisible(false);
    setSearchResult(null);
    setSearchQuery("");
    const nextUrl = activeTab?.url && activeTab.url !== "about:blank" ? activeTab.url : "";
    setAddress(nextUrl);
  }, [activeTab?.url]);

  const openSearchResult = useCallback(
    async (result: SearchResultItem, mode: "current" | "tab") => {
      setSearchVisible(false);
      setSearchResult(null);
      setAddress(result.url);
      try {
        if (mode === "tab" || !activeTab) {
          await window.piDesktop.browser.openUrl({ url: result.url, newTab: true });
        } else {
          await window.piDesktop.browser.navigate({ tabId: activeTab.id, url: result.url });
        }
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : String(error));
      }
    },
    [activeTab],
  );

  const askAgentAboutResult = useCallback(
    (result: SearchResultItem) => {
      const prompt = `Open ${result.url} and summarize the key points relevant to: ${searchQuery}`;
      setComposerPatch(prompt);
      pushToast("Added to composer", "info");
    },
    [searchQuery, setComposerPatch, pushToast],
  );

  const newTab = useCallback(async (url?: string) => {
    try {
      setSearchVisible(false);
      await window.piDesktop.browser.createTab({ url, activate: true });
      setAddress(url || "");
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const closeTab = useCallback(
    async (tabId: string) => {
      try {
        await window.piDesktop.browser.closeTab(tabId);
        const next = await window.piDesktop.browser.state();
        if (next) setState(next);
      } catch {}
    },
    [],
  );

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindQuery("");
    setFindResult(null);
    try {
      void window.piDesktop.browser.stopFind(activeTab?.id ?? null);
    } catch {}
  }, [activeTab?.id]);

  const runFind = useCallback(
    async (text: string, forward = true, findNext = false) => {
      if (!activeTab) return;
      if (!text.trim()) {
        setFindResult(null);
        try {
          await window.piDesktop.browser.stopFind(activeTab.id);
        } catch {}
        return;
      }
      try {
        const result = await window.piDesktop.browser.find({ tabId: activeTab.id, text, forward, findNext });
        setFindResult(result);
      } catch {}
    },
    [activeTab],
  );

  const openFind = useCallback(() => {
    setFindOpen(true);
    setMenuOpen(false);
    setTimeout(() => findInputRef.current?.focus(), 30);
  }, []);

  const resizeStart = (event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = widthRef.current;
    const onMove = (moveEvent: MouseEvent) => {
      const next = clampWidth(startWidth + (startX - moveEvent.clientX));
      widthRef.current = next;
      setWidth(next);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.classList.remove("is-resizing-browser");
      try {
        window.localStorage.setItem(WIDTH_KEY, String(widthRef.current));
      } catch {}
    };
    document.body.classList.add("is-resizing-browser");
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  const changeZoom = useCallback(
    async (delta: number | "reset") => {
      if (!activeTab) return;
      const current = activeTab.zoom || 1;
      const factor = delta === "reset" ? 1 : Math.max(0.5, Math.min(3, current + delta));
      try {
        await window.piDesktop.browser.zoom({ tabId: activeTab.id, factor });
      } catch {}
    },
    [activeTab],
  );

  const addressIsUrl = looksLikeBrowserUrl(address);
  const providerSetting = settings?.searchProvider || "auto";
  const providerText = searching ? "Searching…" : searchResult?.provider ? providerLabel(searchConfig, searchResult.provider) : providerLabel(searchConfig, providerSetting);

  return (
    <aside className="browser-panel" style={{ width: `${width}px` }} aria-label="Browser">
      <div className="browser-resize-handle" onMouseDown={resizeStart} title="Resize browser panel" />
      <div className="browser-tabs-row">
        <div className="browser-tabs-strip">
          {(state?.tabs || []).map((tab) => (
            <div key={tab.id} className={`browser-tab ${tab.id === state?.activeTabId ? "is-active" : ""}`}>
              <button
                type="button"
                className="browser-tab-main"
                onClick={() => {
                  setSearchVisible(false);
                  void window.piDesktop.browser.activateTab(tab.id).then((next) => {
                    if (next) setState((prev) => (prev ? { ...prev, activeTabId: next.id } : prev));
                  });
                }}
                title={`${tab.title || "New tab"} — ${tab.url || "about:blank"}`}
              >
                <span className="browser-tab-title">{tab.title || "New tab"}</span>
                {tab.loading && <span className="browser-tab-spinner" aria-label="Loading" />}
              </button>
              <button
                type="button"
                className="browser-tab-close"
                title="Close tab"
                aria-label={`Close ${tab.title || "tab"}`}
                onClick={() => void closeTab(tab.id)}
              >
                <IconX size={11} />
              </button>
            </div>
          ))}
          <button type="button" className="browser-new-tab" title="New tab" aria-label="New browser tab" onClick={() => void newTab()}>
            <IconPlus size={14} />
          </button>
        </div>
        <button type="button" className="browser-hide-btn" title="Hide browser" aria-label="Hide browser panel" onClick={() => setBrowserOpen(false)}>
          <IconX size={15} />
        </button>
      </div>

      <div className="browser-toolbar">
        <button
          type="button"
          className="icon-btn browser-nav-btn"
          disabled={!activeTab?.canGoBack}
          title="Back"
          aria-label="Back"
          onClick={() => void window.piDesktop.browser.goBack(activeTab?.id ?? null).catch(() => {})}
        >
          <IconArrowLeft size={16} />
        </button>
        <button
          type="button"
          className="icon-btn browser-nav-btn"
          disabled={!activeTab?.canGoForward}
          title="Forward"
          aria-label="Forward"
          onClick={() => void window.piDesktop.browser.goForward(activeTab?.id ?? null).catch(() => {})}
        >
          <IconArrowRight size={16} />
        </button>
        <button
          type="button"
          className="icon-btn browser-nav-btn"
          title={activeTab?.loading ? "Stop" : "Reload"}
          aria-label={activeTab?.loading ? "Stop loading" : "Reload page"}
          onClick={() => {
            if (!activeTab) return;
            if (activeTab.loading) void window.piDesktop.browser.stop(activeTab.id).catch(() => {});
            else void window.piDesktop.browser.reload(activeTab.id).catch(() => {});
          }}
        >
          {activeTab?.loading ? <IconPlayerStop size={15} /> : <IconReload size={15} />}
        </button>
        <div className={`browser-omnibox ${searchVisible ? "is-search" : ""}`}>
          <IconSearch size={14} className="browser-omnibox-icon" />
          <input
            ref={addressRef}
            className="browser-omnibox-input"
            value={address}
            placeholder="Search the web or enter a URL"
            spellCheck={false}
            aria-label="Browser address or search"
            onChange={(event) => {
              const value = event.target.value;
              setAddress(value);
              setHistoryOpen(true);
              void loadHistory(value);
            }}
            onFocus={() => {
              if (historyBlurTimerRef.current !== null) {
                window.clearTimeout(historyBlurTimerRef.current);
                historyBlurTimerRef.current = null;
              }
              setHistoryOpen(true);
              void loadHistory(address);
              addressRef.current?.select();
            }}
            onBlur={() => {
              if (historyBlurTimerRef.current !== null) {
                window.clearTimeout(historyBlurTimerRef.current);
              }
              historyBlurTimerRef.current = window.setTimeout(() => {
                historyBlurTimerRef.current = null;
                if (document.activeElement !== addressRef.current) setHistoryOpen(false);
              }, 160);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                if (isComposingEvent(event)) return;
                event.preventDefault();
                submitAddress();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setHistoryOpen(false);
                addressRef.current?.blur();
              }
            }}
          />
          <span className="browser-omnibox-hint" title={addressIsUrl ? "Open URL" : `Search via ${providerText}`}>
            {addressIsUrl ? <IconArrowRight size={13} /> : searchConfig?.providers.find((p) => p.id === providerSetting)?.label || "Search"}
          </span>
          {historyOpen && historyItems.length > 0 && !searchVisible && (
            <div className="browser-history-menu" role="listbox" aria-label="History suggestions">
              {historyItems.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="browser-history-item"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    setHistoryOpen(false);
                    setAddress(entry.url);
                    void navigateTo(entry.url);
                  }}
                >
                  <IconHistory size={13} />
                  <span className="browser-history-text">
                    <span className="browser-history-title">{entry.title || entry.url}</span>
                    <span className="browser-history-domain">{entry.domain || domainOf(entry.url)}</span>
                  </span>
                  <span className="browser-history-time">{formatTime(entry.visitedAt)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          className={`icon-btn browser-nav-btn ${findOpen ? "is-active" : ""}`}
          title="Find in page"
          aria-label="Find in page"
          onClick={() => (findOpen ? closeFind() : openFind())}
        >
          <IconSearch size={15} />
        </button>
        <div className="browser-menu-wrap" ref={menuRef}>
          <button
            type="button"
            className="icon-btn browser-nav-btn"
            title="Browser menu"
            aria-label="Browser menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((value) => !value)}
          >
            <IconDots size={16} />
          </button>
          {menuOpen && (
            <div className="dropdown-menu browser-menu" role="menu">
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setModal({ kind: "settings" });
                }}
              >
                <IconSettings size={14} /> Search &amp; browser settings
              </button>
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  addressRef.current?.focus();
                  setHistoryOpen(true);
                  void loadHistory("");
                }}
              >
                <IconHistory size={14} /> History
              </button>
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void window.piDesktop.browser.clearHistory().then(() => {
                    setHistoryItems([]);
                    pushToast("Browser history cleared", "info");
                  });
                }}
              >
                <IconTrash size={14} /> Clear history
              </button>
              <div className="popover-divider" />
              <button type="button" className="menu-item" role="menuitem" onClick={() => void changeZoom(0.1)}>
                <IconZoomIn size={14} /> Zoom in
                <span className="menu-shortcut">{Math.round((activeTab?.zoom || 1) * 100)}%</span>
              </button>
              <button type="button" className="menu-item" role="menuitem" onClick={() => void changeZoom(-0.1)}>
                <IconZoomOut size={14} /> Zoom out
              </button>
              <button type="button" className="menu-item" role="menuitem" onClick={() => void changeZoom("reset")}>
                <IconReload size={14} /> Reset zoom
              </button>
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  if (settings?.homepage) void navigateTo(settings.homepage);
                  else addressRef.current?.focus();
                }}
              >
                <IconWorld size={14} /> Home
              </button>
              <div className="popover-divider" />
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setBrowserOpen(false);
                }}
              >
                <IconX size={14} /> Close browser
              </button>
            </div>
          )}
        </div>
      </div>

      {findOpen && (
        <div className="browser-find-bar">
          <IconSearch size={13} />
          <input
            ref={findInputRef}
            value={findQuery}
            placeholder="Find in page…"
            spellCheck={false}
            aria-label="Find in page"
            onChange={(event) => {
              const value = event.target.value;
              setFindQuery(value);
              void runFind(value, true, false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                if (isComposingEvent(event)) return;
                event.preventDefault();
                void runFind(findQuery, !event.shiftKey, true);
              } else if (event.key === "Escape") {
                event.preventDefault();
                closeFind();
              }
            }}
          />
          <span className="browser-find-count">
            {findResult && findQuery ? (findResult.matches > 0 ? `${findResult.activeMatch || 1}/${findResult.matches}` : "0") : ""}
          </span>
          <button type="button" className="icon-btn" title="Previous match" onClick={() => void runFind(findQuery, false, true)}>
            <IconArrowLeft size={13} />
          </button>
          <button type="button" className="icon-btn" title="Next match" onClick={() => void runFind(findQuery, true, true)}>
            <IconArrowRight size={13} />
          </button>
          <button type="button" className="icon-btn" title="Close find" aria-label="Close find" onClick={closeFind}>
            <IconX size={13} />
          </button>
        </div>
      )}

      {(errorText || activeTab?.error) && (
        <div className="browser-error-banner">
          <span>{errorText || activeTab?.error}</span>
          <button type="button" className="icon-btn" aria-label="Dismiss browser error" onClick={() => setErrorText(null)}>
            <IconX size={13} />
          </button>
        </div>
      )}

      <div className="browser-stage">
        <div ref={viewportRef} className={`browser-viewport ${searchVisible ? "is-hidden" : ""}`}>
          {!hasPage && !searchVisible && (
            <div className="browser-empty">
              <div className="browser-empty-mark">
                <IconWorld size={26} />
              </div>
              <div className="browser-empty-title">A quiet window to the web</div>
              <div className="browser-empty-sub">
                Enter a URL to open a page, or type a query to run Nocturne Search across your configured providers.
              </div>
              <div className="browser-empty-chips">
                {(searchConfig?.providers || [])
                  .filter((provider) => provider.configured && provider.enabled)
                  .slice(0, 4)
                  .map((provider) => (
                    <span key={provider.id} className="browser-provider-chip">
                      {provider.label}
                    </span>
                  ))}
                {(!searchConfig || searchConfig.providers.filter((provider) => provider.configured && provider.enabled).length === 0) && (
                  <span className="browser-provider-chip">DuckDuckGo fallback</span>
                )}
              </div>
              <div className="browser-empty-hint">
                Ctrl/Cmd+Shift+B toggles the browser · keys stay masked in Settings
              </div>
            </div>
          )}
        </div>

        {searchVisible && (
          <div className="browser-search-screen">
            <div className="browser-search-head">
              <button type="button" className="icon-btn" onClick={closeSearch} title="Back to page" aria-label="Back to page">
                <IconArrowLeft size={16} />
              </button>
              <div className="browser-search-heading">
                <div className="browser-search-title">
                  <IconSparkles size={14} /> Nocturne Search
                </div>
                <div className="browser-search-query">“{searchQuery}”</div>
              </div>
              <span className="browser-search-provider">{providerText}</span>
            </div>

            {searching && (
              <div className="browser-search-loading">
                <span className="browser-search-pulse" />
                Searching the web…
              </div>
            )}

            {!searching && searchResult && !searchResult.ok && (
              <div className="browser-search-empty">
                <div className="browser-search-empty-title">No results</div>
                <div className="browser-search-empty-sub">
                  {searchResult.errors?.length
                    ? searchResult.errors.slice(0, 4).join(" · ")
                    : "Configure a search provider in Settings → Search & Browser, or try a different query."}
                </div>
                {searchResult.attempts?.length > 0 && (
                  <div className="browser-search-attempts">
                    {searchResult.attempts.map((attempt) => (
                      <span key={attempt.provider} className={`browser-search-attempt ${attempt.ok ? "is-ok" : ""}`}>
                        {attempt.provider}: {attempt.ok ? `${attempt.count} results` : attempt.skipped ? "not configured" : attempt.error || "failed"}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {!searching && searchResult?.ok && (
              <div className="browser-search-results">
                <div className="browser-search-meta">
                  {searchResult.results.length} result{searchResult.results.length === 1 ? "" : "s"} · {searchResult.cached ? "cached" : `${searchResult.tookMs}ms`}
                </div>
                {searchResult.results.map((result) => (
                  <article key={result.url} className="browser-result-card">
                    <div className="browser-result-head">
                      <span className="browser-result-favicon" aria-hidden="true">
                        {(result.domain || domainOf(result.url) || "?").slice(0, 1).toUpperCase()}
                      </span>
                      <div className="browser-result-text">
                        <button
                          type="button"
                          className="browser-result-title"
                          onClick={() => void openSearchResult(result, "current")}
                          title={result.url}
                        >
                          {result.title}
                        </button>
                        <div className="browser-result-domain">{result.domain || domainOf(result.url)}</div>
                      </div>
                    </div>
                    <div className="browser-result-snippet">{result.snippet || "No snippet available."}</div>
                    <div className="browser-result-actions">
                      <button type="button" className="browser-result-btn is-primary" onClick={() => void openSearchResult(result, "current")}>
                        <IconExternalLink size={13} /> Open
                      </button>
                      <button type="button" className="browser-result-btn" onClick={() => void openSearchResult(result, "tab")}>
                        <IconArrowUpRight size={13} /> Open in tab
                      </button>
                      <button type="button" className="browser-result-btn" onClick={() => askAgentAboutResult(result)}>
                        <IconSend size={13} /> Ask agent
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
