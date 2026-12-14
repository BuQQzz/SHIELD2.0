import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ModelSettings } from "./ModelSettings";
import { SystemSettings } from "./SystemSettings";
import { PrivacySettings } from "./PrivacySettings";
import { ProvidersSettings } from "./ProvidersSettings";
import { RuntimeSettings } from "./RuntimeSettings";
import { ProfileUpdates } from "./ProfileUpdates";
import { WebSearchSettings } from "./WebSearchSettings";
import { MCPSettings } from "./MCPSettings";
import { HelpSettings } from "./HelpSettings";
import { MemorySettings } from "./MemorySettings";
import { PhoneSettings } from "./PhoneSettings";
import { useSettingsStore } from "@/store/settingsStore";
import type { ModelOption } from "@/config/models";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApplySystemPrompt?: (prompt: string) => Promise<void>;
  currentModel?: ModelOption | null;
  /** A section to scroll to on opening */
  focus?: "phone";
}

export function SettingsDialog({
  open,
  onOpenChange,
  onApplySystemPrompt,
  currentModel,
  focus,
}: SettingsDialogProps) {
  const { settings } = useSettingsStore();
  const [activeTab, setActiveTab] = useState("general");
  const phoneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || focus !== "phone") return;
    setActiveTab("config");
    // Once the dialog has laid out, and again after the sections above have
    // loaded and grown
    const scroll = () => phoneRef.current?.scrollIntoView({ block: "start" });
    const timers = [setTimeout(scroll, 80), setTimeout(scroll, 500)];
    return () => timers.forEach(clearTimeout);
  }, [open, focus]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto overflow-x-hidden">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>
            Customize your AI assistant's behavior and preferences
          </DialogDescription>
        </DialogHeader>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="config">Configure</TabsTrigger>
            <TabsTrigger value="help">Help</TabsTrigger>
          </TabsList>

          <TabsContent value="config" className="space-y-4 mt-4">
            <div className="space-y-3">
              <h3 className="text-sm font-semibold">Model</h3>
              <ModelSettings
                settings={settings.model}
                currentModel={currentModel}
              />
            </div>
            <div className="space-y-3 pt-5">
              <h3 className="text-sm font-semibold">Runtime</h3>
              <RuntimeSettings />
              <div className="pt-2">
                <ProfileUpdates />
              </div>
            </div>
            <div className="space-y-3 pt-5">
              <h3 className="text-sm font-semibold">System prompt</h3>
              <SystemSettings
                settings={settings.system}
                onApplySystemPrompt={onApplySystemPrompt}
              />
            </div>
            <div className="space-y-3 pt-5">
              <h3 className="text-sm font-semibold">Features</h3>
              <div className="space-y-3">
                <WebSearchSettings settings={settings.webSearch} />
                <div className="pt-2">
                  <MCPSettings
                    settings={settings.mcp}
                    currentModel={currentModel}
                  />
                </div>
              </div>
            </div>
            <div className="space-y-3 pt-5">
              <h3 className="text-sm font-semibold">Memory</h3>
              <MemorySettings />
            </div>
            <div ref={phoneRef} className="space-y-3 pt-5">
              <h3 className="text-sm font-semibold">Phone</h3>
              <PhoneSettings />
            </div>
            <div className="space-y-3 pt-5">
              <h3 className="text-sm font-semibold">Providers</h3>
              <ProvidersSettings />
            </div>
            <div className="space-y-3 pt-5">
              <h3 className="text-sm font-semibold">Privacy</h3>
              <PrivacySettings settings={settings.privacy} />
            </div>
          </TabsContent>

          <TabsContent value="help" className="space-y-4 mt-4">
            <HelpSettings />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
