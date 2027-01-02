import { ipcRenderer } from "electron";
import type {
  Conversation,
  ConversationMetadata,
} from "../../src/types/conversation";
import type { ProvidersAPI } from "../../src/types/electron";
import type { PageReport } from "../services/pageCheck";

export interface ConversationAPI {
  save: (
    conversation: Conversation
  ) => Promise<{ success: boolean; error?: string }>;
  load: (
    conversationId: string
  ) => Promise<{ conversation?: Conversation; error?: string }>;
  list: () => Promise<{
    conversations: ConversationMetadata[];
    error?: string;
  }>;
  delete: (
    conversationId: string
  ) => Promise<{ success: boolean; error?: string }>;
  search: (
    query: string
  ) => Promise<{ conversations: ConversationMetadata[]; error?: string }>;
  /** Put a saved conversation under a project, or out of any (null) */
  setProject: (
    conversationId: string,
    projectId: string | null
  ) => Promise<{ success: boolean; error?: string }>;
  listProjects: () => Promise<{ projects: Project[] }>;
  saveProject: (
    project: Project
  ) => Promise<{ success: boolean; project?: Project; error?: string }>;
  /** The project goes; its conversations stay, outside any project */
  deleteProject: (
    projectId: string
  ) => Promise<{ success: boolean; moved?: number; error?: string }>;
  /** A project folder's AGENTS.md, from the repository root down to it */
  projectInstructions: (folder: string) => Promise<{
    files: string[];
    text: string;
    truncated: boolean;
    /** Its file tree, for the prompt */
    listing?: string[];
  }>;
  /** What SHIELD sees of a project, for drafting AGENTS.md */
  projectFacts: (folder: string) => Promise<string>;
  checkPage: (file: string) => Promise<PageReport>;
}

interface Project {
  id: string;
  name: string;
  folder?: string;
  createdAt: string;
  updatedAt: string;
}

export const conversationAPI: ConversationAPI = {
  save: (conversation) =>
    ipcRenderer.invoke("conversations:save", conversation),
  load: (conversationId) =>
    ipcRenderer.invoke("conversations:load", conversationId),
  list: () => ipcRenderer.invoke("conversations:list"),
  delete: (conversationId) =>
    ipcRenderer.invoke("conversations:delete", conversationId),
  search: (query) => ipcRenderer.invoke("conversations:search", query),
  setProject: (conversationId, projectId) =>
    ipcRenderer.invoke("conversations:set-project", conversationId, projectId),
  listProjects: () => ipcRenderer.invoke("projects:list"),
  saveProject: (project) => ipcRenderer.invoke("projects:save", project),
  deleteProject: (projectId) =>
    ipcRenderer.invoke("projects:delete", projectId),
  projectInstructions: (folder) =>
    ipcRenderer.invoke("project:instructions", folder),
  projectFacts: (folder) => ipcRenderer.invoke("project:facts", folder),
  checkPage: (file) => ipcRenderer.invoke("project:check-page", file),
};

export const providersAPI: ProvidersAPI = {
  list: () => ipcRenderer.invoke("providers:list"),
  save: (input, apiKey) => ipcRenderer.invoke("providers:save", input, apiKey),
  remove: (id) => ipcRenderer.invoke("providers:remove", id),
  models: (id) => ipcRenderer.invoke("providers:models", id),
  allowModel: (id, modelId, allowed) =>
    ipcRenderer.invoke("providers:allow-model", id, modelId, allowed),
  shareMemory: (id, modelId, shared) =>
    ipcRenderer.invoke("providers:share-memory", id, modelId, shared),
};
