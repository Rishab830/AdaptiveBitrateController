import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECT_TIMEOUT_MS, createReconnector, DISCONNECT_GRACE_MS, RETRY_DELAYS_MS } from "./reconnect";

describe("peer reconnection", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const setup = () => {
    const onRetry = vi.fn(); const onGiveUp = vi.fn();
    return { onRetry, onGiveUp, reconnector: createReconnector({ onRetry, onGiveUp }) };
  };

  it("retries a failed connection immediately", () => {
    const { reconnector, onRetry } = setup();
    reconnector.update("a", "failed");
    vi.advanceTimersByTime(0);
    expect(onRetry).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("waits out the grace period and ignores a connection that recovers", () => {
    const { reconnector, onRetry } = setup();
    reconnector.update("a", "disconnected");
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS - 1);
    reconnector.update("a", "connected");
    vi.advanceTimersByTime(60_000);
    expect(onRetry).not.toHaveBeenCalled();
    reconnector.update("a", "disconnected");
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS + 1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("retries an offer that never connects, then gives up", () => {
    const { reconnector, onRetry, onGiveUp } = setup();
    onRetry.mockImplementation((id: string) => reconnector.watch(id));
    reconnector.watch("a");
    vi.advanceTimersByTime((RETRY_DELAYS_MS.length + 1) * CONNECT_TIMEOUT_MS + RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 1_000));
    expect(onRetry).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length);
    expect(onGiveUp).toHaveBeenCalledExactlyOnceWith("a");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("schedules one retry for repeated failures and drops it on cancel", () => {
    const { reconnector, onRetry } = setup();
    reconnector.update("a", "failed"); reconnector.fail("a");
    expect(vi.getTimerCount()).toBe(1);
    reconnector.cancel("a");
    vi.advanceTimersByTime(60_000);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("restores the full retry budget after connecting", () => {
    const { reconnector } = setup();
    reconnector.fail("a"); vi.advanceTimersByTime(0);
    expect(reconnector.attempts("a")).toBe(1);
    reconnector.update("a", "connected");
    expect(reconnector.attempts("a")).toBe(0);
  });
});
