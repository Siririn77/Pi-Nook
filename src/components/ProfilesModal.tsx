import React, { useCallback, useEffect, useState } from "react";
import { IconCheck, IconCopy, IconDownload, IconPalette, IconPlus, IconRefresh, IconTrash, IconUpload, IconUserCircle } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { ModalShell } from "./ModalShell";
import { HarnessSelect } from "./HarnessSelect";
import { NookThemeEditor } from "./NookThemeEditor";
import { nookThemeStyle, resolveProfileNookTheme } from "../lib/nook-theme";
import type { AgentProfileInfo } from "../types";

function docsLabel(profile: AgentProfileInfo): string {
  const docs = profile.docs || { soul: false, user: false, agents: false };
  const parts: string[] = [];
  if (docs.soul) parts.push("SOUL");
  if (docs.user) parts.push("USER");
  if (docs.agents) parts.push("AGENTS");
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export function ProfilesModal() {
  const setModal = useApp((s) => s.setModal);
  const pushToast = useApp((s) => s.pushToast);
  const profiles = useApp((s) => s.profiles);
  const activeProfileId = useApp((s) => s.activeProfileId);
  const profileSwitching = useApp((s) => s.profileSwitching);
  const loadProfiles = useApp((s) => s.loadProfiles);
  const switchProfile = useApp((s) => s.switchProfile);
  const deleteProfile = useApp((s) => s.deleteProfile);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [profileId, setProfileId] = useState("");
  const [cloneFrom, setCloneFrom] = useState("default");
  const [cloneMemory, setCloneMemory] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [nookEditingId, setNookEditingId] = useState<string | null>(null);

  useEffect(() => {
    if (!nookEditingId) return;
    if (!profiles.some((profile) => profile.id === nookEditingId)) setNookEditingId(null);
  }, [nookEditingId, profiles]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (!window.piDesktop?.profiles?.list) {
        setError("Profiles API is unavailable in this build.");
        return;
      }
      await loadProfiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [loadProfiles]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const create = async () => {
    if (!name.trim() || busy || profileSwitching) return;
    setBusy("create");
    try {
      const api = window.piDesktop?.profiles;
      if (!api?.create) throw new Error("Profiles API is unavailable in this build.");
      const profile = await api.create({
        id: profileId.trim() || undefined,
        name: name.trim(),
        description: description.trim() || undefined,
        cloneFrom: cloneFrom || undefined,
        cloneMemory,
      });
      setName("");
      setDescription("");
      setProfileId("");
      pushToast(`Profile created: ${profile.name}`, "info");
      await loadProfiles().catch((err) => setError(err instanceof Error ? err.message : String(err)));
    } catch (err) {
      pushToast(`Create failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusy(null);
    }
  };

  const useProfile = (profile: AgentProfileInfo) => {
    if (profileSwitching || busy) return;
    void switchProfile(profile.id);
  };

  const remove = async (profile: AgentProfileInfo) => {
    if (profile.isDefault || profileSwitching || busy) return;
    if (!window.confirm(`Delete profile "${profile.name}"? Its profile directory (docs + memory) will be removed. This cannot be undone.`)) return;
    setBusy(profile.id);
    try {
      const ok = await deleteProfile(profile.id);
      if (ok && nookEditingId === profile.id) setNookEditingId(null);
    } finally {
      setBusy(null);
    }
  };

  const exportProfile = async (profile: AgentProfileInfo) => {
    try {
      const api = window.piDesktop?.profiles;
      if (!api?.exportJson) throw new Error("Profiles API is unavailable in this build.");
      const json = await api.exportJson(profile.id);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `pi-nook-profile-${profile.id}.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 500);
      pushToast(`Exported ${profile.name} (persona docs + Nook palette — no secrets)`, "info");
    } catch (err) {
      pushToast(`Export failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  };

  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || busy || profileSwitching) return;
    setBusy("import");
    try {
      const api = window.piDesktop?.profiles;
      if (!api?.importJson) throw new Error("Profiles API is unavailable in this build.");
      const text = await file.text();
      const profile = await api.importJson(text);
      pushToast(`Profile imported: ${profile.name}`, "info");
      await loadProfiles().catch((err) => setError(err instanceof Error ? err.message : String(err)));
    } catch (err) {
      pushToast(`Import failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusy(null);
    }
  };

  const controlsDisabled = Boolean(busy) || profileSwitching;

  return (
    <ModalShell title="Agent Profiles" subtitle="Isolated personas, docs, memory and Nook colors · live switching · secrets never exported" size="large" onClose={() => setModal(null)}>
      <div className="profiles-body">
        <div className="profiles-toolbar">
          <div className="profiles-create">
            <input
              className="stage-label-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="New profile name…"
              aria-label="Profile name"
              spellCheck={false}
            />
            <input
              className="stage-label-input profiles-desc-input"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Description (optional)…"
              aria-label="Profile description"
              spellCheck={false}
            />
            <input
              className="stage-label-input profiles-id-input"
              value={profileId}
              onChange={(event) => setProfileId(event.target.value)}
              placeholder="Profile id (optional)…"
              aria-label="Profile id"
              title="Lowercase letters, digits and dashes; max 32 characters"
              spellCheck={false}
            />
            <HarnessSelect
              className="stage-label-input profiles-clone-select"
              value={cloneFrom}
              onChange={setCloneFrom}
              ariaLabel="Clone docs and memory from"
              placeholder="Clone from: Default"
              disabled={controlsDisabled}
              options={profiles.map((profile) => ({ value: profile.id, label: `Clone from: ${profile.name}` }))}
            />
            <label className="profiles-clone-memory" title="Copy memory facts from the selected profile">
              <input type="checkbox" checked={cloneMemory} onChange={(event) => setCloneMemory(event.target.checked)} disabled={controlsDisabled} />
              <span>Clone memory</span>
            </label>
            <button className="btn btn-accent btn-small" onClick={() => void create()} disabled={!name.trim() || busy === "create" || profileSwitching}>
              <IconPlus size={14} /> {busy === "create" ? "Creating…" : "Create"}
            </button>
          </div>
          <div className="profiles-toolbar-actions">
            <label className={`btn btn-ghost btn-small profiles-import-btn ${controlsDisabled ? "is-disabled" : ""}`.trim()} aria-disabled={controlsDisabled || undefined}>
              <IconUpload size={14} /> {busy === "import" ? "Importing…" : "Import"}
              <input type="file" accept="application/json,.json" onChange={(event) => void importFile(event)} disabled={controlsDisabled} hidden />
            </label>
            <button className="btn btn-ghost btn-small" onClick={() => void refresh()} disabled={loading || controlsDisabled}>
              <IconRefresh size={14} /> Refresh
            </button>
          </div>
        </div>
        {error && <div className="stage-error">{error}</div>}
        <div className="profiles-list">
          {loading && profiles.length === 0 ? (
            <div className="stage-empty">Loading profiles…</div>
          ) : profiles.length === 0 ? (
            <div className="stage-empty">No profiles yet. Create one above.</div>
          ) : (
            profiles.map((profile) => {
              const isActive = profile.id === activeProfileId;
              const nookTheme = resolveProfileNookTheme(profile);
              const editorOpen = nookEditingId === profile.id;
              const editorId = `nook-editor-${profile.id}`;
              return (
                <div
                  key={profile.id}
                  className={`profile-card ${isActive ? "is-active" : ""}`.trim()}
                  data-profile-id={profile.id}
                  data-active={isActive ? "true" : "false"}
                  style={nookThemeStyle(nookTheme)}
                >
                  <div className="profile-card-head">
                    <span className="profile-avatar"><IconUserCircle size={18} /></span>
                    <div className="profile-card-main">
                      <div className="profile-card-name">
                        {profile.name}
                        {profile.isDefault && <span className="badge">default</span>}
                        {isActive && <span className="badge badge-success">active</span>}
                      </div>
                      <div className="profile-card-desc">{profile.description || "No description"}</div>
                      <div className="profile-card-meta profile-meta-row">
                        <span className="profile-meta-pill is-accent">chats: {typeof profile.sessionCount === "number" ? profile.sessionCount : "—"}</span>
                        <span className={`profile-meta-pill ${profile.hasMemory ? "is-accent" : ""}`.trim()}>memory: {profile.hasMemory ? "yes" : "no"}</span>
                        <span className="profile-meta-pill">docs: {docsLabel(profile)}</span>
                        <span className={`profile-meta-pill profile-nook-pill ${profile.nookCustom ? "is-accent" : ""}`.trim()}>nook: {profile.nookCustom ? "custom" : "default"}</span>
                        <span className="profile-meta-id">{profile.id}</span>
                      </div>
                    </div>
                    <span className="profile-nook-swatch" aria-hidden="true" title="Nook palette">
                      <span style={{ background: "var(--nook-primary)" }} />
                      <span style={{ background: "var(--nook-secondary)" }} />
                      <span style={{ background: "var(--nook-accent)" }} />
                      <span style={{ background: "var(--nook-eye)" }} />
                    </span>
                  </div>
                  <div className="profile-card-actions">
                    {!isActive && (
                      <button className="btn btn-accent btn-small" onClick={() => useProfile(profile)} disabled={controlsDisabled}>
                        <IconCheck size={14} /> {profileSwitching ? "Switching…" : "Use profile"}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`btn btn-ghost btn-small profile-nook-btn ${editorOpen ? "is-active" : ""}`.trim()}
                      onClick={() => setNookEditingId((current) => (current === profile.id ? null : profile.id))}
                      aria-expanded={editorOpen}
                      aria-controls={editorOpen ? editorId : undefined}
                      title="Customize Nook colors for this profile"
                      disabled={controlsDisabled}
                    >
                      <IconPalette size={14} /> Nook colors
                    </button>
                    <button
                      className="btn btn-ghost btn-small"
                      onClick={() => {
                        setName(`${profile.name} copy`);
                        setDescription(profile.description);
                        setProfileId("");
                        setCloneFrom(profile.id);
                      }}
                      title="Clone into the form above"
                      disabled={controlsDisabled}
                    >
                      <IconCopy size={14} /> Clone
                    </button>
                    <button className="btn btn-ghost btn-small" onClick={() => void exportProfile(profile)} title="Export persona docs + Nook palette as JSON (no secrets)" disabled={controlsDisabled}>
                      <IconDownload size={14} /> Export
                    </button>
                    {!profile.isDefault && (
                      <button className="btn btn-ghost btn-small provider-danger" onClick={() => void remove(profile)} disabled={controlsDisabled} title="Delete profile directory">
                        <IconTrash size={14} /> Delete
                      </button>
                    )}
                  </div>
                  {editorOpen && (
                    <div id={editorId} className="profile-nook-editor">
                      <NookThemeEditor
                        profile={profile}
                        busy={Boolean(busy) || profileSwitching}
                        onClose={() => setNookEditingId(null)}
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
        <div className="profiles-footer">
          Switching profiles applies immediately — each profile keeps its own chats, memory, settings, providers, permissions and checkpoints, and active runs stop when you switch. Export/import carries persona docs (SOUL.md, USER.md, AGENTS.md) and the optional Nook palette — never secrets, auth.json, models, settings or sessions.
        </div>
      </div>
    </ModalShell>
  );
}
