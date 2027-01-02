import React, { useEffect, useRef, useState } from "react";
import {
  IconBell,
  IconBook2,
  IconDots,
  IconHelp,
  IconHistory,
  IconInbox,
  IconMessages,
  IconPlayerPlay,
  IconPlus,
  IconSearch,
  IconCamera,
  IconPencil,
  IconRefresh,
  IconRotateClockwise,
  IconServer,
  IconSettings,
  IconSitemap,
  IconSparkles,
  IconTarget,
  IconUsersGroup,
  IconWorld,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { Spinner } from "./Spinner";
import { useI18n } from "../lib/i18n";

export interface MoreMenuProps {
  placement?: "down" | "up";
  buttonClassName?: string;
  buttonTitle?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

export function MoreMenu({
  placement = "down",
  buttonClassName = "icon-btn",
  buttonTitle = "More actions",
  ariaLabel = "More actions",
  disabled = false,
}: MoreMenuProps) {
  const { t } = useI18n();
  const setModal = useApp((s) => s.setModal);
  const inboxOpen = useApp((s) => s.inboxCounts.open);
  const compactSession = useApp((s) => s.compactSession);
  const compacting = useApp((s) => s.compacting);
  const busy = useApp((s) => s.busy);
  const reloadApp = useApp((s) => s.reloadApp);
  const toggleBrowser = useApp((s) => s.toggleBrowser);
  const browserOpen = useApp((s) => s.browserOpen);
  const swarmModeActive = useApp((s) => s.swarmModeActive);
  const setSwarmMode = useApp((s) => s.setSwarmMode);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const close = () => setOpen(false);
  const item = (run: () => void, label: string, icon: React.ReactNode, extra?: React.ReactNode, role = "menuitem", ariaChecked?: boolean) => (
    <button
      type="button"
      className={`menu-item ${ariaChecked ? "is-active" : ""}`}
      role={role}
      aria-checked={ariaChecked}
      onClick={() => {
        close();
        run();
      }}
    >
      {icon} {label}
      {extra}
    </button>
  );

  return (
    <div ref={wrapRef} className={`more-menu-wrap ${placement === "up" ? "is-up" : "is-down"}`}>
      <button
        type="button"
        className={buttonClassName}
        onClick={() => setOpen((value) => !value)}
        aria-label={ariaLabel}
        aria-expanded={open}
        title={buttonTitle}
        disabled={disabled}
      >
        <IconDots size={17} />
      </button>
      {open && (
        <div className="dropdown-menu" role="menu">
          <div className="menu-section-label">Capture</div>
          {item(() => setModal({ kind: "spotlight" }), t("spotlight.title"), <IconSearch size={14} />, <span className="menu-shortcut">Ctrl K</span>)}
          {item(() => setModal({ kind: "quickCapture" }), t("quickCapture.title"), <IconPlus size={14} />, <span className="menu-shortcut">Ctrl Shift Space</span>)}
          {item(() => setModal({ kind: "visualCapture" }), t("visual.open"), <IconCamera size={14} />, <span className="menu-shortcut">Ctrl Shift 4</span>)}
          {item(
            () => setModal({ kind: "inbox" }),
            t("inbox.title"),
            <IconInbox size={14} />,
            <span className="menu-shortcut">{inboxOpen > 0 ? inboxOpen : "0"}</span>,
          )}
          <div className="popover-divider" />
          <div className="menu-section-label">Session</div>
          {item(() => setModal({ kind: "focus" }), t("focus.title"), <IconTarget size={14} />)}
          {item(() => setModal({ kind: "focus", payload: { start: true } }), t("focus.session.start"), <IconPlayerPlay size={14} />)}
          {item(() => setModal({ kind: "rename" }), "Rename chat", <IconPencil size={14} />)}
          {item(
            () => setModal({ kind: "reader" }),
            t("reader.open"),
            <IconBook2 size={14} />,
            <span className="menu-shortcut">Ctrl Shift M</span>,
          )}
          <button
            type="button"
            className={`menu-item ${compacting ? "is-busy" : ""}`.trim()}
            role="menuitem"
            disabled={compacting || busy}
            aria-busy={compacting || undefined}
            aria-label={compacting ? "Compacting context" : "Compact context"}
            title={
              compacting
                ? "Compacting context — new messages go to the queue"
                : busy
                  ? "Compact context — stop the current run first"
                  : "Compact context — summarize older messages to free context"
            }
            onClick={() => {
              close();
              void compactSession();
            }}
          >
            {compacting ? <Spinner size={14} /> : <IconRotateClockwise size={14} />}{" "}
            {compacting ? "Compacting context…" : "Compact context"}
          </button>
          <div className="popover-divider" />
          <div className="menu-section-label">Inspect</div>
          {item(() => setModal({ kind: "rewind" }), "Rewind files", <IconHistory size={14} />, <span className="menu-shortcut">Ctrl 6</span>)}
          {item(() => setModal({ kind: "flight" }), "Flight Recorder", <IconHistory size={14} />, <span className="menu-shortcut">Ctrl 7</span>)}
          {item(() => setModal({ kind: "chatHistory" }), "Chat history", <IconMessages size={14} />)}
          <div className="popover-divider" />
          <div className="menu-section-label">Tools</div>
          {item(
            () => toggleBrowser(),
            "Browser",
            <IconWorld size={14} />,
            <span className="menu-shortcut">{browserOpen ? "On" : "Off"}</span>,
            "menuitemcheckbox",
            browserOpen,
          )}
          {item(() => setModal({ kind: "mcp" }), "MCP servers", <IconServer size={14} />)}
          {item(() => setModal({ kind: "skills" }), "Skills", <IconBook2 size={14} />)}
          <div className="popover-divider" />
          <div className="menu-section-label">Swarm</div>
          {item(() => setModal({ kind: "swarm" }), "Swarm Mission Control", <IconUsersGroup size={14} />, <span className="menu-shortcut">F6</span>)}
          {item(
            () => void setSwarmMode(!swarmModeActive),
            "Swarm mode",
            <IconSitemap size={14} />,
            <span className="menu-shortcut">{swarmModeActive ? "On" : "Off"}</span>,
            "menuitemcheckbox",
            swarmModeActive,
          )}
          <div className="popover-divider" />
          <div className="menu-section-label">App</div>
          {item(() => void reloadApp(), "Reload app", <IconRefresh size={14} />)}
          {item(() => setModal({ kind: "settings" }), "Settings", <IconSettings size={14} />)}
          <div className="popover-divider" />
          <div className="menu-section-label">Help</div>
          {item(() => useApp.getState().openHelp(), t("help.title"), <IconHelp size={14} />, <span className="menu-shortcut">Ctrl Shift H</span>)}
          {item(() => useApp.getState().openWhatsNew(), t("whatsNew.title"), <IconBell size={14} />)}
          {item(() => useApp.getState().reopenOnboarding(), t("onboarding.replay"), <IconSparkles size={14} />)}
        </div>
      )}
    </div>
  );
}
