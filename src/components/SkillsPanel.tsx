import React, { useEffect, useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconBook2,
  IconCircleCheck,
  IconEye,
  IconFolder,
  IconPackage,
  IconRefresh,
  IconShieldCheck,
  IconShieldLock,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { formatBytes, formatDuration, homeShorten } from "../lib/format";
import { Spinner } from "./Spinner";
import type { SkillEntry } from "../types";

function sourceIcon(source: SkillEntry["source"]) {
  if (source === "builtin") return <IconSparkles size={15} />;
  if (source === "package") return <IconPackage size={15} />;
  if (source === "project") return <IconFolder size={15} />;
  if (source === "agents") return <IconBook2 size={15} />;
  return <IconBook2 size={15} />;
}

function scopeLabel(entry: SkillEntry): string {
  if (entry.source === "builtin") return "built-in";
  if (entry.source === "package") return "package";
  if (entry.scope === "project") return "project";
  if (entry.source === "agents") return "agents";
  if (entry.source === "settings") return "settings";
  return "user";
}

export function SkillsPanel() {
  const skillsState = useApp((s) => s.skillsState);
  const loading = useApp((s) => s.skillsLoading);
  const cwd = useApp((s) => s.cwd);
  const appInfo = useApp((s) => s.appInfo);
  const refreshSkills = useApp((s) => s.refreshSkills);
  const setSkillEnabled = useApp((s) => s.setSkillEnabled);
  const setProjectTrust = useApp((s) => s.setProjectTrust);
  const pushToast = useApp((s) => s.pushToast);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewContent, setPreviewContent] = useState<string>("");
  const [previewTruncated, setPreviewTruncated] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

  useEffect(() => {
    void refreshSkills(false);
  }, [cwd, refreshSkills]);

  const skills = skillsState?.skills || [];
  const counts = useMemo(() => {
    return {
      active: skills.filter((skill) => skill.enabled && skill.status === "ok").length,
      invalid: skills.filter((skill) => skill.status === "invalid").length,
      disabled: skills.filter((skill) => !skill.enabled).length,
      modelHidden: skills.filter((skill) => skill.disableModelInvocation).length,
    };
  }, [skills]);

  const openPreview = async (skill: SkillEntry) => {
    if (previewPath === skill.path) {
      setPreviewPath(null);
      return;
    }
    setPreviewPath(skill.path);
    setPreviewContent("");
    setPreviewError(null);
    setPreviewTruncated(false);
    setPreviewLoading(true);
    try {
      const result = await window.piDesktop.skills.read({ cwd, path: skill.path });
      setPreviewContent(result.content);
      setPreviewTruncated(Boolean(result.truncated));
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : String(error));
    } finally {
      setPreviewLoading(false);
    }
  };

  const grouped = useMemo(() => {
    const map = new Map<string, { key: string; label: string; entries: SkillEntry[] }>();
    for (const skill of skills) {
      const key = `${skill.source}:${skill.sourceLabel}`;
      const group = map.get(key) || { key, label: skill.sourceLabel, entries: [] };
      group.entries.push(skill);
      map.set(key, group);
    }
    return [...map.values()];
  }, [skills]);

  return (
    <div className="skills-panel">
      <div className="mcp-toolbar">
        <div className="mcp-summary">
          <span className="mcp-summary-chip is-connected">
            <IconCircleCheck size={14} /> {counts.active} active
          </span>
          {counts.disabled > 0 && <span className="mcp-summary-chip">{counts.disabled} disabled</span>}
          {counts.modelHidden > 0 && <span className="mcp-summary-chip">{counts.modelHidden} explicit-only</span>}
          {counts.invalid > 0 && (
            <span className="mcp-summary-chip is-error">
              <IconAlertTriangle size={14} /> {counts.invalid} invalid
            </span>
          )}
          {skillsState && (
            <span className="mcp-summary-chip">
              {skills.length} skill{skills.length === 1 ? "" : "s"} · {formatDuration(skillsState.tookMs)}
            </span>
          )}
        </div>
        <button className="btn btn-ghost btn-small" onClick={() => void refreshSkills(true)} disabled={loading}>
          {loading ? <Spinner /> : <IconRefresh size={14} />} Refresh
        </button>
      </div>

      {skillsState?.hasUntrustedProjectSkills && !skillsState.projectTrusted && (
        <div className="mcp-trust-banner" role="alert">
          <IconShieldLock size={16} />
          <div className="mcp-trust-text">
            <strong>Project skills are hidden</strong>
            <span>
              <code>.pi/skills</code> and project <code>.agents/skills</code> can instruct the agent to run scripts. They stay
              disabled until you explicitly trust this project.
            </span>
          </div>
          <div className="mcp-trust-actions">
            <button className="btn btn-primary btn-small" onClick={() => void setProjectTrust(true)}>
              <IconShieldCheck size={14} /> Trust project
            </button>
          </div>
        </div>
      )}

      {skillsState?.hasUntrustedProjectSkills && skillsState.projectTrusted && (
        <div className="mcp-trusted-row">
          <span className="mcp-trusted-chip">
            <IconShieldCheck size={14} /> Project trusted for MCP / LSP / skills
          </span>
          <button className="btn btn-ghost btn-small" onClick={() => void setProjectTrust(false)}>
            Revoke trust
          </button>
        </div>
      )}

      {skillsState && skillsState.errors.length > 0 && (
        <div className="mcp-errors" role="alert">
          <div className="mcp-errors-title">
            <IconAlertTriangle size={15} /> Skill scan problems
          </div>
          {skillsState.errors.map((error, index) => (
            <div key={index} className="mcp-error-line">
              {error}
            </div>
          ))}
        </div>
      )}

      {skillsState && skillsState.sources.length > 0 && (
        <div className="skills-sources">
          {skillsState.sources.map((source) => (
            <span
              key={`${source.kind}:${source.path}`}
              className={`skills-source-chip ${source.exists ? "" : "is-missing"} ${source.count > 0 ? "is-populated" : ""}`}
              title={source.path}
            >
              {source.label}
              <b>{source.count}</b>
            </span>
          ))}
        </div>
      )}

      {!skillsState && loading && (
        <div className="panel-empty">
          <Spinner /> Scanning skills…
        </div>
      )}

      {skillsState && skills.length === 0 && (
        <div className="panel-empty">
          <IconBook2 size={22} />
          <div className="panel-empty-title">No skills found</div>
          <div className="panel-empty-text">
            Add a skill directory with <code>SKILL.md</code> under{" "}
            <code>{homeShorten(`${appInfo?.agentDir || "agent"}/skills`, home)}</code> or the project's <code>.pi/skills</code>.
            Frontmatter needs <code>name</code> and <code>description</code>.
          </div>
        </div>
      )}

      {grouped.map((group) => (
        <section key={group.key} className="skills-group">
          <div className="skills-group-title">
            {group.label}
            <span>{group.entries.length}</span>
          </div>
          <div className="skills-list">
            {group.entries.map((skill) => {
              const isPreview = previewPath === skill.path;
              const canToggle = skill.source !== "package" && !skill.alwaysOn;
              return (
                <div
                  key={skill.id}
                  className={`skill-card ${skill.enabled ? "" : "is-disabled"} ${skill.status === "invalid" ? "is-invalid" : ""}`}
                >
                  <div className="skill-head">
                    <div className="skill-title">
                      <span className="skill-icon">{sourceIcon(skill.source)}</span>
                      <span className="skill-name">{skill.name}</span>
                      <span className={`mcp-badge ${skill.scope === "builtin" ? "is-user" : `is-${skill.scope}`}`}>{scopeLabel(skill)}</span>
                      {skill.alwaysOn && <span className="mcp-badge">always on</span>}
                      {skill.disableModelInvocation && <span className="mcp-badge">explicit only</span>}
                      {!skill.enabled && <span className="mcp-badge">disabled</span>}
                      {skill.status === "invalid" && (
                        <span className="mcp-badge is-error">
                          <IconAlertTriangle size={11} /> invalid
                        </span>
                      )}
                    </div>
                    <div className="skill-controls">
                      <button
                        className="btn btn-ghost btn-small"
                        onClick={() => void openPreview(skill)}
                        title="View SKILL.md"
                      >
                        {isPreview ? <IconX size={14} /> : <IconEye size={14} />} {isPreview ? "Close" : "View SKILL.md"}
                      </button>
                      <button
                        className={`toggle ${skill.enabled ? "is-on" : ""}`}
                        aria-label={`${skill.enabled ? "Disable" : "Enable"} skill ${skill.name}`}
                        aria-pressed={skill.enabled}
                        disabled={loading || !canToggle || skill.status === "invalid"}
                        title={
                          skill.alwaysOn
                            ? "Built-in customization skills are always on"
                            : !canToggle
                              ? "Skills bundled in packages are read-only here"
                              : skill.status === "invalid"
                                ? "Fix the SKILL.md errors before enabling"
                                : skill.enabled
                                  ? "Disable skill"
                                  : "Enable skill"
                        }
                        onClick={() => void setSkillEnabled(skill.path, !skill.enabled)}
                      >
                        <span />
                      </button>
                    </div>
                  </div>
                  {skill.description ? (
                    <div className="skill-description">{skill.description}</div>
                  ) : (
                    <div className="skill-description skill-description-empty">No description</div>
                  )}
                  <div className="skill-path" title={skill.path}>
                    {homeShorten(skill.path, home)}
                    <span className="skill-size">
                      {formatBytes(skill.size)}
                      {skill.license ? ` · ${skill.license}` : ""}
                    </span>
                  </div>
                  {skill.errors.length > 0 && (
                    <div className="skill-errors">
                      {skill.errors.map((error, index) => (
                        <div key={index} className="skill-error-line">
                          <IconAlertTriangle size={13} /> {error}
                        </div>
                      ))}
                    </div>
                  )}
                  {skill.warnings.length > 0 && (
                    <div className="skill-warnings">
                      {skill.warnings.map((warning, index) => (
                        <div key={index} className="skill-warning-line">
                          {warning}
                        </div>
                      ))}
                    </div>
                  )}
                  {isPreview && (
                    <div className="skill-preview">
                      <div className="skill-preview-head">
                        <code>{skill.path}</code>
                        {previewTruncated && <span className="mcp-badge is-warn">truncated</span>}
                      </div>
                      {previewLoading && (
                        <div className="skill-preview-loading">
                          <Spinner /> Loading SKILL.md…
                        </div>
                      )}
                      {previewError && <div className="mcp-server-error">{previewError}</div>}
                      {!previewLoading && !previewError && <pre className="skill-preview-content">{previewContent}</pre>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
