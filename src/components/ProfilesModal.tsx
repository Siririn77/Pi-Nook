import React, { useCallback, useEffect, useState } from "react";
import { IconCheck, IconCopy, IconDownload, IconPlus, IconRefresh, IconTrash, IconUpload, IconUserCircle } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { ModalShell } from "./ModalShell";
import { HarnessSelect } from "./HarnessSelect";
import type { AgentProfileInfo } from "../types";

export function ProfilesModal() {
  const setModal = useApp((s) => s.setModal);
  const pushToast = useApp((s) => s.pushToast);
  const [profiles, setProfiles] = useState<AgentProfileInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [cloneFrom, setCloneFrom] = useState("default");
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await window.piDesktop.profiles.list();
      setProfiles(result.profiles);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const create = async () => {
    if (!name.trim()) return;
    setBusy("create");
    try {
      const profile = await window.piDesktop.profiles.create({
        name: name.trim(),
        description: description.trim() || undefined,
        cloneFrom: cloneFrom || undefined,
      });
      setName("");
      setDescription("");
      pushToast(`Profile created: ${profile.name}`, "info");
      await refresh();
    } catch (err) {
      pushToast(`Create failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusy(null);
    }
  };

  const setActive = async (profile: AgentProfileInfo) => {
    setBusy(profile.id);
    try {
      await window.piDesktop.profiles.setActive(profile.id);
      pushToast(`Active profile: ${profile.name} — restart Pi Nook to apply to every surface`, "info");
      await refresh();
    } catch (err) {
      pushToast(`Switch failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (profile: AgentProfileInfo) => {
    if (!window.confirm(`Delete profile "${profile.name}"? Its profile directory (docs + memory) will be removed. This cannot be undone.`)) return;
    setBusy(profile.id);
    try {
      await window.piDesktop.profiles.remove(profile.id);
      pushToast(`Profile deleted: ${profile.name}`, "info");
      await refresh();
    } catch (err) {
      pushToast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusy(null);
    }
  };

  const exportProfile = async (profile: AgentProfileInfo) => {
    try {
      const json = await window.piDesktop.profiles.exportJson(profile.id);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `pi-nook-profile-${profile.id}.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 500);
      pushToast(`Exported ${profile.name} (persona docs only — no secrets)`, "info");
    } catch (err) {
      pushToast(`Export failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  };

  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy("import");
    try {
      const text = await file.text();
      const profile = await window.piDesktop.profiles.importJson(text);
      pushToast(`Profile imported: ${profile.name}`, "info");
      await refresh();
    } catch (err) {
      pushToast(`Import failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <ModalShell title="Agent Profiles" subtitle="Isolated personas, docs and memory · secrets never exported" size="large" onClose={() => setModal(null)}>
      <div className="profiles-body">
        <div className="profiles-toolbar">
          <div className="profiles-create">
            <input className="stage-label-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="New profile name…" aria-label="Profile name" spellCheck={false} />
            <input className="stage-label-input profiles-desc-input" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Description (optional)…" aria-label="Profile description" spellCheck={false} />
            <HarnessSelect
              className="stage-label-input profiles-clone-select"
              value={cloneFrom}
              onChange={setCloneFrom}
              ariaLabel="Clone docs and memory from"
              options={profiles.map((profile) => ({ value: profile.id, label: `Clone from: ${profile.name}` }))}
            />
            <button className="btn btn-accent btn-small" onClick={() => void create()} disabled={!name.trim() || busy === "create"}>
              <IconPlus size={14} /> {busy === "create" ? "Creating…" : "Create"}
            </button>
          </div>
          <div className="profiles-toolbar-actions">
            <label className="btn btn-ghost btn-small profiles-import-btn">
              <IconUpload size={14} /> {busy === "import" ? "Importing…" : "Import"}
              <input type="file" accept="application/json,.json" onChange={(event) => void importFile(event)} hidden />
            </label>
            <button className="btn btn-ghost btn-small" onClick={() => void refresh()} disabled={loading}><IconRefresh size={14} /> Refresh</button>
          </div>
        </div>
        {error && <div className="stage-error">{error}</div>}
        <div className="profiles-list">
          {loading && profiles.length === 0 ? (
            <div className="stage-empty">Loading profiles…</div>
          ) : (
            profiles.map((profile) => (
              <div key={profile.id} className={`profile-card ${profile.active ? "is-active" : ""}`} data-profile-id={profile.id}>
                <div className="profile-card-head">
                  <span className="profile-avatar"><IconUserCircle size={18} /></span>
                  <div className="profile-card-main">
                    <div className="profile-card-name">
                      {profile.name}
                      {profile.isDefault && <span className="badge">default</span>}
                      {profile.active && <span className="badge badge-success">active</span>}
                    </div>
                    <div className="profile-card-desc">{profile.description || "No description"}</div>
                    <div className="profile-card-meta">
                      {profile.id} · docs: {profile.docs.soul ? "SOUL" : "—"} {profile.docs.user ? "USER" : "—"} {profile.docs.agents ? "AGENTS" : "—"} · memory: {profile.hasMemory ? "yes" : "no"}
                    </div>
                  </div>
                </div>
                <div className="profile-card-actions">
                  {!profile.active && (
                    <button className="btn btn-accent btn-small" onClick={() => void setActive(profile)} disabled={busy === profile.id}>
                      <IconCheck size={14} /> Use profile
                    </button>
                  )}
                  <button className="btn btn-ghost btn-small" onClick={() => { setName(`${profile.name} copy`); setDescription(profile.description); setCloneFrom(profile.id); }} title="Clone into the form above">
                    <IconCopy size={14} /> Clone
                  </button>
                  <button className="btn btn-ghost btn-small" onClick={() => void exportProfile(profile)} title="Export persona docs as JSON (no secrets)">
                    <IconDownload size={14} /> Export
                  </button>
                  {!profile.isDefault && (
                    <button className="btn btn-ghost btn-small provider-danger" onClick={() => void remove(profile)} disabled={busy === profile.id} title="Delete profile directory">
                      <IconTrash size={14} /> Delete
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
        <div className="profiles-footer">Profiles live in sibling directories next to the default agent dir. Export/import carries only SOUL.md, USER.md, AGENTS.md — never auth.json, models.json, settings or API keys. Changing the active profile applies after restarting Pi Nook.</div>
      </div>
    </ModalShell>
  );
}
