import React, { useEffect } from "react";
import {
  IconArrowUpRight,
  IconBook2,
  IconPlug,
  IconServer,
  IconStethoscope,
} from "@tabler/icons-react";
import { useApp } from "../state/store";

interface LaunchpadTile {
  id: "skills" | "plugins" | "mcp" | "lsp";
  title: string;
  status: string;
  icon: React.ReactNode;
  onClick: () => void;
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm;
}

export function NewChatSections() {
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
      ? "No skills found"
      : `${activeSkills} active · ${skills.length} total`
    : skillsLoading
      ? "Scanning…"
      : "Not loaded";

  const enabledPluginCount = plugins.filter(
    (plugin) => plugin.enabled || enabledPlugins.includes(plugin.id),
  ).length;
  const pluginsStatus =
    plugins.length === 0
      ? "No plugins installed"
      : `${enabledPluginCount} enabled · ${plugins.length} installed`;

  const servers = mcpState?.servers || [];
  const connectedServers = servers.filter((server) => server.status === "connected").length;
  const mcpStatus = mcpState
    ? servers.length === 0
      ? "No servers configured"
      : `${connectedServers} connected · ${servers.length} ${plural(servers.length, "server")}`
    : mcpLoading
      ? "Checking…"
      : "Not loaded";

  const lspServers = lspState?.servers || [];
  const availableLsp = lspServers.filter((server) => server.availability === "available").length;
  const lspStatus = lspState
    ? lspServers.length === 0
      ? "No language servers"
      : `${availableLsp} available · ${lspState.errors} ${plural(lspState.errors, "error")}`
    : lspLoading
      ? "Checking…"
      : "Not loaded";

  const tiles: LaunchpadTile[] = [
    {
      id: "skills",
      title: "Skills",
      status: skillsStatus,
      icon: <IconBook2 size={15} />,
      onClick: () => setModal({ kind: "skills" }),
    },
    {
      id: "plugins",
      title: "Plugins",
      status: pluginsStatus,
      icon: <IconPlug size={15} />,
      onClick: () => setModal({ kind: "settings", payload: { category: "extensions", section: "plugins" } }),
    },
    {
      id: "mcp",
      title: "MCP servers",
      status: mcpStatus,
      icon: <IconServer size={15} />,
      onClick: () => setModal({ kind: "mcp" }),
    },
    {
      id: "lsp",
      title: "LSP",
      status: lspStatus,
      icon: <IconStethoscope size={15} />,
      onClick: () => setModal({ kind: "diagnostics" }),
    },
  ];

  if (!showNewChatSections) return null;

  return (
    <section className="new-chat-sections" aria-label="Launchpad">
      <div className="launchpad-head">
        <span className="launchpad-kicker">Launchpad</span>
        <span className="launchpad-sub">Local capabilities at a glance</span>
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
              <IconArrowUpRight size={13} className="launchpad-tile-arrow" />
            </span>
            <span className="launchpad-tile-title">{tile.title}</span>
            <span className="launchpad-tile-status">{tile.status}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
