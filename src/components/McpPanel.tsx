import React, { useEffect, useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconCircleX,
  IconFileText,
  IconPlugConnected,
  IconRefresh,
  IconServer,
  IconShieldCheck,
  IconShieldLock,
  IconTerminal2,
  IconWorld,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { homeShorten } from "../lib/format";
import { Spinner } from "./Spinner";

function statusLabel(status: string): string {
  if (status === "connected") return "Connected";
  if (status === "error") return "Error";
  if (status === "disabled") return "Disabled";
  if (status === "needs-trust") return "Needs trust";
  return status;
}

export function McpPanel() {
  const mcpState = useApp((s) => s.mcpState);
  const loading = useApp((s) => s.mcpLoading);
  const cwd = useApp((s) => s.cwd);
  const appInfo = useApp((s) => s.appInfo);
  const refreshMcp = useApp((s) => s.refreshMcp);
  const reloadMcp = useApp((s) => s.reloadMcp);
  const setMcpEnabled = useApp((s) => s.setMcpEnabled);
  const setProjectTrust = useApp((s) => s.setProjectTrust);
  const pushToast = useApp((s) => s.pushToast);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

  useEffect(() => {
    void refreshMcp(true);
  }, [cwd, refreshMcp]);

  const servers = mcpState?.servers || [];
  const counts = useMemo(() => {
    return {
      connected: servers.filter((s) => s.status === "connected").length,
      error: servers.filter((s) => s.status === "error").length,
      disabled: servers.filter((s) => s.status === "disabled").length,
      needsTrust: servers.filter((s) => s.status === "needs-trust").length,
    };
  }, [servers]);

  const openConfig = async (scope: "user" | "project") => {
    try {
      const result = await window.piDesktop.mcp.openConfig({ cwd, scope });
      if (result?.error) pushToast(`Could not open config: ${result.error}`, "warning");
    } catch (error) {
      pushToast(`Could not open config: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  };

  return (
    <div className="mcp-panel">
      <div className="mcp-toolbar">
        <div className="mcp-summary">
          <span className="mcp-summary-chip is-connected">
            <IconCircleCheck size={14} /> {counts.connected} connected
          </span>
          {counts.error > 0 && (
            <span className="mcp-summary-chip is-error">
              <IconCircleX size={14} /> {counts.error} error{counts.error === 1 ? "" : "s"}
            </span>
          )}
          {counts.disabled > 0 && <span className="mcp-summary-chip">{counts.disabled} disabled</span>}
          {counts.needsTrust > 0 && (
            <span className="mcp-summary-chip is-warn">
              <IconShieldLock size={14} /> {counts.needsTrust} waiting for trust
            </span>
          )}
        </div>
        <div className="mcp-actions">
          <button className="btn btn-ghost btn-small" onClick={() => void reloadMcp()} disabled={loading}>
            {loading ? <Spinner /> : <IconRefresh size={14} />} Refresh
          </button>
        </div>
      </div>

      {mcpState?.hasProjectConfig && !mcpState.projectTrusted && (
        <div className="mcp-trust-banner" role="alert">
          <IconShieldLock size={16} />
          <div className="mcp-trust-text">
            <strong>Project MCP config is not trusted</strong>
            <span>
              <code>{homeShorten(mcpState.projectConfigPath, home)}</code> can launch local commands. Project MCP servers stay
              disabled until you explicitly trust this project.
            </span>
          </div>
          <div className="mcp-trust-actions">
            <button className="btn btn-primary btn-small" onClick={() => void setProjectTrust(true)}>
              <IconShieldCheck size={14} /> Trust project
            </button>
            <button className="btn btn-ghost btn-small" onClick={() => void openConfig("project")}>
              View config
            </button>
          </div>
        </div>
      )}

      {mcpState?.hasProjectConfig && mcpState.projectTrusted && (
        <div className="mcp-trusted-row">
          <span className="mcp-trusted-chip">
            <IconShieldCheck size={14} /> Project trusted for MCP / LSP / skills
          </span>
          <button className="btn btn-ghost btn-small" onClick={() => void setProjectTrust(false)}>
            Revoke trust
          </button>
        </div>
      )}

      {mcpState && mcpState.errors.length > 0 && (
        <div className="mcp-errors" role="alert">
          <div className="mcp-errors-title">
            <IconAlertTriangle size={15} /> Configuration problems
          </div>
          {mcpState.errors.map((error, index) => (
            <div key={index} className="mcp-error-line">
              {error}
            </div>
          ))}
        </div>
      )}

      {!mcpState && loading && (
        <div className="panel-empty">
          <Spinner /> Checking MCP servers…
        </div>
      )}

      {mcpState && servers.length === 0 && (
        <div className="panel-empty mcp-empty">
          <IconServer size={22} />
          <div className="panel-empty-title">No MCP servers configured</div>
          <div className="panel-empty-text">
            Add servers under <code>mcpServers</code> in <code>{homeShorten(mcpState.configPath, home)}</code> or trust a project
            with <code>.pi/mcp.json</code>. Tools appear to the agent as <code>mcp__&lt;server&gt;__&lt;tool&gt;</code>.
          </div>
          <button className="btn btn-ghost btn-small" onClick={() => void openConfig("user")}>
            <IconFileText size={14} /> Open mcp.json
          </button>
        </div>
      )}

      {servers.length > 0 && (
        <div className="mcp-list">
          {servers.map((server) => {
            const toolsOpen = Boolean(expandedTools[server.name]);
            const visibleTools = toolsOpen ? server.tools : server.tools.slice(0, 8);
            const needsTrust = server.status === "needs-trust";
            return (
              <div key={server.name} className={`mcp-server-card is-${server.status}`}>
                <div className="mcp-server-head">
                  <div className="mcp-server-title">
                    <span className={`mcp-status-dot is-${server.status}`} aria-hidden="true" />
                    <span className="mcp-server-name">{server.name}</span>
                    <span className={`mcp-badge is-${server.scope}`}>{server.scope === "project" ? "Project" : "User"}</span>
                    <span className="mcp-badge">
                      {server.transport === "http" ? <IconWorld size={12} /> : <IconTerminal2 size={12} />}
                      {server.transport}
                    </span>
                    <span className="mcp-badge">exposure: {server.exposure}</span>
                    {server.hasAuth && <span className="mcp-badge">auth</span>}
                    {server.overriddenByProject && <span className="mcp-badge">project override</span>}
                  </div>
                  <div className="mcp-server-controls">
                    <span className={`mcp-status-label is-${server.status}`}>
                      {server.status === "connected" ? <IconPlugConnected size={13} /> : <IconCircleX size={13} />}
                      {statusLabel(server.status)}
                    </span>
                    <button
                      className={`toggle ${server.enabled && !needsTrust ? "is-on" : ""}`}
                      aria-label={`${server.enabled ? "Disable" : "Enable"} ${server.name}`}
                      aria-pressed={server.enabled && !needsTrust}
                      disabled={needsTrust || loading}
                      title={needsTrust ? "Trust this project to manage project MCP servers" : server.enabled ? "Disable server" : "Enable server"}
                      onClick={() => void setMcpEnabled(server.name, !server.enabled)}
                    >
                      <span />
                    </button>
                  </div>
                </div>

                <div className="mcp-server-detail">
                  {server.transport === "http" ? (
                    <code className="mcp-command">{server.url || "http server"}</code>
                  ) : (
                    <code className="mcp-command">
                      {server.command}
                      {server.args && server.args.length > 0 ? ` ${server.args.join(" ")}` : ""}
                    </code>
                  )}
                  {server.cwd && <span className="mcp-meta">cwd: {server.cwd}</span>}
                  {(server.envKeys.length > 0 || server.headerKeys.length > 0) && (
                    <div className="mcp-meta-row">
                      {server.envKeys.map((key) => (
                        <span key={`env-${key}`} className="mcp-meta-chip">
                          env: {key}
                        </span>
                      ))}
                      {server.headerKeys.map((key) => (
                        <span key={`header-${key}`} className="mcp-meta-chip">
                          header: {key}
                        </span>
                      ))}
                    </div>
                  )}
                  {server.missingEnv && server.missingEnv.length > 0 && (
                    <div className="mcp-server-warning">Missing environment values: {server.missingEnv.join(", ")}</div>
                  )}
                  {server.error && <div className="mcp-server-error">{server.error}</div>}
                  {server.status === "connected" && (
                    <div className="mcp-tools">
                      <div className="mcp-tools-head">
                        {server.toolCount} tool{server.toolCount === 1 ? "" : "s"}
                        {server.tools.length > 8 && (
                          <button
                            className="link-btn mcp-tools-toggle"
                            onClick={() => setExpandedTools((prev) => ({ ...prev, [server.name]: !prev[server.name] }))}
                          >
                            {toolsOpen ? "Show less" : `Show all ${server.tools.length}`}
                          </button>
                        )}
                      </div>
                      {visibleTools.length > 0 && (
                        <div className="mcp-tool-chips">
                          {visibleTools.map((tool) => (
                            <code key={tool} className="mcp-tool-chip">
                              {tool}
                            </code>
                          ))}
                          {!toolsOpen && server.tools.length > visibleTools.length && (
                            <span className="mcp-tool-more">+{server.tools.length - visibleTools.length} more</span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="mcp-source-path" title={server.sourcePath}>
                    {homeShorten(server.sourcePath, home)}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {mcpState?.logTail && mcpState.logTail.length > 0 && (
        <details className="mcp-log">
          <summary>Recent MCP log ({mcpState.logTail.length} lines, secrets redacted)</summary>
          <pre className="mcp-log-content">{mcpState.logTail.join("\n")}</pre>
        </details>
      )}

      {mcpState && (
        <div className="mcp-footer">
          <div className="mcp-config-paths">
            <span>
              User config: <code title={mcpState.configPath}>{homeShorten(mcpState.configPath, home)}</code>
            </span>
            <span>
              Project config: <code title={mcpState.projectConfigPath}>{homeShorten(mcpState.projectConfigPath, home)}</code>
            </span>
          </div>
          <div className="mcp-footer-actions">
            <button className="btn btn-ghost btn-small" onClick={() => void openConfig("user")}>
              <IconFileText size={14} /> Open user config
            </button>
            <button className="btn btn-ghost btn-small" onClick={() => void openConfig("project")}>
              <IconFileText size={14} /> Open project config
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
