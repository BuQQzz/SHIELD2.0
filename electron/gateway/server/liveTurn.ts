/** The running turn as the phones have seen it, kept for a phone that reconnects mid-turn */

import type { PcFrame } from "../protocol";
import type { RendererState } from "./serverTypes";

export interface LiveTurn {
  turnId: string;
  text: string;
  tools: Map<string, Extract<PcFrame, { type: "turn.tool" }>>;
  /** The approval waiting for an answer, if any */
  approval?: Extract<PcFrame, { type: "turn.approval" }>;
  /** Approvals answered during this turn, so a phone that missed it can close its card */
  closed: Extract<PcFrame, { type: "turn.approval.closed" }>[];
}

export const newLive = (turnId: string): LiveTurn => ({
  turnId,
  text: "",
  tools: new Map(),
  closed: [],
});

/** Follows the running turn's text and tools as they go out; returns the turn as it is now */
export function trackLiveTurn(
  live: LiveTurn | undefined,
  state: RendererState,
  frame: PcFrame
): LiveTurn | undefined {
  switch (frame.type) {
    // The running turn follows its own frames: the renderer's state about
    // it comes in a separate message, and a phone welcomed in between
    // would be told about a turn that hasn't started or has already ended
    case "turn.started":
      live = newLive(frame.turnId);
      state.activeTurn = {
        chatId: frame.chatId,
        turnId: frame.turnId,
      };
      return live;
    case "turn.token":
      if (live?.turnId !== frame.turnId) live = newLive(frame.turnId);
      live.text = frame.reset ? frame.text : live.text + frame.text;
      return live;
    case "turn.tool":
      if (live?.turnId === frame.turnId)
        live.tools.set(frame.tool.toolCallId, frame);
      return live;
    case "turn.approval":
      if (live?.turnId !== frame.turnId) live = newLive(frame.turnId);
      live.approval = frame;
      return live;
    case "turn.approval.closed":
      if (!live) return live;
      if (live.approval?.approvalId === frame.approvalId)
        live.approval = undefined;
      live.closed.push(frame);
      return live;
    case "turn.ended":
      if (live?.turnId === frame.turnId) live = undefined;
      if (state.activeTurn?.turnId === frame.turnId) delete state.activeTurn;
      return live;
  }
  return live;
}

/** What a phone back mid-turn is sent: the reply so far, replacing what it has */
export function catchUpFrames(
  live: LiveTurn | undefined,
  state: RendererState
): PcFrame[] {
  if (!live || live.turnId !== state.activeTurn?.turnId) return [];
  const frames: PcFrame[] = [...live.tools.values(), ...live.closed];
  if (live.approval) frames.push(live.approval);
  if (live.text)
    frames.push({
      type: "turn.token",
      turnId: live.turnId,
      seq: 0,
      text: live.text,
      reset: true,
    });
  return frames;
}
