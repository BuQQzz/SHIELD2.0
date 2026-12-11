import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { PhoneStatusButton } from "./PhoneStatusButton";
import { PhoneSettings } from "@/components/settings/PhoneSettings";
import type { PhoneGatewayInfo } from "@/types/electron";

const base: PhoneGatewayInfo = {
  enabled: true,
  running: true,
  port: 8765,
  syncChats: true,
  addresses: [],
  devices: [],
  tailscale: "running",
};

function mockPhone(info: PhoneGatewayInfo, after?: PhoneGatewayInfo) {
  const phone = {
    info: vi.fn().mockResolvedValue(info),
    startTailscale: vi.fn().mockResolvedValue(after ?? info),
  };
  (window as unknown as { electronAPI: unknown }).electronAPI = { phone };
  return phone;
}

const open = async () => {
  const trigger = await screen.findByRole("button", { name: /phone/i });
  fireEvent.pointerDown(trigger, {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  return trigger;
};

afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe("PhoneStatusButton", () => {
  it("shows nothing while phone access is off", async () => {
    const phone = mockPhone({ ...base, enabled: false });
    const { container } = render(<PhoneStatusButton />);
    await waitFor(() => expect(phone.info).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("names the connected phone and how it's connected", async () => {
    mockPhone({
      ...base,
      devices: [
        {
          id: "a",
          name: "Pixel 9",
          pairedAt: "",
          connected: true,
          via: "tailscale",
        },
      ],
    });
    render(<PhoneStatusButton />);
    const trigger = await open();
    expect(trigger.getAttribute("aria-label")).toBe("Phone connected: Pixel 9");
    expect(await screen.findByText("over Tailscale")).toBeTruthy();
  });

  it("offers to start Tailscale when it isn't running, and shows the result", async () => {
    const phone = mockPhone(
      { ...base, tailscale: "not-started" },
      { ...base, tailscale: "running" }
    );
    render(<PhoneStatusButton onOpenSettings={vi.fn()} />);
    const trigger = await open();
    expect(trigger.getAttribute("aria-label")).toBe(
      "Phone: Tailscale isn't connected"
    );
    expect(await screen.findByText(/only connect on home Wi-Fi/)).toBeTruthy();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Start Tailscale" }))
    );
    expect(phone.startTailscale).toHaveBeenCalledOnce();
    expect(await screen.findByText(/Tailscale is connected/)).toBeTruthy();
  });
});

describe("PhoneSettings Tailscale line", () => {
  it.each([
    ["stopped", "Turn on Tailscale"],
    ["needs-login", "Open Tailscale"],
    ["missing", "Get Tailscale"],
  ] as const)("%s offers %s", async (tailscale, action) => {
    mockPhone({ ...base, tailscale });
    render(<PhoneSettings />);
    expect(await screen.findByRole("button", { name: action })).toBeTruthy();
  });
});
