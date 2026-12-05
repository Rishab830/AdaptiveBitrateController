export const DISCONNECT_GRACE_MS = 8_000;
export const CONNECT_TIMEOUT_MS = 15_000;
export const RETRY_DELAYS_MS = [0, 2_000, 4_000, 8_000, 15_000, 15_000];

interface Entry { attempts: number; retrying: boolean; timer?: ReturnType<typeof setTimeout> }

// Decides when a peer connection should be rebuilt. The caller owns the
// connection: it reports state changes and renegotiates in onRetry.
export function createReconnector({ onRetry, onGiveUp }: { onRetry: (id: string) => void; onGiveUp: (id: string) => void }) {
  const entries = new Map<string, Entry>();
  const entryFor = (id: string) => {
    let entry = entries.get(id);
    if (!entry) entries.set(id, entry = { attempts: 0, retrying: false });
    return entry;
  };
  const arm = (entry: Entry, delay: number, action: () => void) => {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(action, delay);
  };
  function cancel(id: string) {
    clearTimeout(entries.get(id)?.timer);
    entries.delete(id);
  }
  function fail(id: string) {
    const entry = entryFor(id);
    if (entry.retrying) return;
    if (entry.attempts >= RETRY_DELAYS_MS.length) { cancel(id); onGiveUp(id); return; }
    entry.retrying = true;
    arm(entry, RETRY_DELAYS_MS[entry.attempts], () => { entry.retrying = false; entry.attempts++; onRetry(id); });
  }
  return {
    // A new offer is going out; it must reach "connected" in time.
    watch(id: string) {
      const entry = entryFor(id);
      entry.retrying = false;
      arm(entry, CONNECT_TIMEOUT_MS, () => fail(id));
    },
    update(id: string, state: RTCPeerConnectionState) {
      if (state === "connected") {
        const entry = entryFor(id);
        clearTimeout(entry.timer); entry.attempts = 0; entry.retrying = false;
      } else if (state === "disconnected") {
        const entry = entryFor(id);
        if (!entry.retrying) arm(entry, DISCONNECT_GRACE_MS, () => fail(id));
      } else if (state === "failed") fail(id);
    },
    fail,
    cancel,
    cancelAll() { for (const id of [...entries.keys()]) cancel(id); },
    attempts(id: string) { return entries.get(id)?.attempts ?? 0; },
  };
}

export type Reconnector = ReturnType<typeof createReconnector>;
