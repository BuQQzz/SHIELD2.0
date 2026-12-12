/**
 * Watches Tailscale while the phone gateway is on, so the desktop can say
 * when the phone can't reach this PC away from home, and start it.
 *
 * On Windows the Tailscale service runs at boot, but it stays idle
 * ("NoState") until the tray app starts and tells it to connect. After a
 * restart the tray app sometimes doesn't start, so the phone can't connect
 * until someone opens it. SHIELD opens it once, by itself, in that case only.
 * A Tailscale the user turned off or signed out of is left alone.
 */
import { execFile, spawn } from "child_process";
import fs from "fs";
import path from "path";

export type TailscaleState =
  /** Not installed: the phone works on home Wi-Fi only */
  | "missing"
  /** Connected to the tailnet */
  | "running"
  /** Connecting */
  | "starting"
  /** Installed but idle: the tray app isn't running, or the service is down */
  | "not-started"
  /** The user disconnected it */
  | "stopped"
  /** Signed out, or waiting for an admin to approve this PC */
  | "needs-login";

export interface TailscaleStatus {
  state: TailscaleState;
  /** When it last changed or was checked, for the UI */
  checkedAt: number;
}

export interface TailscalePaths {
  cli: string | null;
  /** The Windows tray app, which tells the service to connect */
  tray: string | null;
}

export function findTailscale(
  env: NodeJS.ProcessEnv = process.env,
  exists = fs.existsSync
): TailscalePaths {
  if (process.platform !== "win32") return { cli: "tailscale", tray: null };
  const dirs = [
    env.ProgramFiles,
    env["ProgramFiles(x86)"],
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs"),
  ]
    .filter((d): d is string => Boolean(d))
    .map((d) => path.join(d, "Tailscale"));
  const pick = (name: string) =>
    dirs.map((d) => path.join(d, name)).find((p) => exists(p)) ?? null;
  return { cli: pick("tailscale.exe"), tray: pick("tailscale-ipn.exe") };
}

/** Tailscale's BackendState, as SHIELD shows it */
export function toState(backendState: string | undefined): TailscaleState {
  switch (backendState) {
    case "Running":
      return "running";
    case "Starting":
      return "starting";
    case "Stopped":
      return "stopped";
    case "NeedsLogin":
    case "NeedsMachineAuth":
      return "needs-login";
    default:
      return "not-started";
  }
}

type Run = (file: string, args: string[]) => Promise<string>;

const runFile: Run = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: 5000, windowsHide: true },
      (error, stdout) => {
        // `status` exits non-zero when stopped but still prints the JSON
        if (stdout && stdout.trim().startsWith("{")) return resolve(stdout);
        if (error) return reject(error);
        resolve(stdout);
      }
    );
  });

