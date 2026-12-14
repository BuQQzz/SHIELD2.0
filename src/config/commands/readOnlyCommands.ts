/** Commands that only read: PowerShell, git and POSIX */

import { leavesFolder } from "./folderPaths";

/** PowerShell commands and aliases that only read or reshape output */
const READ_ONLY_COMMANDS = new Set([
  "get-childitem",
  "gci",
  "ls",
  "dir",
  "get-content",
  "gc",
  "cat",
  "type",
  "select-string",
  "sls",
  "get-item",
  "gi",
  "test-path",
  "resolve-path",
  "get-location",
  "gl",
  "pwd",
  "get-filehash",
  "split-path",
  "join-path",
  "get-command",
  "gcm",
  "get-date",
  "measure-object",
  "measure",
  "select-object",
  "select",
  "sort-object",
  "sort",
  "where-object",
  "where",
  "group-object",
  "group",
  "get-unique",
  "format-table",
  "ft",
  "format-list",
  "fl",
  "format-wide",
  "fw",
  "out-string",
  "write-output",
  "echo",
]);

/** git subcommands that only read, with any arguments except those below */
const GIT_READS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "blame",
  "ls-files",
  "rev-parse",
  "grep",
  "shortlog",
  "describe",
]);

/**
 * Options that write a file or start another program: --output writes the
 * diff to a file; grep's -O opens the matches in a pager program.
 */
const GIT_UNSAFE_OPTION = /^(--output|--ext-diff|--open-files-in-pager|-O)/;

/** `git branch` only lists with these; any other argument creates or deletes */
const GIT_BRANCH_LIST_FLAGS = new Set([
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "--show-current",
]);

function isReadOnlyGit(words: string[]): boolean {
  let rest = words.slice(1);
  if (rest[0] === "--no-pager") rest = rest.slice(1);
  // Global options (-C, -c, --git-dir...) come before the subcommand
  const [sub, ...args] = rest;
  if (!sub) return false;
  if (sub === "--version") return args.length === 0;
  if (args.some((arg) => GIT_UNSAFE_OPTION.test(arg))) return false;
  if (GIT_READS.has(sub)) return true;
  if (sub === "branch") {
    const listing = args.includes("--list") || args.includes("-l");
    return args.every(
      (arg) =>
        GIT_BRANCH_LIST_FLAGS.has(arg) ||
        arg === "--list" ||
        arg === "-l" ||
        (listing && !arg.startsWith("-"))
    );
  }
  if (sub === "remote")
    return args.every((arg) => /^(-v|--verbose)$/.test(arg));
  if (sub === "stash") return args[0] === "list";
  return false;
}

export function isReadOnlyStage(words: string[]): boolean {
  const [name, ...args] = words;
  if (!name) return false;
  const command = name.toLowerCase();
  if (words.some((word) => leavesFolder(word))) return false;
  if (command === "git") return isReadOnlyGit(words);
  if (command === "npm")
    return args.length === 1 && /^(ls|list)$/.test(args[0]!);
  if (READ_ONLY_COMMANDS.has(command)) return true;
  // "node --version": a program on the PATH asked only for its version
  return (
    /^[a-z][\w.-]*$/i.test(name) && args.length === 1 && args[0] === "--version"
  );
}

/**
 * Commands that only read when run in sh, with the options that make them
 * write or wait checked in `isReadOnlyPosixStage`. Not `find` (-delete,
 * -exec), `tree` (-o), `date` (-s), `rg` (--pre) or `xargs`.
 */
const POSIX_READ_ONLY = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "pwd",
  "echo",
  "stat",
  "which",
  "sort",
  "uniq",
  "cut",
  "diff",
  "basename",
  "dirname",
  "realpath",
]);

export function isReadOnlyPosixStage(
  words: string[],
  folder?: string
): boolean {
  const [name, ...args] = words;
  if (!name) return false;
  if (words.some((word) => leavesFolder(word, folder, true))) return false;
  if (name === "git") return isReadOnlyGit(words);
  if (name === "npm") return args.length === 1 && /^(ls|list)$/.test(args[0]!);
  // sed can write (-i, w) and run commands (e): only "sed -n 'N,Mp' FILE...",
  // which Bonsai 2 used to look at a few lines (4 times in one session)
  if (name === "sed") {
    const [quiet, script, ...files] = args;
    return (
      quiet === "-n" &&
      /^(\d+|\$)(,(\d+|\$))?p$/.test(script ?? "") &&
      files.every((file) => !file.startsWith("-"))
    );
  }
  if (POSIX_READ_ONLY.has(name)) {
    // sort -o FILE and --output write a file; --compress-program runs one
    if (name === "sort") {
      return !args.some(
        (a) => /^-[^-]*o/.test(a) || /^--(output|compress)/.test(a)
      );
    }
    // tail -f never ends; it would only be stopped by the timeout
    if (name === "tail") {
      return !args.some(
        (a) => /^-[^-]*[fF]/.test(a) || /^--(follow|retry)/.test(a)
      );
    }
    // uniq INPUT OUTPUT writes OUTPUT
    if (name === "uniq") {
      return args.filter((a) => !a.startsWith("-")).length <= 1;
    }
    return true;
  }
  return (
    /^[a-z][\w.-]*$/i.test(name) && args.length === 1 && args[0] === "--version"
  );
}
