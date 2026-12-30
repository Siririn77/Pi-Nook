import React from "react";
import { Markdown } from "./Markdown";
import { useChatScrollPin } from "./chat-scroll-context";
import { useBlockReveal } from "./useBlockReveal";

export function PacedMarkdown({
  text,
  active,
  streaming,
}: {
  text: string;
  active: boolean;
  streaming: boolean;
}) {
  const { displayed, settling } = useBlockReveal(text, active);
  const animating = active || settling;
  useChatScrollPin(displayed, animating);
  return (
    <Markdown streaming={streaming || settling} showCaret={active} animateWords={animating}>
      {displayed}
    </Markdown>
  );
}
