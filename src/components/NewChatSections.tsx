import React, { useEffect } from "react";
import {
  IconArrowUpRight,
  IconBook2,
  IconPlug,
  IconServer,
  IconStethoscope,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";

interface LaunchpadTile {
  id: "skills" | "plugins" | "mcp" | "lsp";
  title: string;
  status: string;
  icon: React.ReactNode;
  onClick: () => void;
}

export function NewChatSections() {
  const { t } = useI18n();
  const skillsState = useApp((s) => s.skillsState);
  const skillsLoading = useApp((s) => s.skillsLoading);
  const mcpState = useApp((s) => s.mcpState);
  const mcpLoading = useApp((s) => s.mcpLoading);
  const lspState = useApp((s) => s.lspState);
  const lspLoading = useApp((s) => s.lspLoading);
  const plugins = useApp((s) => s.plugins);
  const enabledPlugins = useApp((s) => s.enabledPlugins);
  const refreshSkills = useApp((s) => s.refreshSkills);
  const refreshMcp = useApp((s) => s.refreshMcp);
  const refreshLsp = useApp((s) => s.refreshLsp);
  const setModal = useApp((s) => s.setModal);
  const showNewChatSections = useApp((s) => s.uiPrefs.showNewChatSections);

  useEffect(() => {
    if (!showNewChatSections) return;
    if (!skillsState && !skillsLoading) void refreshSkills(false);
    if (!mcpState && !mcpLoading) void refreshMcp(false);
    if (!lspState && !lspLoading) void refreshLsp(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNewChatSections]);

  const skills = skillsState?.skills || [];
  const activeSkills = skills.filter((skill) => skill.enabled && skill.status === "ok").length;
  const skillsStatus = skillsState
    ? skills.length === 0
      ? t("launchpad.noSkills")
      : t("launchpad.skillsStatus", { active: activeSkills, total: skills.length })
    : skillsLoading
      ? t("launchpad.scanning")
      : t("launchpad.notLoaded");

  const enabledPluginCount = plugins.filter(
    (plugin) => plugin.enabled || enabledPlugins.includes(plugin.id),
  ).length;
  const pluginsStatus =
    plugins.length === 0
      ? t("launchpad.noPlugins")
      : t("launchpad.pluginsStatus", { enabled: enabledPluginCount, installed: plugins.length });

  const servers = mcpState?.servers || [];
  const connectedServers = servers.filter((server) => server.status === "connected").length;
  const mcpStatus = mcpState
    ? servers.length === 0
      ? t("launchpad.noServers")
      : t("launchpad.mcpStatus", { connected: connectedServers, total: servers.length })
    : mcpLoading
      ? t("launchpad.checking")
      : t("launchpad.notLoaded");

  const lspServers = lspState?.servers || [];
  const availableLsp = lspServers.filter((server) => server.availability === "available").length;
  const lspStatus = lspState
    ? lspServers.length === 0
      ? t("launchpad.noLsp")
      : t("launchpad.lspStatus", { available: availableLsp, errors: lspState.errors })
    : lspLoading
      ? t("launchpad.checking")
      : t("launchpad.notLoaded");

  const tiles: LaunchpadTile[] = [
    {
      id: "skills",
      title: t("launchpad.skills"),
      status: skillsStatus,
      icon: <IconBook2 size={15} />,
      onClick: () => setModal({ kind: "skills" }),
    },
    {
      id: "plugins",
      title: t("launchpad.plugins"),
      status: pluginsStatus,
      icon: <IconPlug size={15} />,
      onClick: () => setModal({ kind: "settings", payload: { category: "extensions", section: "plugins" } }),
    },
    {
      id: "mcp",
      title: t("launchpad.mcp"),
      status: mcpStatus,
      icon: <IconServer size={15} />,
      onClick: () => setModal({ kind: "mcp" }),
    },
    {
      id: "lsp",
      title: t("launchpad.lsp"),
      status: lspStatus,
      icon: <IconStethoscope size={15} />,
      onClick: () => setModal({ kind: "diagnostics" }),
    },
  ];

  if (!showNewChatSections) return null;

  return (
    <section className="new-chat-sections" aria-label={t("launchpad.title")}>
      <div className="launchpad-head">
        <span className="launchpad-kicker">{t("launchpad.title")}</span>
        <span className="launchpad-sub">{t("launchpad.subtitle")}</span>
      </div>
      <div className="launchpad-grid">
        {tiles.map((tile) => (
          <button
            key={tile.id}
            type="button"
            className={`launchpad-tile launchpad-tile-${tile.id}`}
            data-launchpad={tile.id}
            aria-label={`${tile.title}: ${tile.status}`}
            onClick={tile.onClick}
          >
            <span className="launchpad-tile-top">
              <span className={`launchpad-tile-icon launchpad-tile-icon-${tile.id}`}>{tile.icon}</span>
              <IconArrowUpRight size={13} className="launchpad-tile-arrow rtl-flip" />
            </span>
            <span className="launchpad-tile-title">{tile.title}</span>
            <span className="launchpad-tile-status">{tile.status}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
