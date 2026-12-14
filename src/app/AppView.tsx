/** The window: the sidebar, the library and plugins pages, and the chat */

import type { ComponentProps } from "react";
import { ChatLayout } from "../components/chat/ChatLayout";
import { Sidebar } from "../components/chat/Sidebar";
import { ChatHeader } from "../components/chat/ChatHeader";
import { ChatPlaceholder } from "../components/chat/ChatPlaceholder";
import { MessageList } from "../components/chat/MessageList";
import { ChatInput } from "../components/chat/ChatInput";
import { ToolPermissionBar } from "../components/chat/ToolPermissionBar";
import { TurnAskBar } from "../components/chat/TurnAskBar";
import { InterruptedBar } from "../components/chat/InterruptedBar";
import {
  MemoryCheckCard,
  RememberedNotice,
} from "../components/chat/MemoryCheckCard";
import { MemoryWithheldNotice } from "../components/chat/MemoryWithheldNotice";
import { StuckBar } from "../components/chat/StuckBar";
import { TeamPanel } from "../components/team/TeamPanel";
import { CodeModelHint } from "../components/chat/CodeModelHint";
import { AgentsMdHint } from "../components/chat/AgentsMdHint";
import { PlanPanel } from "../components/chat/PlanPanel";
import { ModelLibraryPage } from "../components/library/ModelLibraryPage";
import { PluginsPage } from "../components/plugins/PluginsPage";
import { editPlan } from "../handlers/sessionPlan";
import { isRuntimeAvailable } from "../config/models";
import { AppDialogs } from "./AppDialogs";
import type { AppCore } from "./useAppCore";
import type { AppSetup } from "./useAppSetup";
import type { ChatTurns } from "./useChatTurns";
import type { ModelSwitch } from "./useModelSwitch";
import type { TurnActions } from "./useTurnActions";

type BarProps = ComponentProps<typeof ToolPermissionBar>;

interface AppViewProps {
  core: AppCore;
  setup: AppSetup;
  switcher: ModelSwitch;
  turns: ChatTurns;
  actions: TurnActions;
  folderReady: boolean;
  sessionFolder: string | undefined;
  /** The Code session's folder has no AGENTS.md: offer to draft one */
  showAgentsMdHint: boolean;
  handleNew: ComponentProps<typeof Sidebar>["onNewChat"];
  approveTool: BarProps["onApprove"];
  denyTool: BarProps["onDeny"];
  handleChooseSessionFolder: () => Promise<void>;
  handleDraftAgentsMd: () => Promise<void>;
  onOpenLibrary: () => void;
}

