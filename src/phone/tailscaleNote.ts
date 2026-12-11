/**
 * What the desktop says about Tailscale, which lets the phone reach this PC
 * away from home. Shared by Settings › Phone and the chat header's icon.
 */
import type { PhoneGatewayInfo } from "@/types/electron";

export type TailscaleState = PhoneGatewayInfo["tailscale"];

export interface TailscaleNote {
  text: string;
  /** The button that fixes it, if SHIELD can */
  action?: string;
  /** Worth a coloured dot on the header icon */
  problem: boolean;
}

export function tailscaleNote(state: TailscaleState): TailscaleNote | null {
  switch (state) {
    case "running":
      return null;
    case "starting":
      return { text: "Tailscale is connecting.", problem: false };
    case "not-started":
      return {
        text: "Tailscale isn't running, so your phone can only connect on home Wi-Fi.",
        action: "Start Tailscale",
        problem: true,
      };
    case "stopped":
      return {
        text: "Tailscale is turned off, so your phone can only connect on home Wi-Fi.",
        action: "Turn on Tailscale",
        problem: true,
      };
    case "needs-login":
      return {
        text: "Tailscale is signed out, so your phone can only connect on home Wi-Fi.",
        action: "Open Tailscale",
        problem: true,
      };
    case "missing":
      return {
        text: "Install Tailscale on this PC and your phone to use SHIELD away from home.",
        problem: false,
      };
  }
}
