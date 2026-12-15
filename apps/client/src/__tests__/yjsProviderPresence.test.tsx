// Acceptance tests for longrun ux-fixes task t09-cursors (AC-F1).
// YjsProvider sets the awareness fields `name` and `color` from the current
// user's display name when they join, using the fixed presence palette.

import { render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const mockBrowserLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

const mockUseRoom = vi.hoisted(() => vi.fn());

interface FakeAwareness {
  clientID: number;
  getLocalState(): Record<string, unknown> | null;
  setLocalState(state: Record<string, unknown> | null): void;
  setLocalStateField(field: string, value: unknown): void;
  getStates(): Map<number, Record<string, unknown>>;
  on(event: string, handler: (...args: unknown[]) => void): void;
  off(event: string, handler: (...args: unknown[]) => void): void;
  destroy(): void;
}

interface MockProvider {
  awareness: FakeAwareness;
  destroy: ReturnType<typeof vi.fn>;
}

const providerInstances = vi.hoisted(() => [] as MockProvider[]);

const MockWebsocketProvider = vi.hoisted(() => {
  function createFakeAwareness(): FakeAwareness {
    const states = new Map<number, Record<string, unknown>>();
    const clientID = 1001;
    states.set(clientID, {});
    return {
      clientID,
      getLocalState: () => states.get(clientID) ?? null,
      setLocalState: (state) => {
        if (state === null) states.delete(clientID);
        else states.set(clientID, state);
      },
      setLocalStateField: (field, value) => {
        const current = states.get(clientID);
        if (current) states.set(clientID, { ...current, [field]: value });
      },
      getStates: () => states,
      on: () => {},
      off: () => {},
      destroy: () => {},
    };
  }

  return class {
    static OPEN = 1;
    destroy = vi.fn();
    awareness: FakeAwareness;
    doc: unknown;

    constructor(_url: string, _roomCode: string, doc: unknown) {
      this.doc = doc;
      this.awareness = createFakeAwareness();
      providerInstances.push(this as unknown as MockProvider);
    }

    on() {}
    off() {}
  };
});

vi.mock("../lib/logger.ts", () => ({
  getBrowserLogger: () => mockBrowserLogger,
}));

vi.mock("../hooks/useRoom.ts", () => ({
  useRoom: () => mockUseRoom(),
}));

vi.mock("y-websocket", () => ({
  WebsocketProvider: MockWebsocketProvider,
}));

vi.mock("../lib/realtimeUrl.ts", () => ({
  getRealtimeWsBase: () => "ws://localhost:3001",
}));

import { PRESENCE_COLORS, presenceColor } from "../lib/presenceColor.ts";
import { useYjsContext, YjsProvider } from "../providers/YjsProvider.tsx";

function routed(children: ReactNode) {
  return (
    <MemoryRouter initialEntries={["/room/abc-xyz/session"]}>
      <Routes>
        <Route path="/room/:roomCode/session" element={children} />
      </Routes>
    </MemoryRouter>
  );
}

function roomState(displayName: string | null) {
  return {
    state: {
      currentUserId: "user-1",
      roomClosed: false,
      users:
        displayName === null
          ? []
          : [
              { id: "user-2", displayName: "Blair", role: "peer", connected: true },
              { id: "user-1", displayName, role: "peer", connected: true },
            ],
    },
  };
}

let seenProvider: unknown = null;
function ContextProbe() {
  seenProvider = useYjsContext().provider;
  return null;
}

afterEach(() => {
  sessionStorage.clear();
  mockUseRoom.mockReset();
  providerInstances.splice(0, providerInstances.length);
  seenProvider = null;
});

describe("YjsProvider presence fields", () => {
  it("sets the awareness name and color from the current user's display name", async () => {
    sessionStorage.setItem("yjsToken:abc-xyz", "yjs-token-1");
    mockUseRoom.mockReturnValue(roomState("Alex"));

    render(
      routed(
        <YjsProvider>
          <ContextProbe />
        </YjsProvider>,
      ),
    );

    expect(providerInstances).toHaveLength(1);
    const awareness = providerInstances[0].awareness;
    await waitFor(() => {
      const local = awareness.getLocalState();
      expect(local?.name).toBe("Alex");
      expect(local?.color).toBe(presenceColor("Alex"));
    });
    expect(PRESENCE_COLORS).toContain(awareness.getLocalState()?.color);
    expect(seenProvider).toBe(providerInstances[0]);
  });

  it("does not use another person's name for the local presence", async () => {
    sessionStorage.setItem("yjsToken:abc-xyz", "yjs-token-1");
    mockUseRoom.mockReturnValue(roomState("Casey"));

    render(routed(<YjsProvider>child</YjsProvider>));

    const awareness = providerInstances[0].awareness;
    await waitFor(() => {
      expect(awareness.getLocalState()?.name).toBe("Casey");
    });
    expect(awareness.getLocalState()?.name).not.toBe("Blair");
    expect(awareness.getLocalState()?.color).toBe(presenceColor("Casey"));
  });

  it("sets the presence once the join brings the display name", async () => {
    sessionStorage.setItem("yjsToken:abc-xyz", "yjs-token-1");
    mockUseRoom.mockReturnValue(roomState(null));

    const { rerender } = render(routed(<YjsProvider>child</YjsProvider>));
    expect(providerInstances.length).toBeGreaterThanOrEqual(1);

    mockUseRoom.mockReturnValue(roomState("Dana"));
    rerender(routed(<YjsProvider>child</YjsProvider>));

    await waitFor(() => {
      const latest = providerInstances[providerInstances.length - 1];
      expect(latest.awareness.getLocalState()?.name).toBe("Dana");
      expect(latest.awareness.getLocalState()?.color).toBe(presenceColor("Dana"));
    });
  });

  it("gives the same color to the same name in separate sessions", async () => {
    sessionStorage.setItem("yjsToken:abc-xyz", "yjs-token-1");
    mockUseRoom.mockReturnValue(roomState("Alex"));

    const first = render(routed(<YjsProvider>child</YjsProvider>));
    await waitFor(() => {
      expect(providerInstances[0].awareness.getLocalState()?.color).toBeDefined();
    });
    const firstColor = providerInstances[0].awareness.getLocalState()?.color;
    first.unmount();

    render(routed(<YjsProvider>child</YjsProvider>));
    const second = providerInstances[providerInstances.length - 1];
    await waitFor(() => {
      expect(second.awareness.getLocalState()?.color).toBe(firstColor);
    });
  });
});
