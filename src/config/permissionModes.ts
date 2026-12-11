/** The tool permission modes, as the composer's picker and Settings list them */
import type { PermissionMode } from "@/types/settings";

export interface ModeOption {
  value: PermissionMode;
  label: string;
  description: string;
}

export const MODES: ModeOption[] = [
  {
    value: "ask",
    label: "Ask",
    description: "Approve each tool call, or allow a tool for the session",
  },
  {
    value: "auto",
    label: "Auto",
    description: "Run everything automatically, ask before deleting",
  },
  {
    value: "plan",
    label: "Plan",
    description: "Describe the steps, run nothing",
  },
  {
    value: "readonly",
    label: "Read only",
    description: "Hide tools that can change files",
  },
];
