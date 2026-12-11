/**
 * Permission Mode Selector
 *
 * Sets how much autonomy tool calls get in the open conversation. Each
 * conversation keeps its own mode (a new one starts from the default in
 * Settings, Tools), so it lives next to the composer where the user can see
 * it while typing. A reply already running keeps the mode it started with.
 */

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Check, ChevronUp, ShieldCheck } from "lucide-react";
import { useSettingsStore } from "@/store/settingsStore";
import { useConversationStore } from "@/stores/conversation-store";
import type { PermissionMode } from "@/types/settings";
import { MODES } from "@/config/permissionModes";

export function PermissionModeSelector() {
  const fallback = useSettingsStore((s) => s.settings.mcp?.mode ?? "ask");
  const conversation = useConversationStore((s) => s.currentConversation);
  const setPermissionMode = useConversationStore((s) => s.setPermissionMode);
  const current = conversation?.permissionMode ?? fallback;
  const active = MODES.find((m) => m.value === current) ?? MODES[0]!;

  const handleSelect = async (mode: PermissionMode) => {
    if (mode === current || !conversation) return;
    await setPermissionMode(conversation.id, mode);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          title={`Permissions: ${active.description}`}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          {active.label}
          <ChevronUp className="h-3 w-3 opacity-50" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" side="top" className="w-64">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Tool permissions for this chat
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {MODES.map((mode) => (
          <DropdownMenuItem
            key={mode.value}
            onClick={() => handleSelect(mode.value)}
            className="flex cursor-pointer items-start gap-2 py-2"
          >
            <Check
              className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                mode.value === current ? "text-primary" : "opacity-0"
              }`}
            />
            <div className="space-y-0.5">
              <p className="text-sm font-medium leading-none">{mode.label}</p>
              <p className="text-xs text-muted-foreground">
                {mode.description}
              </p>
            </div>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
