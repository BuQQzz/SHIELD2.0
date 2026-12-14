/** What the phone asks the desktop for: chats, one chat, projects, folders it knows */

import os from "os";
import path from "path";
import type { ConversationStorageService } from "../../services/ConversationStorageService.js";
import type { ProjectStorageService } from "../../services/ProjectStorageService.js";
import type { ChatGet, ChatsList, PcFrame } from "../../gateway/protocol.js";
import { windowsDrives } from "../../gateway/folders.js";
import {
  listedFor,
  toChatSummary,
  toPhonePlan,
  toPhoneMessages,
  type SavedMessage,
} from "../../../src/phone/chatView.js";

const PAGE = 50;

/** A page of chats, filtered as the phone asked; `syncChats` off lists only chats started on the phone */
export async function listChats(
  storage: ConversationStorageService,
  req: ChatsList,
  syncChats: boolean
): Promise<PcFrame> {
  const { conversations } = await storage.listConversations();
  const q = req.query?.trim().toLowerCase();
  const items = conversations
    .filter((c) => listedFor(req, c))
    .filter((c) => syncChats || c.origin === "phone")
    .filter(
      (c) =>
        !q ||
        c.title.toLowerCase().includes(q) ||
        c.preview.toLowerCase().includes(q)
    );
  const start = req.cursor ? Math.max(0, Number(req.cursor) || 0) : 0;
  const limit = req.limit ?? PAGE;
  const page = items.slice(start, start + limit);
  const next = start + limit < items.length ? String(start + limit) : undefined;
  return {
    type: "chats",
    requestId: req.requestId,
    items: page.map(toChatSummary),
    ...(next ? { nextCursor: next } : {}),
  };
}

/** One chat with its messages, and its plan for a code session */
export async function getChat(
  storage: ConversationStorageService,
  req: ChatGet
): Promise<PcFrame> {
  // The id names a file: nothing that could step out of the folder
  const conv =
    /^[\w.-]+$/.test(req.chatId) && !req.chatId.includes("..")
      ? (await storage.loadConversation(req.chatId)).conversation
      : undefined;
  if (!conv) {
    return {
      type: "error",
      requestId: req.requestId,
      code: "not_found",
      message: "That chat isn't on the desktop anymore.",
    };
  }
  const messages = toPhoneMessages(conv.messages as unknown as SavedMessage[]);
  const lastReply = [...messages].reverse().find((m) => m.role === "assistant");
  return {
    type: "chat",
    requestId: req.requestId,
    chat: toChatSummary({
      id: conv.id,
      title: conv.title,
      updatedAt: conv.updatedAt,
      origin: conv.origin,
      permissionMode: conv.permissionMode,
      kind: conv.kind,
      projectId: conv.projectId,
      folder: conv.folder,
      preview: lastReply?.text,
    }),
    messages,
    ...(conv.kind === "code" && toPhonePlan(conv.plan)
      ? { plan: toPhonePlan(conv.plan) }
      : {}),
  };
}

/** The desktop's projects, by name */
export async function listProjects(
  projects: ProjectStorageService,
  requestId: string
): Promise<PcFrame> {
  return {
    type: "projects",
    requestId,
    items: (await projects.list())
      .map((p) => ({
        id: p.id,
        name: p.name,
        ...(p.folder ? { folder: p.folder } : {}),
      }))
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      ),
  };
}

/** The folder picker's starting points: home, drives, and the folders of projects and recent sessions */
export async function knownFolders(
  projects: ProjectStorageService,
  storage: ConversationStorageService
) {
  // Projects first, then the folders of recent sessions
  const known: { name: string; path: string }[] = [];
  for (const p of await projects.list())
    if (p.folder) known.push({ name: p.name, path: p.folder });
  const { conversations } = await storage.listConversations();
  for (const c of conversations)
    if (c.kind === "code" && c.folder)
      known.push({
        name: path.basename(c.folder) || c.folder,
        path: c.folder,
      });
  return {
    home: os.homedir(),
    drives: process.platform === "win32" ? await windowsDrives() : [],
    known: known.slice(0, 30),
  };
}
