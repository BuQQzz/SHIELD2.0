/** What a call waiting for permission will do: the change, script or text it proposes */

import { useState } from "react";
import type { ChangePreview } from "@/utils/changePreview";

/** Shorten a long path from the left so the filename stays visible */
function shortenPath(path: string, max = 52): string {
  if (path.length <= max) return path;
  return `...${path.slice(-(max - 3))}`;
}

/**
 * A path that shortens its folders and always keeps the file name: the end
 * is what tells the user which file the call touches
 */
export function PathText({
  path,
  className,
}: {
  path: string;
  className?: string;
}) {
  const short = shortenPath(path);
  const cut = Math.max(short.lastIndexOf("/"), short.lastIndexOf("\\")) + 1;
  return (
    <span
      className={`flex min-w-0 text-xs text-muted-foreground ${className ?? ""}`}
      title={path}
    >
      <span className="min-w-0 truncate">{short.slice(0, cut)}</span>
      <span className="shrink-0">{short.slice(cut)}</span>
    </span>
  );
}

/** What an edit or a write will do to the file, as the lines in and out */
export function ChangeView({ change }: { change: ChangePreview }) {
  const line = (text: string, sign: "-" | "+", key: string) => (
    <div
      key={key}
      className={
        sign === "-"
          ? "bg-red-500/10 text-red-700 dark:text-red-300"
          : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
      }
    >
      <span className="select-none pr-1.5 opacity-60">{sign}</span>
      {text || " "}
    </div>
  );
  const more = (count: number, what: string) =>
    count > 0 ? (
      <div className="text-muted-foreground">
        … {count} more {what} line{count === 1 ? "" : "s"}
      </div>
    ) : null;

  return (
    <div className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-background/70 px-2 py-1 font-mono text-[11px] leading-snug">
      {change.kind === "write" ? (
        <>
          <div className="text-muted-foreground">
            New content, {change.chars.toLocaleString()} characters
          </div>
          {change.lines.map((text, i) => line(text, "+", `w${i}`))}
          {more(change.hiddenLines, "")}
        </>
      ) : (
        <>
          {change.edits.map((edit, index) => (
            <div key={index} className={index > 0 ? "mt-1.5" : undefined}>
              {edit.removed.map((text, i) => line(text, "-", `r${i}`))}
              {more(edit.hiddenRemoved, "removed")}
              {edit.added.map((text, i) => line(text, "+", `a${i}`))}
              {more(edit.hiddenAdded, "added")}
            </div>
          ))}
          {change.moreEdits > 0 && (
            <div className="mt-1 text-muted-foreground">
              … and {change.moreEdits} more change
              {change.moreEdits === 1 ? "" : "s"}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * A script the command runs that the model wrote itself. Approving the
 * command approves whatever is in it, so it can be read first.
 */
export function ModelScript({
  script,
}: {
  script: { path: string; content?: string };
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 text-amber-600 dark:text-amber-400">
        <span>Runs {script.path}, which the model wrote in this session.</span>
        {script.content !== undefined && (
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "Hide script" : "Show script"}
          </button>
        )}
      </div>
      {open && script.content !== undefined && (
        <pre className="mt-1 max-h-64 overflow-auto rounded bg-background/70 px-2 py-1 font-mono text-[11px] leading-snug">
          {script.content}
        </pre>
      )}
    </div>
  );
}

/**
 * The text a change to AGENTS.md would write: it is read into every future
 * session in this project, so it can be read before it is approved.
 */
export function ProposedText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 text-amber-600 dark:text-amber-400">
        <span>SHIELD reads this file into every session in this project.</span>
        <button
          type="button"
          className="underline underline-offset-2 hover:text-foreground"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Hide the new text" : "Show the new text"}
        </button>
      </div>
      {open && (
        <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-background/70 px-2 py-1 font-mono text-[11px] leading-snug">
          {text}
        </pre>
      )}
    </div>
  );
}
