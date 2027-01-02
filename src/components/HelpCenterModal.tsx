import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconAccessible,
  IconAdjustments,
  IconArrowLeft,
  IconBell,
  IconBolt,
  IconBook,
  IconCamera,
  IconChartBar,
  IconClock,
  IconCode,
  IconCommand,
  IconCompass,
  IconCpu,
  IconExternalLink,
  IconFolder,
  IconGitBranch,
  IconHelp,
  IconKey,
  IconKeyboard,
  IconLanguage,
  IconMap,
  IconPalette,
  IconPlug,
  IconPuzzle,
  IconRadio,
  IconRobot,
  IconRoute,
  IconSearch,
  IconSettings,
  IconShield,
  IconShieldLock,
  IconSparkles,
  IconStethoscope,
  IconTarget,
  IconUser,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import { EmptyState, SearchInput } from "./ui";
import {
  getHelpShortcuts,
  filterHelpShortcuts,
  getHelpTopics,
  getHelpTopic,
  searchHelpTopics,
  HELP_CATEGORIES,
  HELP_CATEGORY_IDS,
  HELP_QUICK_ACTIONS,
  isSafeHelpUrl,
  type HelpActionId,
  type HelpCategoryId,
  type HelpRelatedLink,
  type HelpTopic,
} from "../lib/help-content";

const ICONS: Record<string, React.ReactNode> = {
  sparkles: <IconSparkles size={16} />,
  map: <IconMap size={16} />,
  plug: <IconPlug size={16} />,
  shield: <IconShield size={16} />,
  command: <IconCommand size={16} />,
  check: <IconSparkles size={16} />,
  compass: <IconCompass size={16} />,
  robot: <IconRobot size={16} />,
  folder: <IconFolder size={16} />,
  bolt: <IconBolt size={16} />,
  book: <IconBook size={16} />,
  search: <IconSearch size={16} />,
  clock: <IconClock size={16} />,
  target: <IconTarget size={16} />,
  camera: <IconCamera size={16} />,
  route: <IconRoute size={16} />,
  key: <IconKey size={16} />,
  palette: <IconPalette size={16} />,
  language: <IconLanguage size={16} />,
  puzzle: <IconPuzzle size={16} />,
  chart: <IconChartBar size={16} />,
  radio: <IconRadio size={16} />,
  git: <IconGitBranch size={16} />,
  code: <IconCode size={16} />,
  user: <IconUser size={16} />,
  keyboard: <IconKeyboard size={16} />,
  stethoscope: <IconStethoscope size={16} />,
  settings: <IconSettings size={16} />,
  bell: <IconBell size={16} />,
  cpu: <IconCpu size={16} />,
  accessible: <IconAccessible size={16} />,
  adjustments: <IconAdjustments size={16} />,
  shieldLock: <IconShieldLock size={16} />,
  help: <IconHelp size={16} />,
};

type HelpTab = "topics" | "shortcuts";