export function AppView({
  core,
  setup,
  switcher,
  turns,
  actions,
  folderReady,
  sessionFolder,
  showAgentsMdHint,
  handleNew,
  approveTool,
  denyTool,
  handleChooseSessionFolder,
  handleDraftAgentsMd,
  onOpenLibrary,
}: AppViewProps) {
  const {
    setSettingsOpen,
    setSettingsFocus,
    activeView,
    currentModelId,
    isModelLoaded,
    isLoading,
    isLoadingModels,
    refreshInstalledModels,
    currentModel,
    error,
    warning,
    messages,
    streamingContent,
    isGenerating,
    isCodeSession,
    currentConversation,
    inputRef,
    teamFit,
    teamMode,
    modelOptions,
  } = core;
  const { currentModelConfig, pendingRequest, runningTool } = setup;
  const { selectModel } = switcher;
  const {
    teamActivity,
    handleSendMessage,
    handleStopGenerating,
    handleClearHistory,
  } = turns;
  const {
    handleResume,
    interruptedModel,
    showInterrupted,
    handleResumeInterrupted,
    dismissInterrupted,
    handleContinueTurn,
    handleEditTurn,
    handleRegenerateTurn,
    handleQueueMessage,
  } = actions;

  return (
    <ChatLayout
      sidebar={
        <Sidebar
          onNewChat={handleNew}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      }
    >
      {activeView === "library" && (
        <ModelLibraryPage
          currentModelId={currentModelId}
          isModelLoaded={isModelLoaded}
          isModelLoading={isLoading}
          onLoadModel={selectModel}
          onInstalledChange={refreshInstalledModels}
        />
      )}
      {activeView === "plugins" && (
        <PluginsPage currentModel={currentModelConfig} />
      )}
      <div
        className={
          activeView === "chat" || activeView === "code"
            ? "flex h-full"
            : "hidden"
        }
      >
        <div className="flex h-full min-w-0 flex-1 flex-col">
          <ChatHeader
            modelName={
              // A hosted model's id names its provider too: show its own name
              currentModelConfig?.runtime === "remote"
                ? currentModelConfig.displayName
                : currentModel?.name
            }
            isLoading={isLoading || isLoadingModels}
            error={error}
            warning={warning}
            onClearHistory={handleClearHistory}
            onOpenPhoneSettings={() => {
              setSettingsFocus("phone");
              setSettingsOpen(true);
            }}
          />
          {messages.length === 0 && !streamingContent ? (
            <ChatPlaceholder
              modelLoaded={isModelLoaded}
              isLoading={isLoading}
              selectedModelName={
                currentModelConfig && isRuntimeAvailable(currentModelConfig)
                  ? currentModelConfig.displayName
                  : undefined
              }
              onLoadSelected={
                currentModelConfig
                  ? () => selectModel(currentModelConfig)
                  : undefined
              }
              onOpenLibrary={onOpenLibrary}
              onPromptClick={folderReady ? handleSendMessage : undefined}
              code={
                isCodeSession
                  ? {
                      folder: currentConversation?.folder,
                      onChooseFolder: handleChooseSessionFolder,
                    }
                  : undefined
              }
            />
          ) : (
            <MessageList
              messages={messages}
              streamingContent={streamingContent}
              isGenerating={isGenerating}
              onContinue={handleContinueTurn}
              onResume={handleResume}
              onEditMessage={handleEditTurn}
              onRegenerateMessage={handleRegenerateTurn}
              runningTool={
                runningTool ??
                (teamActivity
                  ? {
                      tool: "delegate",
                      serverName: "agents",
                      target: teamActivity,
                    }
                  : null)
              }
            />
          )}
          {isCodeSession && currentConversation?.plan && (
            <PlanPanel
              plan={currentConversation.plan}
              onChange={(steps) => void editPlan(steps)}
            />
          )}
          <ToolPermissionBar
            request={pendingRequest}
            onApprove={approveTool}
            onDeny={denyTool}
          />
          <TurnAskBar />
          <InterruptedBar
            show={!isGenerating && showInterrupted}
            model={interruptedModel?.displayName}
            onContinue={() => void handleResumeInterrupted()}
            onDismiss={dismissInterrupted}
          />
          <StuckBar isGenerating={isGenerating} />
          {!isGenerating && !pendingRequest && <MemoryCheckCard />}
          <RememberedNotice />
          <MemoryWithheldNotice model={currentModelConfig} />
          {showAgentsMdHint && sessionFolder && (
            <AgentsMdHint
              key={sessionFolder}
              folder={sessionFolder}
              onDraft={() => void handleDraftAgentsMd()}
            />
          )}
          {isCodeSession && isModelLoaded && (
            <CodeModelHint
              currentModelId={currentModelId}
              models={modelOptions}
              onLoad={selectModel}
            />
          )}
          <ChatInput
            ref={inputRef}
            onSend={handleSendMessage}
            onQueue={handleQueueMessage}
            isGenerating={isGenerating}
            onStop={handleStopGenerating}
            disabled={!isModelLoaded || !folderReady}
            showFolder={isCodeSession}
            teamAvailability={teamFit}
            modelId={currentModelId}
            modelName={currentModelConfig?.displayName}
            models={modelOptions}
            onSelectModel={selectModel}
            isModelLoading={isLoading}
            isModelLoaded={isModelLoaded}
            onOpenLibrary={onOpenLibrary}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        </div>
        {isCodeSession && (
          <TeamPanel
            conversationId={currentConversation?.id}
            teamMode={teamMode}
          />
        )}
      </div>

      <AppDialogs
        core={core}
        switcher={switcher}
        currentModelConfig={currentModelConfig}
      />
    </ChatLayout>
  );
}