const openDetached = (file: string) => {
  const child = spawn(file, [], {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  child.on("error", (e) =>
    console.error("[tailscale] couldn't open the tray app:", e.message)
  );
  child.unref();
};

/** Whether the Windows tray app is already running */
const trayRunning = (): Promise<boolean> =>
  new Promise((resolve) => {
    if (process.platform !== "win32") return resolve(false);
    execFile(
      "tasklist",
      ["/FI", "IMAGENAME eq tailscale-ipn.exe", "/NH"],
      { timeout: 5000, windowsHide: true },
      (error, stdout) =>
        resolve(!error && /tailscale-ipn\.exe/i.test(stdout ?? ""))
    );
  });

export interface TailscaleWatcherOptions {
  paths?: TailscalePaths;
  run?: Run;
  open?: (file: string) => void;
  /** Whether the tray app is already running; it isn't opened twice */
  isTrayRunning?: () => Promise<boolean>;
  /** How often to check while watching */
  intervalMs?: number;
  onChange?: (status: TailscaleStatus) => void;
}

export class TailscaleWatcher {
  private readonly paths: TailscalePaths;
  private readonly run: Run;
  private readonly open: (file: string) => void;
  private readonly isTrayRunning: () => Promise<boolean>;
  private readonly intervalMs: number;
  private readonly onChange?: (status: TailscaleStatus) => void;
  private timer: NodeJS.Timeout | null = null;
  private current: TailscaleStatus;
  private autoStarted = false;
  private checking: Promise<TailscaleStatus> | null = null;
  /** The last check got an answer from the service (not an error or timeout) */
  private answered = false;

  constructor(options: TailscaleWatcherOptions = {}) {
    this.paths = options.paths ?? findTailscale();
    this.run = options.run ?? runFile;
    this.open = options.open ?? openDetached;
    this.isTrayRunning = options.isTrayRunning ?? trayRunning;
    this.intervalMs = options.intervalMs ?? 20_000;
    this.onChange = options.onChange;
    this.current = {
      state: this.paths.cli ? "not-started" : "missing",
      checkedAt: 0,
    };
  }

  get status(): TailscaleStatus {
    return this.current;
  }

  /** Checks now and then every interval; opens the tray app once if it's idle */
  watch(): void {
    if (this.timer || !this.paths.cli) return;
    void this.check().then((s) => this.maybeAutoStart(s));
    this.timer = setInterval(
      () => void this.check().then((s) => this.maybeAutoStart(s)),
      this.intervalMs
    );
  }

  unwatch(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  check(): Promise<TailscaleStatus> {
    if (!this.paths.cli) return Promise.resolve(this.current);
    this.checking ??= this.run(this.paths.cli, [
      "status",
      "--json",
      "--peers=false",
    ])
      .then((out) => {
        const state = toState(
          (JSON.parse(out) as { BackendState?: string }).BackendState
        );
        this.answered = true;
        return state;
      })
      // The CLI is there but the service doesn't answer, or not in time
      .catch(() => {
        this.answered = false;
        return "not-started" as const;
      })
      .then((state) => this.set(state))
      .finally(() => {
        this.checking = null;
      });
    return this.checking;
  }

  /**
   * The user asked to start it. Idle or signed out: open the tray app, which
   * connects or asks to sign in. Turned off: reconnect.
   */
  async start(): Promise<TailscaleStatus> {
    const before = await this.check();
    if (before.state === "running" || before.state === "missing") return before;
    if (before.state === "stopped" && this.paths.cli) {
      try {
        await this.run(this.paths.cli, ["up"]);
      } catch (e) {
        console.error(
          "[tailscale] `tailscale up` failed:",
          (e as Error).message
        );
        if (this.paths.tray) this.open(this.paths.tray);
      }
    } else if (this.paths.tray) {
      this.open(this.paths.tray);
    } else if (this.paths.cli) {
      await this.run(this.paths.cli, ["up"]).catch(() => undefined);
    }
    return this.settle();
  }

  /** Checks a few times while it connects */
  private async settle(): Promise<TailscaleStatus> {
    let s = this.current;
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      s = await this.check();
      if (s.state === "running" || s.state === "needs-login") break;
    }
    return s;
  }

  /**
   * Opens the tray app only when the service itself says it's idle. A check
   * that failed or timed out (common while Windows is still starting up)
   * proves nothing, and opening the tray app while Tailscale is connecting
   * changes the network under SHIELD's window as it loads.
   */
  private async maybeAutoStart(s: TailscaleStatus): Promise<void> {
    if (this.autoStarted || s.state !== "not-started" || !this.paths.tray)
      return;
    if (!this.answered) return;
    this.autoStarted = true;
    if (await this.isTrayRunning()) return;
    console.log(
      "[tailscale] idle after start-up; opening the tray app so the phone can connect"
    );
    this.open(this.paths.tray);
    void this.settle();
  }

  private set(state: TailscaleState): TailscaleStatus {
    const changed = state !== this.current.state;
    this.current = { state, checkedAt: Date.now() };
    if (changed) this.onChange?.(this.current);
    return this.current;
  }
}
