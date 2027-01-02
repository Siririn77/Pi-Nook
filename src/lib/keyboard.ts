export interface ComposingEventLike {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  } | null;
}

/**
 * True when a keyboard event belongs to an active IME composition session.
 * Enter during composition confirms the IME candidate, not an app action.
 */
export function isComposingEvent(event: ComposingEventLike | null | undefined): boolean {
  if (!event) return false;
  if (event.isComposing || event.nativeEvent?.isComposing) return true;
  return event.keyCode === 229 || event.nativeEvent?.keyCode === 229;
}
