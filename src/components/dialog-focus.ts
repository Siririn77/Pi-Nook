import { useEffect, useRef } from "react";
import { isComposingEvent } from "../lib/keyboard";

export const FOCUSABLE_SELECTOR =
  'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

export interface ElementRefLike<T extends HTMLElement = HTMLElement> {
  current: T | null;
}

const dialogLayers: symbol[] = [];

export function isTopDialogLayer(token: symbol | null | undefined): boolean {
  if (!token) return true;
  return dialogLayers.length === 0 || dialogLayers[dialogLayers.length - 1] === token;
}

export function hasDialogLayerAbove(token: symbol | null | undefined): boolean {
  if (!token) return dialogLayers.length > 0;
  const index = dialogLayers.lastIndexOf(token);
  return index >= 0 && index < dialogLayers.length - 1;
}

export function queryFocusable(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0 && el.tabIndex >= 0,
  );
}

/**
 * True when a modal dialog/overlay other than `card` (and outside it) is currently
 * open on top of the element. Used by ModalShell to yield Escape/Tab to nested
 * portal alertdialogs that are not part of the same DOM subtree.
 */
export function hasExternalModalDialog(card: HTMLElement | null): boolean {
  if (!card) return false;
  const dialogs = document.querySelectorAll<HTMLElement>(
    '[role="alertdialog"][aria-modal="true"], [role="dialog"][aria-modal="true"], .permission-overlay',
  );
  for (const el of Array.from(dialogs)) {
    if (el === card || card.contains(el)) continue;
    if (el.getClientRects().length === 0) continue;
    return true;
  }
  return false;
}

/**
 * Registers a modal layer in the shared stack. The most recently activated layer
 * is the top layer; older layers must yield Tab/Escape handling to it.
 */
export function useDialogLayer(active = true) {
  const tokenRef = useRef<symbol | null>(null);
  useEffect(() => {
    if (!active) {
      tokenRef.current = null;
      return;
    }
    const token = Symbol("dialog-layer");
    tokenRef.current = token;
    dialogLayers.push(token);
    return () => {
      const index = dialogLayers.indexOf(token);
      if (index >= 0) dialogLayers.splice(index, 1);
      if (tokenRef.current === token) tokenRef.current = null;
    };
  }, [active]);
  return tokenRef;
}

export interface DialogFocusOptions {
  active?: boolean;
  containerRef: ElementRefLike;
  onEscape?: () => void;
  initialFocusRef?: ElementRefLike;
  initialFocusSelector?: string;
  /** Changing this key re-applies initial focus while the dialog stays open (e.g. queued dialogs). */
  focusKey?: string | number | null;
  /** Explicit opener to focus when the dialog closes; falls back to the active element at open time. */
  restoreFocusTo?: HTMLElement | null;
  restoreFocus?: boolean;
  trapTab?: boolean;
}

const RESTORE_RETRY_DELAYS = [60, 160, 400] as const;

function isBodyOrRoot(element: HTMLElement | null): boolean {
  return !element || element === document.body || element === document.documentElement;
}

function isDisabledElement(element: HTMLElement): boolean {
  if ("disabled" in element && (element as HTMLButtonElement).disabled) return true;
  try {
    return element.matches(":disabled");
  } catch {
    return false;
  }
}

function focusDialogFallback(container: HTMLElement | null): void {
  if (!container || !container.isConnected) return;
  const first = queryFocusable(container)[0];
  const target = first || container;
  if (target.isConnected) target.focus({ preventScroll: true });
}

/**
 * Modal dialog keyboard contract: initial focus, Tab/Shift+Tab trap, Escape close,
 * focus restoration to the opener, and a stack layer so parent modals yield.
 */
export function useDialogFocus(options: DialogFocusOptions) {
  const {
    active = true,
    containerRef,
    initialFocusRef,
    initialFocusSelector,
    focusKey,
    restoreFocusTo = null,
    restoreFocus = true,
    trapTab = true,
  } = options;
  const tokenRef = useDialogLayer(active);
  const openerRef = useRef<HTMLElement | null>(null);
  const restoreTimerRef = useRef<number | null>(null);
  const onEscapeRef = useRef(options.onEscape);
  onEscapeRef.current = options.onEscape;
  const restoreFocusToRef = useRef<HTMLElement | null>(restoreFocusTo);
  restoreFocusToRef.current = restoreFocusTo;

  const clearRestoreTimer = () => {
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!active) return;
    clearRestoreTimer();
    const container = containerRef.current;
    const explicit = restoreFocusToRef.current;
    if (explicit && explicit.isConnected && !isBodyOrRoot(explicit)) {
      openerRef.current = explicit;
    } else {
      const previous = document.activeElement;
      if (
        previous instanceof HTMLElement &&
        !isBodyOrRoot(previous) &&
        (!container || !container.contains(previous))
      ) {
        openerRef.current = previous;
      }
    }
    return () => {
      if (!restoreFocus) return;
      // Cancel any earlier pending retry from this instance, then schedule a fresh bounded restore.
      clearRestoreTimer();
      const opener = openerRef.current;
      openerRef.current = null;
      const fallbackContainer = containerRef.current || container;
      const attemptRestore = (attempt: number) => {
        if (!opener) return;
        if (!opener.isConnected) {
          focusDialogFallback(fallbackContainer);
          return;
        }
        if (isDisabledElement(opener)) {
          const delay = RESTORE_RETRY_DELAYS[attempt];
          if (delay === undefined) {
            focusDialogFallback(fallbackContainer);
            return;
          }
          restoreTimerRef.current = window.setTimeout(() => {
            restoreTimerRef.current = null;
            attemptRestore(attempt + 1);
          }, delay);
          return;
        }
        const current = document.activeElement;
        if (
          current instanceof HTMLElement &&
          current !== opener &&
          !isBodyOrRoot(current) &&
          current.closest('[role="dialog"],[role="alertdialog"]')
        ) {
          return;
        }
        opener.focus();
      };
      attemptRestore(0);
    };
  }, [active]);

  // A pending restore retry is intentionally left alive across unmount: the opener may be
  // temporarily disabled by the dialog's async work and re-enabled after the card is gone.
  // The retry chain is bounded (0/60/160/400 ms) and cleared when a new dialog opens.
  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;
    const explicit = initialFocusRef?.current;
    let target: HTMLElement | null = explicit && container.contains(explicit) ? explicit : null;
    if (!target && initialFocusSelector) {
      target = container.querySelector<HTMLElement>(initialFocusSelector);
    }
    if (!target) {
      const nodes = queryFocusable(container);
      target = nodes[0] || container;
    }
    target?.focus({ preventScroll: true });
  }, [active, focusKey]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isComposingEvent(event)) return;
      if (!isTopDialogLayer(tokenRef.current)) return;
      const container = containerRef.current;
      if (!container) return;
      if (event.key === "Escape") {
        if (!onEscapeRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onEscapeRef.current();
        return;
      }
      if (event.key !== "Tab" || !trapTab) return;
      const nodes = queryFocusable(container);
      if (nodes.length === 0) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const activeEl = document.activeElement as HTMLElement | null;
      const inside = Boolean(activeEl && container.contains(activeEl));
      if (event.shiftKey) {
        if (!inside || activeEl === first || activeEl === container) {
          event.preventDefault();
          event.stopPropagation();
          last.focus();
        }
      } else if (!inside || activeEl === last) {
        event.preventDefault();
        event.stopPropagation();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, trapTab]);
  return tokenRef;
}
