import { createContext, useContext, useLayoutEffect } from "react";

export interface ChatScrollController {
  /** Pin the transcript to the bottom synchronously when follow-mode is on. */
  pinNow: () => void;
  isPinned: () => boolean;
}

export const ChatScrollContext = createContext<ChatScrollController | null>(null);

export function useChatScrollPin(dependency: unknown, enabled: boolean): void {
  const controller = useContext(ChatScrollContext);
  useLayoutEffect(() => {
    if (enabled) controller?.pinNow();
  }, [dependency, enabled, controller]);
}
