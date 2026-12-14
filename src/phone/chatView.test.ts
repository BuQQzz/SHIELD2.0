import { describe, expect, it } from "vitest";
import { listedFor, toChatSummary, toPhonePlan } from "./chatView";

describe("listedFor", () => {
  const chat = {};
  const projectChat = { kind: "chat", projectId: "p1" };
  const session = { kind: "code", projectId: "p1" };
  const looseSession = { kind: "code" };

  it("gives a phone from before Code only chats outside projects", () => {
    const req = {};
    expect(listedFor(req, chat)).toBe(true);
    expect(listedFor(req, projectChat)).toBe(false);
    expect(listedFor(req, session)).toBe(false);
  });

  it("lists every chat, or one project's, for kind chat", () => {
    expect(listedFor({ kind: "chat" }, chat)).toBe(true);
    expect(listedFor({ kind: "chat" }, projectChat)).toBe(true);
    expect(listedFor({ kind: "chat" }, session)).toBe(false);
    expect(listedFor({ kind: "chat", projectId: "p1" }, chat)).toBe(false);
    expect(listedFor({ kind: "chat", projectId: "p1" }, projectChat)).toBe(
      true
    );
  });

  it("lists code sessions, or one project's, for kind code", () => {
    expect(listedFor({ kind: "code" }, session)).toBe(true);
    expect(listedFor({ kind: "code" }, looseSession)).toBe(true);
    expect(listedFor({ kind: "code" }, chat)).toBe(false);
    expect(listedFor({ kind: "code", projectId: "p1" }, looseSession)).toBe(
      false
    );
  });
});

describe("toChatSummary", () => {
  const base = { id: "c1", title: "Fix", updatedAt: "2026-12-13T20:00:00Z" };

  it("marks a code session with its folder and project", () => {
    expect(
      toChatSummary({
        ...base,
        kind: "code",
        projectId: "p1",
        folder: "C:\\site",
      })
    ).toMatchObject({ kind: "code", projectId: "p1", folder: "C:\\site" });
  });

  it("leaves a chat as phones before Code saw it", () => {
    const summary = toChatSummary({ ...base, kind: "chat", folder: "C:\\x" });
    expect(summary).not.toHaveProperty("kind");
    expect(summary).not.toHaveProperty("folder");
  });
});

describe("toPhonePlan", () => {
  it("keeps steps and the note, dropping what isn't a step", () => {
    expect(
      toPhonePlan({
        steps: [
          { step: "Read", status: "completed" },
          { step: "Odd", status: "skipped" },
          { status: "pending" },
          { step: "Fix", status: "in_progress" },
        ],
        note: "  Nearly there ",
        updatedAt: "2026-12-13T20:00:00Z",
        by: "model",
      })
    ).toEqual({
      steps: [
        { step: "Read", status: "completed" },
        { step: "Fix", status: "in_progress" },
      ],
      note: "Nearly there",
    });
  });

  it("has no plan for nothing, or no steps", () => {
    expect(toPhonePlan(undefined)).toBeUndefined();
    expect(toPhonePlan({ steps: [] })).toBeUndefined();
    expect(toPhonePlan("plan")).toBeUndefined();
  });
});