export function HelpCenterModal() {
  const { t } = useI18n();
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const payload = modal?.kind === "help" ? modal.payload || {} : {};
  const initialTab: HelpTab = payload.tab === "shortcuts" ? "shortcuts" : "topics";
  const initialCategory =
    typeof payload.category === "string" && HELP_CATEGORY_IDS.includes(payload.category as HelpCategoryId)
      ? (payload.category as HelpCategoryId)
      : "all";
  const [tab, setTab] = useState<HelpTab>(initialTab);
  const [query, setQuery] = useState(typeof payload.query === "string" ? payload.query : "");
  const [category, setCategory] = useState<HelpCategoryId | "all">(initialCategory);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(
    typeof payload.topicId === "string" && getHelpTopic(payload.topicId) ? payload.topicId : null,
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const previousTopicRef = useRef<string | null>(null);
  const restoreListFocusRef = useRef(false);
  const shortcuts = useMemo(() => getHelpShortcuts(), []);

  const tr = (key: string, fallback: string): string => {
    const value = t(key);
    return value && value !== key ? value : fallback;
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      searchRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (selectedTopicId) {
      previousTopicRef.current = selectedTopicId;
      const timer = window.setTimeout(() => backRef.current?.focus(), 0);
      return () => window.clearTimeout(timer);
    }
    if (!restoreListFocusRef.current) return undefined;
    restoreListFocusRef.current = false;
    const previousId = previousTopicRef.current;
    const timer = window.setTimeout(() => {
      const card = previousId
        ? bodyRef.current?.querySelector<HTMLElement>(`.help-topic-card[data-topic-id="${previousId}"]`)
        : null;
      (card || searchRef.current)?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedTopicId]);

  // Esc from an article returns to the list before ModalShell closes the dialog.
  useEffect(() => {
    if (!selectedTopicId) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      restoreListFocusRef.current = true;
      setSelectedTopicId(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selectedTopicId]);

  const topicResults = useMemo(
    () => searchHelpTopics(query, category, { translate: (key) => tr(key, "") }),
    [query, category, t],
  );
  const shortcutResults = useMemo(() => filterHelpShortcuts(query, shortcuts), [query, shortcuts]);
  const selectedTopic = useMemo<HelpTopic | null>(
    () => (selectedTopicId ? getHelpTopic(selectedTopicId) : null),
    [selectedTopicId],
  );

  const groupedShortcuts = useMemo(() => {
    const groups: Array<{ name: string; rows: typeof shortcutResults }> = [];
    const byName = new Map<string, { name: string; rows: typeof shortcutResults }>();
    for (const row of shortcutResults) {
      let group = byName.get(row.group);
      if (!group) {
        group = { name: row.group, rows: [] };
        byName.set(row.group, group);
        groups.push(group);
      }
      group.rows.push(row);
    }
    return groups;
  }, [shortcutResults]);

  const categoryLabel = (id: HelpCategoryId): string => {
    const def = HELP_CATEGORIES.find((entry) => entry.id === id);
    return def ? tr(def.labelKey, id) : id;
  };

  const openExternalLink = (url: unknown) => {
    if (!isSafeHelpUrl(url)) return;
    try {
      void window.piDesktop?.openExternal?.(url);
    } catch {
      // shell.openExternal failures must not break the Help Center.
    }
  };

  const scrollBodyTop = () => {
    const el = bodyRef.current;
    if (el && typeof el.scrollTo === "function") el.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  };

  const runAction = (action: HelpActionId, extra?: { category?: string; section?: string }) => {
    const app = useApp.getState();
    switch (action) {
      case "replay-onboarding":
        app.reopenOnboarding({ replay: true });
        return;
      case "open-whats-new":
        app.openWhatsNew();
        return;
      case "open-doctor":
        app.setModal({ kind: "doctor" });
        return;
      case "open-settings":
        app.setModal({
          kind: "settings",
          payload: {
            ...(extra?.category ? { category: extra.category as any } : {}),
            ...(extra?.section ? { section: extra.section } : {}),
          },
        });
        return;
      case "open-spotlight":
        app.setModal({ kind: "spotlight" });
        return;
      case "open-quick-capture":
        app.setModal({ kind: "quickCapture" });
        return;
      case "open-inbox":
        app.setModal({ kind: "inbox" });
        return;
      case "open-focus":
        app.setModal({ kind: "focus" });
        return;
      case "open-reader":
        app.setModal({ kind: "reader" });
        return;
      case "open-visual-capture":
        app.setModal({ kind: "visualCapture" });
        return;
      case "open-providers":
        app.setModal({ kind: "providers" });
        return;
      case "open-command-deck":
        app.setModal({ kind: "command" });
        return;
      case "open-swarm":
        app.setModal({ kind: "swarm", payload: { view: "list" } });
        return;
      case "open-git":
        app.setModal({ kind: "git" });
        return;
      case "open-profiles":
        app.setModal({ kind: "profiles" });
        return;
      case "open-shortcuts":
        setSelectedTopicId(null);
        setTab("shortcuts");
        setQuery("");
        return;
      case "open-help":
        setSelectedTopicId(null);
        setTab("topics");
        return;
      default:
        return;
    }
  };

  const openRelated = (link: HelpRelatedLink) => {
    if (link.action) {
      runAction(link.action, { category: link.category, section: link.section });
      return;
    }
    if (link.url) {
      openExternalLink(link.url);
      return;
    }
    if (link.topicId && getHelpTopic(link.topicId)) {
      setSelectedTopicId(link.topicId);
      setTab("topics");
      scrollBodyTop();
    }
  };

  const selectTopic = (id: string) => {
    if (!getHelpTopic(id)) return;
    setSelectedTopicId(id);
    scrollBodyTop();
  };

  const changeQuery = (value: string) => {
    setQuery(value);
    if (selectedTopicId) setSelectedTopicId(null);
  };

  const clearSearch = () => {
    setQuery("");
    setSelectedTopicId(null);
    searchRef.current?.focus();
  };

  const renderRelated = (topic: HelpTopic) => {
    if (!topic.related?.length) return null;
    const visible = topic.related.filter((link) => {
      if (link.url) return isSafeHelpUrl(link.url);
      if (link.topicId) return Boolean(getHelpTopic(link.topicId));
      return Boolean(link.action);
    });
    if (!visible.length) return null;
    return (
      <section className="help-article-section help-related" aria-label={tr("help.related", "Related")}>
        <h3 className="help-article-heading">{tr("help.related", "Related")}</h3>
        <div className="help-related-list">
          {visible.map((link, index) => {
            const label = link.labelKey ? tr(link.labelKey, link.label) : link.label;
            if (link.url) {
              return (
                <button
                  key={`url-${index}`}
                  type="button"
                  className="help-related-link help-external-link"
                  data-url={link.url}
                  title={tr("help.externalLink", "Open in browser")}
                  onClick={() => openExternalLink(link.url)}
                >
                  <IconExternalLink size={14} aria-hidden="true" /> {label}
                </button>
              );
            }
            return (
              <button
                key={`${link.action || link.topicId || "link"}-${index}`}
                type="button"
                className="help-related-link"
                data-action={link.action || undefined}
                data-topic-id={link.topicId || undefined}
                onClick={() => openRelated(link)}
              >
                {label}
              </button>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <ModalShell
      title={t("help.title")}
      subtitle={t("help.subtitle")}
      size="xlarge"
      className="help-modal"
      onClose={() => setModal(null)}
    >
      <div className="help-center" data-tab={selectedTopic ? "article" : tab}>
        <div className="help-toolbar">
          <SearchInput
            unstyled
            className="help-search"
            inputRef={searchRef}
            type="search"
            inputClassName="help-search-input"
            iconClassName="help-search-icon"
            iconSize={15}
            clearClassName="help-search-clear"
            clearIconSize={14}
            clearLabel={t("help.clearSearch")}
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            placeholder={t("help.searchPlaceholder")}
            aria-label={t("help.searchLabel")}
            spellCheck={false}
            autoComplete="off"
            onClear={clearSearch}
          />
          <div className="help-tabs" role="tablist" aria-label={t("help.tabsLabel")}>
            <button
              type="button"
              role="tab"
              className={`help-tab ${tab === "topics" ? "is-active" : ""}`.trim()}
              aria-selected={tab === "topics"}
              data-tab="topics"
              onClick={() => {
                setTab("topics");
                setSelectedTopicId(null);
              }}
            >
              <IconBook size={14} /> {t("help.tab.topics")}
            </button>
            <button
              type="button"
              role="tab"
              className={`help-tab ${tab === "shortcuts" ? "is-active" : ""}`.trim()}
              aria-selected={tab === "shortcuts"}
              data-tab="shortcuts"
              onClick={() => {
                setTab("shortcuts");
                setSelectedTopicId(null);
              }}
            >
              <IconKeyboard size={14} /> {t("help.tab.shortcuts")}
            </button>
          </div>
        </div>

        {selectedTopic ? (
          <div className="help-body help-article-view" ref={bodyRef}>
            <button
              ref={backRef}
              type="button"
              className="help-back"
              onClick={() => {
                restoreListFocusRef.current = true;
                setSelectedTopicId(null);
              }}
            >
              <IconArrowLeft size={14} className="rtl-flip" /> {t("help.back")}
            </button>
            <article className="help-article" data-topic-id={selectedTopic.id}>
              <div className="help-article-head">
                <div className="help-article-icon" aria-hidden="true">
                  {ICONS[selectedTopic.icon] || <IconSparkles size={20} />}
                </div>
                <div className="help-article-head-main">
                  <span className="help-topic-category">{categoryLabel(selectedTopic.category)}</span>
                  <h2 className="help-article-title">{tr(selectedTopic.titleKey, selectedTopic.title)}</h2>
                  <p className="help-article-summary">{tr(selectedTopic.summaryKey, selectedTopic.summary)}</p>
                </div>
              </div>
              <div className="help-article-body">
                {selectedTopic.body.map((paragraph, index) => (
                  <p key={index} className="help-article-paragraph">{paragraph}</p>
                ))}
              </div>
              {selectedTopic.steps?.length ? (
                <section className="help-article-section help-steps" aria-label={t("help.steps")}>
                  <h3 className="help-article-heading">{t("help.steps")}</h3>
                  <ol className="help-steps-list">
                    {selectedTopic.steps.map((step, index) => (
                      <li key={index}>{step}</li>
                    ))}
                  </ol>
                </section>
              ) : null}
              {selectedTopic.tips?.length ? (
                <section className="help-article-section help-tips" aria-label={t("help.tips")}>
                  <h3 className="help-article-heading">{t("help.tips")}</h3>
                  <ul className="help-tips-list">
                    {selectedTopic.tips.map((tip, index) => (
                      <li key={index}>{tip}</li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {renderRelated(selectedTopic)}
            </article>
          </div>
        ) : (
          <>
            <section className="help-quick-actions" aria-label={t("help.quickActions")}>
              <div className="help-quick-title">{t("help.quickActions")}</div>
              <div className="help-quick-grid">
                {HELP_QUICK_ACTIONS.map((quick) => (
                  <button
                    key={quick.id}
                    type="button"
                    className="help-quick-action"
                    data-quick-id={quick.id}
                    data-action={quick.action}
                    data-category={quick.category || undefined}
                    data-section={quick.section || undefined}
                    title={tr(quick.labelKey, quick.id.replace(/-/g, " "))}
                    onClick={() => runAction(quick.action, { category: quick.category, section: quick.section })}
                  >
                    <span className="help-quick-icon" aria-hidden="true">
                      {ICONS[quick.icon] || <IconSparkles size={15} />}
                    </span>
                    <span className="help-quick-label">{tr(quick.labelKey, quick.id.replace(/-/g, " "))}</span>
                  </button>
                ))}
              </div>
            </section>

            {tab === "topics" ? (
              <>
                <div className="help-categories" role="group" aria-label={t("help.categories")}>
                  <button
                    type="button"
                    className={`help-category ${category === "all" ? "is-active" : ""}`.trim()}
                    data-category="all"
                    aria-pressed={category === "all"}
                    onClick={() => setCategory("all")}
                  >
                    {t("help.allCategories")}
                  </button>
                  {HELP_CATEGORIES.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      className={`help-category ${category === entry.id ? "is-active" : ""}`.trim()}
                      data-category={entry.id}
                      aria-pressed={category === entry.id}
                      onClick={() => setCategory(entry.id)}
                    >
                      {tr(entry.labelKey, entry.id)}
                    </button>
                  ))}
                </div>
                <div className="help-results-head">
                  <span className="help-results-count">{t("help.resultsCount", { count: topicResults.length })}</span>
                </div>
                <div className="help-body help-topics-body" ref={bodyRef}>
                  {topicResults.length === 0 ? (
                    <EmptyState
                      unstyled
                      className="help-empty"
                      role="status"
                      icon={<IconSearch size={22} aria-hidden="true" />}
                      title={t("help.noResults")}
                      titleClassName="help-empty-title"
                      message={t("help.noResultsHint")}
                      messageClassName="help-empty-hint"
                      action={
                        <button type="button" className="btn btn-ghost btn-small help-empty-clear" onClick={clearSearch}>
                          {t("help.clearSearch")}
                        </button>
                      }
                    />
                  ) : (
                    <div className="help-topic-list" role="list">
                      {topicResults.map(({ topic }) => (
                        <button
                          key={topic.id}
                          type="button"
                          role="listitem"
                          className="help-topic-card"
                          data-topic-id={topic.id}
                          data-category={topic.category}
                          onClick={() => selectTopic(topic.id)}
                        >
                          <span className="help-topic-icon" aria-hidden="true">
                            {ICONS[topic.icon] || <IconSparkles size={16} />}
                          </span>
                          <span className="help-topic-main">
                            <span className="help-topic-title">{tr(topic.titleKey, topic.title)}</span>
                            <span className="help-topic-summary">{tr(topic.summaryKey, topic.summary)}</span>
                          </span>
                          <span className="help-topic-category">{categoryLabel(topic.category)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="help-body help-shortcuts-body" ref={bodyRef}>
                <div className="help-shortcuts-head">
                  <h3 className="help-shortcuts-title">{t("help.shortcutsTitle")}</h3>
                  <p className="help-shortcuts-hint">{t("help.shortcutsHint")}</p>
                </div>
                {groupedShortcuts.length === 0 ? (
                  <EmptyState
                    unstyled
                    className="help-empty"
                    role="status"
                    icon={<IconKeyboard size={22} aria-hidden="true" />}
                    title={t("help.shortcutsEmpty")}
                    titleClassName="help-empty-title"
                    action={
                      <button type="button" className="btn btn-ghost btn-small help-empty-clear" onClick={clearSearch}>
                        {t("help.clearSearch")}
                      </button>
                    }
                  />
                ) : (
                  <div className="help-shortcuts">
                    {groupedShortcuts.map((group) => (
                      <section key={group.name} className="help-shortcut-group" aria-label={group.name}>
                        <h4 className="help-shortcut-group-title">{group.name}</h4>
                        <div className="help-shortcut-rows">
                          {group.rows.map((row) => (
                            <div key={row.id} className="help-shortcut-row" data-shortcut-id={row.id}>
                              <kbd className="help-shortcut-keys" dir="ltr">{row.keys}</kbd>
                              <span className="help-shortcut-label">{row.label}</span>
                            </div>
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </ModalShell>
  );
}

export default HelpCenterModal;
