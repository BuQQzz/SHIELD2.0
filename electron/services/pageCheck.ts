/**
 * Page check: load a web page the model wrote in a hidden window and report
 * what goes wrong as it loads. A syntax check passes a page that throws on
 * its first line: in g21 step 1 Bonsai 2 checked spend.html's script with
 * `new Function`, and the page threw "(d.getMonth(...) + 1).padStart is not
 * a function" as it opened (2026-11-11).
 *
 * The window is sandboxed, never shown, in its own in-memory session with
 * fresh storage (a first visit), and reaches nothing beyond local files:
 * other requests, new windows and navigation away are refused.
 */

import { BrowserWindow, session } from "electron";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { FAINT_TEXT } from "./page-check/faintText.js";
import { phoneFit, type PhoneFit } from "./page-check/phoneFit.js";
import {
  LOCAL_SCRIPTS,
  NO_STYLES,
  REPEATED_IDS,
  stylesheetsNear,
} from "./page-check/pageParts.js";

/** How long the page runs after it loads, for timers and late errors */
const SETTLE_MS = 1500;
/** The whole check, at most */
const LIMIT_MS = 10_000;
const MAX_ERRORS = 5;

/** What a check found */
export interface PageReport {
  errors: string[];
  blocked: string[];
  /** Set when the page has text but no styles at all */
  unstyled?: {
    /** Stylesheets next to the page that it does not load */
    css: string[];
  };
  /** Left out when the page has no design, or could not be measured */
  phone?: PhoneFit;
  /** Names of the script files on this computer that the page loads */
  scripts?: string[];
  /** Ids on more than one element: often a part of the page added twice */
  repeated?: string[];
  /** Text one can hardly see: element, its colour, the colour behind it */
  faint?: [string, string, string][];
}

/** Addresses the check in progress refused */
let blocked: string[] = [];
/** One check at a time */
let queue: Promise<unknown> = Promise.resolve();
let checks = 0;

/**
 * A new in-memory session for each check, so each page starts with empty
 * storage. Clearing one shared session between checks made the next one
 * fail to load its file (ERR_FAILED).
 */
function pageSession(): Electron.Session {
  const ses = session.fromPartition(`shield-page-check-${++checks}`);
  ses.webRequest.onBeforeRequest((details, callback) => {
    const local = /^(file|data|blob|about|devtools):/i.test(details.url);
    if (!local && !blocked.includes(details.url)) blocked.push(details.url);
    callback({ cancel: !local });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false)
  );
  return ses;
}

/**
 * What goes wrong as an .html file loads: its errors, and the addresses
 * outside the computer it tried to reach (refused here, so errors that
 * follow may come from that). Empty when nothing did.
 */
export function checkPage(file: string): Promise<PageReport> {
  const run = queue.then(() => checkOne(file));
  queue = run.catch(() => {});
  return run;
}

async function checkOne(file: string): Promise<PageReport> {
  if (
    !path.isAbsolute(file) ||
    !/\.html?$/i.test(file) ||
    !fs.existsSync(file)
  ) {
    return { errors: [], blocked: [] };
  }
  const ses = pageSession();
  blocked = [];
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 800,
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Hidden windows are throttled; the page should run as if open
      backgroundThrottling: false,
    },
  });
  const errors: string[] = [];
  let noStyles = false;
  let phone: PhoneFit | undefined;
  let scripts: string[] = [];
  let repeated: string[] = [];
  let faint: [string, string, string][] = [];
  const add = (text: string) => {
    if (errors.length < MAX_ERRORS && !errors.includes(text)) errors.push(text);
  };
  const url = pathToFileURL(file).href;
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, target) => {
    if (!target.startsWith("file:")) event.preventDefault();
  });
  contents.on("console-message", (event) => {
    const { level, message, lineNumber, sourceId } = event as unknown as {
      level: string;
      message: string;
      lineNumber?: number;
      sourceId?: string;
    };
    // The refusals are reported once, as blocked addresses
    if (level !== "error" || /ERR_BLOCKED_BY_CLIENT/.test(message)) return;
    const where =
      sourceId && lineNumber
        ? ` (${path.basename(sourceId)}, line ${lineNumber})`
        : "";
    add(`${message}${where}`);
  });
  contents.on("did-fail-load", (_event, code, description, failedUrl) => {
    // A refused request (ours) is reported as a blocked address
    if (code !== -3 && code !== -20)
      add(`Failed to load ${failedUrl}: ${description}`);
  });
  contents.on("render-process-gone", (_event, details) => {
    add(`The page's process stopped: ${details.reason}`);
  });
  try {
    await Promise.race([
      win
        .loadURL(url)
        .then(() => new Promise((r) => setTimeout(r, SETTLE_MS)))
        .then(() => contents.executeJavaScript(LOCAL_SCRIPTS))
        .then((names) => {
          scripts = names as string[];
          return contents.executeJavaScript(REPEATED_IDS);
        })
        .then((ids) => {
          repeated = ids as string[];
          return contents.executeJavaScript(NO_STYLES);
        })
        .then((none) => {
          noStyles = none === true;
          return noStyles ? [] : contents.executeJavaScript(FAINT_TEXT);
        })
        .then((texts) => {
          faint = texts as [string, string, string][];
          return noStyles ? undefined : phoneFit(contents);
        })
        .then((fit) => {
          phone = fit;
        }),
      new Promise((r) => setTimeout(r, LIMIT_MS)),
    ]);
  } catch (error) {
    add(error instanceof Error ? error.message : String(error));
  } finally {
    // The next check starts once this window is gone: one started sooner
    // failed to load its file (ERR_FAILED)
    if (!win.isDestroyed()) {
      const closed = new Promise((r) => win.once("closed", r));
      win.destroy();
      await closed;
    }
  }
  const css = noStyles ? stylesheetsNear(file) : [];
  return {
    errors,
    blocked: blocked.slice(0, MAX_ERRORS),
    // A refused address may hold the design (a CDN's), unless there is a
    // stylesheet here that the page leaves out
    ...(noStyles && (css.length > 0 || blocked.length === 0)
      ? { unstyled: { css } }
      : {}),
    ...(phone ? { phone } : {}),
    ...(scripts.length > 0 ? { scripts } : {}),
    ...(repeated.length > 0 ? { repeated } : {}),
    ...(faint.length > 0 ? { faint } : {}),
  };
}
