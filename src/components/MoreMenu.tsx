import React, { useEffect, useRef, useState } from "react";
import {
  IconBrain,
  IconCommand,
  IconDatabase,
  IconDots,
  IconDownload,
  IconGitBranch,
  IconGitCommit,
  IconHistory,
  IconWorld,
  IconInfoCircle,
  IconKeyboard,
  IconPencil,
  IconRefresh,
  IconRotateClockwise,
  IconSettings,
  IconSitemap,
  IconUsersGroup,
  IconServer,
  IconStethoscope,
  IconBook2,
} from "@tabler/icons-react";
import { useApp } from "../state/store";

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
  const setModal = useApp((s) => s.setModal);
  const compactSession = useApp((s) => s.compactSession);
  const cloneSession = useApp((s) => s.cloneSession);
  const exportSessionHtml = useApp((s) => s.exportSessionHtml);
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
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "rename" });
            }}
          >
            <IconPencil size={14} /> Rename chat
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              void compactSession();
            }}
          >
            <IconRotateClockwise size={14} /> Compact context
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              void cloneSession();
            }}
          >
            <IconGitBranch size={14} /> Clone session
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "fork" });
            }}
          >
            <IconGitBranch size={14} /> Fork from a prompt
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              void exportSessionHtml();
            }}
          >
            <IconDownload size={14} /> Export HTML
          </button>
          <div className="popover-divider" />
          <button
            type="button"
            className={`menu-item ${browserOpen ? "is-active" : ""}`}
            role="menuitemcheckbox"
            aria-checked={browserOpen}
            onClick={() => {
              close();
              toggleBrowser();
            }}
          >
            <IconWorld size={14} /> Browser
            <span className="menu-shortcut">{browserOpen ? "On" : "Off"}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "recall" });
            }}
          >
            <IconHistory size={14} /> Search all chats
            <span className="menu-shortcut">Ctrl Shift F</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "memory" });
            }}
          >
            <IconBrain size={14} /> Memory
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "context" });
            }}
          >
            <IconDatabase size={14} /> Context
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "git" });
            }}
          >
            <IconGitCommit size={14} /> Git repository
            <span className="menu-shortcut">Ctrl 5</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "rewind" });
            }}
          >
            <IconHistory size={14} /> Rewind files
            <span className="menu-shortcut">Ctrl 6</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "flight" });
            }}
          >
            <IconHistory size={14} /> Flight Recorder
            <span className="menu-shortcut">Ctrl 7</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "swarm" });
            }}
          >
            <IconUsersGroup size={14} /> Swarm Mission Control
            <span className="menu-shortcut">F6</span>
          </button>
          <button
            type="button"
            className={`menu-item ${swarmModeActive ? "is-active" : ""}`}
            role="menuitemcheckbox"
            aria-checked={swarmModeActive}
            onClick={() => {
              close();
              void setSwarmMode(!swarmModeActive);
            }}
          >
            <IconSitemap size={14} /> Swarm mode
            <span className="menu-shortcut">{swarmModeActive ? "On" : "Off"}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "mcp" });
            }}
          >
            <IconServer size={14} /> MCP servers
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "diagnostics" });
            }}
          >
            <IconStethoscope size={14} /> LSP diagnostics
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "skills" });
            }}
          >
            <IconBook2 size={14} /> Skills
          </button>
          <div className="popover-divider" />
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              void reloadApp();
            }}
          >
            <IconRefresh size={14} /> Reload app
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "command" });
            }}
          >
            <IconCommand size={14} /> Command palette
            <span className="menu-shortcut">Ctrl K</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "shortcuts" });
            }}
          >
            <IconKeyboard size={14} /> Keyboard shortcuts
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "settings" });
            }}
          >
            <IconSettings size={14} /> Settings
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              close();
              setModal({ kind: "about" });
            }}
          >
            <IconInfoCircle size={14} /> About
          </button>
        </div>
      )}
    </div>
  );
}
