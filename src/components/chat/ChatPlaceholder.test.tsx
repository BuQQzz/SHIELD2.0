import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPlaceholder } from "./ChatPlaceholder";

describe("ChatPlaceholder while a model loads", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("explains a long first start, and says nothing about a quick one", () => {
    render(
      <ChatPlaceholder
        modelLoaded={false}
        isLoading
        selectedModelName="Bonsai"
      />
    );
    expect(screen.getByText(/Loading Bonsai/)).toBeTruthy();
    act(() => void vi.advanceTimersByTime(5_000));
    expect(screen.queryByText(/first start/)).toBeNull();
    act(() => void vi.advanceTimersByTime(6_000));
    expect(screen.getByText(/first start can take a minute/)).toBeTruthy();
  });
});
