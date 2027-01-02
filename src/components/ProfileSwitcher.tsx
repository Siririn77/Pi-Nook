import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { IconCheck, IconChevronDown, IconSettings, IconUserCircle } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { nookThemeStyle, resolveProfileNookTheme } from "../lib/nook-theme";
import { useI18n } from "../lib/i18n";
import { Spinner } from "./Spinner";

const MENU_ITEM_SELECTOR = '[role="menuitemradio"]:not([disabled]), [role="menuitem"]:not([disabled])';

export function ProfileSwitcher() {
  const { t } = useI18n();
  const profiles = useApp((s) => s.profiles);
  const activeProfileId = useApp((s) => s.activeProfileId);
  const profileSwitching = useApp((s) => s.profileSwitching);
  const loadProfiles = useApp((s) => s.loadProfiles);
  const switchProfile = useApp((s) => s.switchProfile);
  const setModal = useApp((s) => s.setModal);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const requestedRef = useRef(false);
  const reactId = useId();
  const menuId = `profile-menu-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const activeProfile = profiles.find((profile) => profile.id === activeProfileId) || profiles.find((profile) => profile.active) || null;
  const activeName =
    activeProfile?.name || (activeProfileId && activeProfileId !== "default" ? activeProfileId : t("profile.default"));
  const activeMeta = profileSwitching
    ? t("profile.switching")
    : activeProfileId && activeProfileId !== "default"
      ? activeProfileId
      : t("profile.profile");

  useEffect(() => {
    if (requestedRef.current) return;
    requestedRef.current = true;
    if (useApp.getState().profiles.length === 0) {
      void loadProfiles().catch(() => undefined);
    }
  }, [loadProfiles]);

  useEffect(() => {
    if (profileSwitching && open) setOpen(false);
  }, [open, profileSwitching]);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && wrapRef.current?.contains(target)) return;
      closeMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [closeMenu, open]);

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR));
    const checked = menu.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not([disabled])');
    (checked || items[0])?.focus();
  }, [open]);

  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current;
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR));
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
    else if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    if (next >= 0) {
      event.preventDefault();
      event.stopPropagation();
      items[next].focus();
    }
  };

  const selectProfile = (id: string, isActive: boolean) => {
    if (isActive) {
      closeMenu(true);
      return;
    }
    closeMenu(true);
    void switchProfile(id);
  };

  return (
    <div className="profile-switcher" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`profile-switcher-btn ${open ? "is-open" : ""}`.trim()}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("profile.switch")}
        aria-controls={open ? menuId : undefined}
        aria-busy={profileSwitching || undefined}
        disabled={profileSwitching}
        title={activeProfile?.description ? `${activeName} — ${activeProfile.description}` : activeName}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="profile-switcher-icon" aria-hidden="true">
          {profileSwitching ? <Spinner size={15} /> : <IconUserCircle size={17} />}
        </span>
        <span className="profile-switcher-text">
          <span className="profile-switcher-label">{activeName}</span>
          <span className="profile-switcher-meta">{activeMeta}</span>
        </span>
        <IconChevronDown size={13} className={`profile-switcher-chevron ${open ? "is-open" : ""}`.trim()} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          className="profile-menu"
          role="menu"
          aria-label={t("profile.profiles")}
          onKeyDown={onMenuKeyDown}
        >
          {profiles.length === 0 ? (
            <div className="profile-menu-empty">{t("profile.noProfiles")}</div>
          ) : (
            profiles.map((profile) => {
              const isActive = profile.id === activeProfileId || profile.active;
              const metaParts: string[] = [];
              if (typeof profile.sessionCount === "number") metaParts.push(t("profile.chatsCount", { count: profile.sessionCount }));
              if (profile.id !== "default") metaParts.push(profile.id);
              if (profile.description) metaParts.push(profile.description);
              return (
                <button
                  key={profile.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isActive}
                  className={`profile-menu-item ${isActive ? "is-active" : ""}`.trim()}
                  disabled={profileSwitching}
                  title={profile.description || profile.name}
                  onClick={() => selectProfile(profile.id, isActive)}
                >
                  <span className="profile-menu-check" aria-hidden="true">
                    {isActive ? <IconCheck size={14} /> : null}
                  </span>
                  <span className="profile-menu-main">
                    <span className="profile-menu-name-line">
                      <span className="profile-menu-name">{profile.name}</span>
                      {profile.isDefault && <span className="profile-menu-badge">{t("profile.default")}</span>}
                      <span className="profile-nook-dots" aria-hidden="true" style={nookThemeStyle(resolveProfileNookTheme(profile))}>
                        <span style={{ background: "var(--nook-primary)" }} />
                        <span style={{ background: "var(--nook-secondary)" }} />
                        <span style={{ background: "var(--nook-accent)" }} />
                      </span>
                    </span>
                    {metaParts.length > 0 && <span className="profile-menu-meta">{metaParts.join(" · ")}</span>}
                  </span>
                </button>
              );
            })
          )}
          <div className="profile-menu-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="profile-menu-footer"
            disabled={profileSwitching}
            onClick={() => {
              closeMenu(false);
              setModal({ kind: "profiles" });
            }}
          >
            <IconSettings size={14} aria-hidden="true" />
            <span>{t("profile.manage")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
