import { afterEach, describe, expect, it, vi } from "vitest";
import { TailscaleWatcher, toState, type TailscalePaths } from "./tailscale";

const paths: TailscalePaths = {
  cli: "tailscale.exe",
  tray: "tailscale-ipn.exe",
};
const status = (state: string) => JSON.stringify({ BackendState: state });

afterEach(() => vi.useRealTimers());

describe("toState", () => {
  it("maps Tailscale's backend states", () => {
    expect(toState("Running")).toBe("running");
    expect(toState("Starting")).toBe("starting");
    expect(toState("Stopped")).toBe("stopped");
    expect(toState("NeedsLogin")).toBe("needs-login");
    expect(toState("NeedsMachineAuth")).toBe("needs-login");
    expect(toState("NoState")).toBe("not-started");
    expect(toState(undefined)).toBe("not-started");
  });
});

describe("TailscaleWatcher", () => {
  it("is missing when the CLI isn't installed, and runs nothing", async () => {
    const run = vi.fn();
    const w = new TailscaleWatcher({ paths: { cli: null, tray: null }, run });
    expect((await w.check()).state).toBe("missing");
    w.watch();
    expect(run).not.toHaveBeenCalled();
  });

  it("reads the state, and treats an unanswering service as not started", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce(status("Running"))
      .mockRejectedValueOnce(new Error("no service"));
    const w = new TailscaleWatcher({ paths, run });
    expect((await w.check()).state).toBe("running");
    expect((await w.check()).state).toBe("not-started");
  });

  it("opens the tray app by itself once when idle, never when turned off or signed out", async () => {
    vi.useFakeTimers();
    for (const [state, opens] of [
      ["NoState", 1],
      ["Stopped", 0],
      ["NeedsLogin", 0],
      ["Running", 0],
    ] as const) {
      const open = vi.fn();
      const w = new TailscaleWatcher({
        paths,
        run: vi.fn().mockResolvedValue(status(state)),
        open,
        isTrayRunning: async () => false,
        intervalMs: 1000,
      });
      w.watch();
      await vi.advanceTimersByTimeAsync(12_000);
      w.unwatch();
      expect(open, state).toHaveBeenCalledTimes(opens);
    }
  });

  it("doesn't open the tray app when the check fails or times out", async () => {
    vi.useFakeTimers();
    const open = vi.fn();
    const w = new TailscaleWatcher({
      paths,
      run: vi.fn().mockRejectedValue(new Error("timed out")),
      open,
      isTrayRunning: async () => false,
      intervalMs: 1000,
    });
    w.watch();
    await vi.advanceTimersByTimeAsync(5000);
    w.unwatch();
    expect(w.status.state).toBe("not-started");
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the tray app once the service answers idle after failed checks", async () => {
    vi.useFakeTimers();
    const open = vi.fn();
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error("timed out"))
      .mockResolvedValue(status("NoState"));
    const w = new TailscaleWatcher({
      paths,
      run,
      open,
      isTrayRunning: async () => false,
      intervalMs: 1000,
    });
    w.watch();
    await vi.advanceTimersByTimeAsync(5000);
    w.unwatch();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("doesn't open the tray app a second time when it's already running", async () => {
    vi.useFakeTimers();
    const open = vi.fn();
    const w = new TailscaleWatcher({
      paths,
      run: vi.fn().mockResolvedValue(status("NoState")),
      open,
      isTrayRunning: async () => true,
      intervalMs: 1000,
    });
    w.watch();
    await vi.advanceTimersByTimeAsync(5000);
    w.unwatch();
    expect(open).not.toHaveBeenCalled();
  });

  it("reconnects a turned-off Tailscale with `tailscale up` on request", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async (_f: string, args: string[]) =>
      args[0] === "up"
        ? ""
        : status(run.mock.calls.length > 2 ? "Running" : "Stopped")
    );
    const open = vi.fn();
    const w = new TailscaleWatcher({ paths, run, open });
    const done = w.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect((await done).state).toBe("running");
    expect(run).toHaveBeenCalledWith("tailscale.exe", ["up"]);
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the tray app on request when idle or signed out", async () => {
    vi.useFakeTimers();
    for (const state of ["NoState", "NeedsLogin"]) {
      const open = vi.fn();
      const w = new TailscaleWatcher({
        paths,
        run: vi.fn().mockResolvedValue(status(state)),
        open,
      });
      const done = w.start();
      await vi.advanceTimersByTimeAsync(10_000);
      await done;
      expect(open, state).toHaveBeenCalledWith("tailscale-ipn.exe");
    }
  });

  it("reports changes", async () => {
    const onChange = vi.fn();
    const run = vi
      .fn()
      .mockResolvedValueOnce(status("Running"))
      .mockResolvedValueOnce(status("Running"))
      .mockResolvedValueOnce(status("Stopped"));
    const w = new TailscaleWatcher({ paths, run, onChange });
    await w.check();
    await w.check();
    await w.check();
    expect(onChange.mock.calls.map((c) => c[0].state)).toEqual([
      "running",
      "stopped",
    ]);
  });
});
