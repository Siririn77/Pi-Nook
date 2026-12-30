import React, { useEffect } from "react";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconCircleX,
  IconFileCode,
  IconInfoCircle,
  IconRefresh,
  IconShieldCheck,
  IconShieldLock,
  IconStethoscope,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { homeShorten } from "../lib/format";
import { Spinner } from "./Spinner";

function severityLabel(severity: number): string {
  return severity === 1 ? "error" : severity === 2 ? "warning" : severity === 3 ? "info" : "hint";
}

function severityClass(severity: number): string {
  return severity === 1 ? "is-error" : severity === 2 ? "is-warning" : "is-info";
}

function formatClock(timestamp: number): string {
  if (!timestamp) return "";
  try {
    return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

export function DiagnosticsPanel({ onOpenFile }: { onOpenFile?: (path: string) => void } = {}) {
  const lspState = useApp((s) => s.lspState);
  const loading = useApp((s) => s.lspLoading);
  const cwd = useApp((s) => s.cwd);
  const appInfo = useApp((s) => s.appInfo);
  const refreshLsp = useApp((s) => s.refreshLsp);
  const setProjectTrust = useApp((s) => s.setProjectTrust);
  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

  useEffect(() => {
    void refreshLsp(false);
  }, [cwd, refreshLsp]);

  const servers = lspState?.servers || [];
  const files = lspState?.files || [];
  const availableServers = servers.filter((server) => server.availability === "available");
  const missingServers = servers.filter((server) => server.availability === "missing");

  return (
    <div className="diagnostics-panel">
      <div className="diagnostics-toolbar">
        <div className="diagnostics-summary">
          <span className={`diagnostics-count-chip ${lspState && lspState.errors > 0 ? "is-error" : ""}`}>
            <IconCircleX size={14} /> {lspState?.errors ?? 0} error{lspState?.errors === 1 ? "" : "s"}
          </span>
          <span className={`diagnostics-count-chip ${lspState && lspState.warnings > 0 ? "is-warning" : ""}`}>
            <IconAlertTriangle size={14} /> {lspState?.warnings ?? 0} warning{lspState?.warnings === 1 ? "" : "s"}
          </span>
          <span className="diagnostics-count-chip">
            <IconInfoCircle size={14} /> {lspState?.infos ?? 0} info
          </span>
          <span className="diagnostics-count-chip">
            <IconStethoscope size={14} /> {availableServers.length}/{servers.length} server{servers.length === 1 ? "" : "s"}
          </span>
        </div>
        <button className="btn btn-ghost btn-small" onClick={() => void refreshLsp(true)} disabled={loading}>
          {loading ? <Spinner /> : <IconRefresh size={14} />} Refresh diagnostics
        </button>
      </div>

      {lspState?.hasProjectConfig && !lspState.projectTrusted && (
        <div className="mcp-trust-banner" role="alert">
          <IconShieldLock size={16} />
          <div className="mcp-trust-text">
            <strong>Project LSP config is not trusted</strong>
            <span>
              <code>{homeShorten(lspState.projectConfigPath, home)}</code> can launch local language servers. It stays disabled
              until you explicitly trust this project.
            </span>
          </div>
          <div className="mcp-trust-actions">
            <button className="btn btn-primary btn-small" onClick={() => void setProjectTrust(true)}>
              <IconShieldCheck size={14} /> Trust project
            </button>
          </div>
        </div>
      )}

      {lspState?.hasProjectConfig && lspState.projectTrusted && (
        <div className="mcp-trusted-row">
          <span className="mcp-trusted-chip">
            <IconShieldCheck size={14} /> Project trusted for MCP / LSP / skills
          </span>
          <button className="btn btn-ghost btn-small" onClick={() => void setProjectTrust(false)}>
            Revoke trust
          </button>
        </div>
      )}

      {lspState && lspState.configErrors.length > 0 && (
        <div className="mcp-errors" role="alert">
          <div className="mcp-errors-title">
            <IconAlertTriangle size={15} /> LSP configuration problems
          </div>
          {lspState.configErrors.map((error, index) => (
            <div key={index} className="mcp-error-line">
              {error}
            </div>
          ))}
        </div>
      )}

      <section className="diagnostics-section">
        <div className="diagnostics-section-title">Language servers</div>
        {servers.length === 0 && (
          <div className="panel-empty diagnostics-empty-inline">
            <div className="panel-empty-title">No language servers detected</div>
            <div className="panel-empty-text">
              Install a language server binary (typescript-language-server, pyright, gopls, rust-analyzer, clangd) or configure one in{" "}
              <code>{homeShorten(lspState?.configPath || "", home)}</code>.
            </div>
          </div>
        )}
        {servers.length > 0 && (
          <div className="lsp-server-list">
            {servers.map((server) => (
              <div key={server.name} className={`lsp-server-card is-${server.availability}`}>
                <div className="lsp-server-head">
                  <span className="lsp-server-name">{server.name}</span>
                  <span className="mcp-badge">{server.source === "auto" ? "auto-detected" : "configured"}</span>
                  {server.scope === "project" && <span className="mcp-badge is-project">Project</span>}
                  <span className={`lsp-server-status is-${server.availability}`}>
                    {server.availability === "available" ? <IconCircleCheck size={13} /> : <IconAlertTriangle size={13} />}
                    {server.availability === "available"
                      ? "Available"
                      : server.availability === "missing"
                        ? "Binary missing"
                        : server.availability === "disabled"
                          ? "Disabled"
                          : "Needs trust"}
                  </span>
                </div>
                <code className="mcp-command">
                  {server.command}
                  {server.args.length > 0 ? ` ${server.args.join(" ")}` : ""}
                </code>
                <div className="lsp-ext-list">
                  {server.extensions.map((extension) => (
                    <code key={extension} className="mcp-meta-chip">
                      {extension}
                    </code>
                  ))}
                </div>
                {server.hint && (server.availability === "missing" || server.availability === "needs-trust") && (
                  <div className="lsp-server-hint">{server.hint}</div>
                )}
              </div>
            ))}
          </div>
        )}
        {missingServers.length > 0 && availableServers.length === 0 && (
          <div className="diagnostics-hint">
            No runnable language servers yet. Auto-detected servers appear here; install one of the binaries above or add a custom
            server to <code>lsp.json</code>.
          </div>
        )}
      </section>

      <section className="diagnostics-section">
        <div className="diagnostics-section-title">
          File diagnostics
          {files.length > 0 && <span className="diagnostics-section-meta">{files.length} file{files.length === 1 ? "" : "s"}</span>}
        </div>
        {files.length === 0 && (
          <div className="panel-empty diagnostics-empty-inline">
            <IconFileCode size={20} />
            <div className="panel-empty-title">No diagnostics collected yet</div>
            <div className="panel-empty-text">
              Edit or write a file (the lsp hook checks it after the tool finishes), call the agent's <code>lsp</code> tool, or press
              Refresh to re-check cached files.
            </div>
          </div>
        )}
        {files.length > 0 && (
          <div className="lsp-file-list">
            {files.map((file) => (
              <div key={file.path} className="lsp-file-card">
                <div className="lsp-file-head">
                  <div className="lsp-file-title">
                    <IconFileCode size={15} />
                    <span className="lsp-file-name" title={file.path}>
                      {file.relativePath}
                    </span>
                    <span className="mcp-badge">{file.server || "lsp"}</span>
                    {file.timedOut && <span className="mcp-badge is-warn">timed out</span>}
                  </div>
                  <div className="lsp-file-counts">
                    {onOpenFile && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-small lsp-file-open"
                        onClick={() => onOpenFile(file.relativePath || file.path)}
                        title="Open file in Workbench"
                      >
                        Open
                      </button>
                    )}
                    {file.errors > 0 && <span className="lsp-count is-error">{file.errors} E</span>}
                    {file.warnings > 0 && <span className="lsp-count is-warning">{file.warnings} W</span>}
                    {file.infos > 0 && <span className="lsp-count">{file.infos} I</span>}
                    <span className="lsp-file-time">{formatClock(file.updatedAt)}</span>
                  </div>
                </div>
                {file.diagnostics.length === 0 && (
                  <div className="lsp-file-clean">
                    <IconCircleCheck size={14} /> No diagnostics reported
                  </div>
                )}
                {file.diagnostics.length > 0 && (
                  <div className="lsp-diagnostic-list">
                    {file.diagnostics.map((diagnostic, index) => {
                      const line = diagnostic.range ? diagnostic.range.start.line + 1 : 0;
                      const column = diagnostic.range ? diagnostic.range.start.character + 1 : 0;
                      const code = diagnostic.code !== undefined ? `[${diagnostic.code}]` : "";
                      return (
                        <div key={index} className={`lsp-diagnostic ${severityClass(diagnostic.severity)}`}>
                          <span className="lsp-diagnostic-pos">
                            {line}:{column}
                          </span>
                          <span className={`lsp-diagnostic-severity ${severityClass(diagnostic.severity)}`}>
                            {severityLabel(diagnostic.severity)}
                          </span>
                          <span className="lsp-diagnostic-message">
                            {diagnostic.message}
                            {code && <span className="lsp-diagnostic-code"> {code}</span>}
                            {diagnostic.source && <span className="lsp-diagnostic-source"> · {diagnostic.source}</span>}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {lspState && (
        <div className="mcp-footer">
          <div className="mcp-config-paths">
            <span>
              LSP config: <code title={lspState.configPath}>{homeShorten(lspState.configPath, home)}</code>
            </span>
            <span>
              Project config: <code title={lspState.projectConfigPath}>{homeShorten(lspState.projectConfigPath, home)}</code>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
