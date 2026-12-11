import { beforeEach, describe, expect, it, vi } from "vitest";
import { useConversationStore } from "./conversation-store";
import { useSettingsStore } from "../store/settingsStore";
import type { Conversation } from "../types/conversation";

const saved: Record<string, Conversation> = {};
const api = {
  save: vi.fn(async (c: Conversation) => {
    saved[c.id] = c;
    return { success: true };
  }),
  load: vi.fn(async (id: string) => ({ conversation: saved[id] })),
  list: vi.fn(async () => ({ conversations: [] })),
};

beforeEach(() => {
  for (const k of Object.keys(saved)) delete saved[k];
  vi.clearAllMocks();
  (globalThis as unknown as { window: unknown }).window = {
    conversations: api,
  };
  useConversationStore.setState({
    currentConversation: null,
    conversations: [],
  });
  const s = useSettingsStore.getState().settings;
  useSettingsStore.setState({
    settings: { ...s, mcp: { ...s.mcp, mode: "auto" } },
  });
});

const chat = (id: string, messages = 0): Conversation => ({
  id,
  title: id,
  messages: Array.from({ length: messages }, (_, i) => ({
    id: `m${i}`,
    role: "user" as const,
    content: "hi",
    timestamp: new Date(),
  })),
  createdAt: new Date(),
  updatedAt: new Date(2026, 0, 1),
});

describe("per-chat permission modes", () => {
  it("starts a new chat with the default from Settings", () => {
    useConversationStore.getState().createNewConversation("New Chat");
    expect(
      useConversationStore.getState().currentConversation?.permissionMode
    ).toBe("auto");
  });

  it("changes the open chat in place and saves it once it has messages", async () => {
    useConversationStore.setState({ currentConversation: chat("c1", 1) });
    expect(
      await useConversationStore.getState().setPermissionMode("c1", "plan")
    ).toBe(true);
    const open = useConversationStore.getState().currentConversation!;
    expect(open.permissionMode).toBe("plan");
    // A mode change is not new activity: the chat keeps its place in the list
    expect(open.updatedAt).toEqual(new Date(2026, 0, 1));
    expect(saved.c1?.permissionMode).toBe("plan");
  });

  it("doesn't save an empty chat", async () => {
    useConversationStore.setState({ currentConversation: chat("c1") });
    await useConversationStore.getState().setPermissionMode("c1", "readonly");
    expect(
      useConversationStore.getState().currentConversation?.permissionMode
    ).toBe("readonly");
    expect(api.save).not.toHaveBeenCalled();
  });

  it("changes a chat that isn't open on disk, and reports one that's gone", async () => {
    saved.c2 = chat("c2", 2);
    useConversationStore.setState({ currentConversation: chat("c1", 1) });
    expect(
      await useConversationStore.getState().setPermissionMode("c2", "ask")
    ).toBe(true);
    expect(saved.c2.permissionMode).toBe("ask");
    expect(
      useConversationStore.getState().currentConversation?.permissionMode
    ).toBeUndefined();
    expect(
      await useConversationStore.getState().setPermissionMode("gone", "ask")
    ).toBe(false);
  });
});
