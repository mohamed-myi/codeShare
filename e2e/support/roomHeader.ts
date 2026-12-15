import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import type { RoomMode } from "./app";

// Room header layout checks (live-test-fixes AC-H3a and AC-H3f), shared by the tasks that
// change the header: b03 (the header itself), f02 (the "Ended" label, AC-M16e) and area G
// (the theme toggle, AC-G21). Every visible control and text in the header is an item, so a
// label or button added later is counted without a change here.

/** The widths AC-H3f lists. */
export const HEADER_WIDTHS = [320, 375, 639, 640, 768, 820, 839, 840, 1024, 1279, 1280] as const;
/** The widths AC-H3f checks while disconnected (all menu header widths). */
export const DISCONNECTED_WIDTHS = [320, 375, 639, 640] as const;
/** Below this width the "Reconnecting..." text leaves the header (the banner says it). */
export const RECONNECTING_MIN_WIDTH = 640;
/** Below this width interview rooms hide the room code text next to Share (AC-H3b). */
export const ROOM_CODE_TEXT_MIN_WIDTH = 640;
const VIEWPORT_HEIGHT = 800;
const TOLERANCE_PX = 0.5;

export type HeaderState = "connected" | "disconnected" | "ended";

export interface HeaderRoom {
  mode: RoomMode;
  roomCode: string;
}

/** The menu header shows below 840 px in Collaboration rooms and below 1280 px in interview rooms. */
export function menuHeaderBelow(mode: RoomMode): number {
  return mode === "interview" ? 1280 : 840;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface MeasuredItem {
  label: string;
  isControl: boolean;
  box: Box;
}

interface HeaderMeasurement {
  header: Box;
  items: MeasuredItem[];
  problems: string[];
}

/** Measures every header item at the current width and returns what breaks AC-H3f. */
function measureHeader(page: Page, roomCode: string): Promise<HeaderMeasurement> {
  return page.evaluate(
    ({ code, tolerance }) => {
      const header = document.querySelector<HTMLElement>('[data-testid="room-header"]');
      if (!header)
        return {
          header: { left: 0, top: 0, right: 0, bottom: 0 },
          items: [],
          problems: ["no room header"],
        };
      const toBox = (rect: DOMRect) => ({
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      });
      const headerBox = toBox(header.getBoundingClientRect());
      const problems: string[] = [];

      const isVisuallyHidden = (element: Element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          (rect.width <= 1 && rect.height <= 1) ||
          style.clipPath === "inset(50%)" ||
          style.clip === "rect(0px, 0px, 0px, 0px)"
        );
      };
      const isShown = (element: Element) => {
        for (
          let node: Element | null = element;
          node && node !== header.parentElement;
          node = node.parentElement
        ) {
          const style = getComputedStyle(node);
          if (style.display === "none" || style.visibility === "hidden") return false;
        }
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && !isVisuallyHidden(element);
      };
      // Open popups (the room menu, the target form) and dialogs aren't header items.
      const isInPopup = (element: Element) =>
        element.closest("[role='menu'], [role='dialog'], form, .ui-select-menu") !== null;

      /** The part of the box that isn't clipped by an ancestor inside the header. */
      const visibleBox = (element: Element) => {
        const box = toBox(element.getBoundingClientRect());
        for (let node = element.parentElement; node && node !== header; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.overflowX === "visible" && style.overflowY === "visible") continue;
          const clip = node.getBoundingClientRect();
          box.left = Math.max(box.left, clip.left);
          box.top = Math.max(box.top, clip.top);
          box.right = Math.min(box.right, clip.right);
          box.bottom = Math.min(box.bottom, clip.bottom);
        }
        return box;
      };

      const CONTROL_SELECTOR = "a[href], button, input, select, textarea, [role='button']";
      const candidates = new Set<Element>();
      for (const element of header.querySelectorAll(
        `${CONTROL_SELECTOR}, [role='img'], [role='timer'], [data-testid='interview-target'], [title]`,
      )) {
        candidates.add(element);
      }
      // Every element with text of its own: the mode label, the room code, names, badges,
      // "offline", "Reconnecting...", and labels added later such as "Ended".
      for (const element of header.querySelectorAll("*")) {
        const hasOwnText = Array.from(element.childNodes).some(
          (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
        );
        if (hasOwnText) candidates.add(element);
      }

      const describe = (element: Element) => {
        const name =
          element.getAttribute("aria-label") ??
          element.getAttribute("data-testid") ??
          (element.textContent ?? "").trim().slice(0, 40);
        return `${element.tagName.toLowerCase()} "${name}"`;
      };

      const items: {
        element: Element;
        label: string;
        isControl: boolean;
        box: ReturnType<typeof toBox>;
      }[] = [];
      for (const element of candidates) {
        if (isInPopup(element) || !isShown(element)) continue;
        const isControl = element.matches(CONTROL_SELECTOR);
        const box = visibleBox(element);
        const label = describe(element);
        if (box.right - box.left <= tolerance || box.bottom - box.top <= tolerance) {
          // Clipped away entirely: only a person may be squeezed out, never a control.
          if (isControl) problems.push(`${label} is clipped out of view`);
          continue;
        }
        items.push({ element, label, isControl, box });
      }

      // No 2 items' boxes intersect (an item and what it holds are 1 item).
      for (let i = 0; i < items.length; i += 1) {
        for (let j = i + 1; j < items.length; j += 1) {
          const a = items[i];
          const b = items[j];
          if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
          const overlapX = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
          const overlapY = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
          if (overlapX > tolerance && overlapY > tolerance) {
            problems.push(
              `${a.label} overlaps ${b.label} by ${overlapX.toFixed(1)}x${overlapY.toFixed(1)} px`,
            );
          }
        }
      }

      for (const item of items) {
        // Every item is inside the header's box.
        if (
          item.box.left < headerBox.left - tolerance ||
          item.box.top < headerBox.top - tolerance ||
          item.box.right > headerBox.right + tolerance ||
          item.box.bottom > headerBox.bottom + tolerance
        ) {
          problems.push(`${item.label} is outside the header`);
        }
        // The center of each control hits that control.
        if (item.isControl) {
          const x = (item.box.left + item.box.right) / 2;
          const y = (item.box.top + item.box.bottom) / 2;
          const hit = document.elementFromPoint(x, y);
          if (!hit || !(hit === item.element || item.element.contains(hit))) {
            problems.push(
              `${item.label} is covered at its center by ${hit ? describe(hit) : "nothing"}`,
            );
          }
        }
      }

      // The room code text is 1 line high where it shows.
      const share = header.querySelector('[data-testid="room-code"]');
      const codeText = share
        ? Array.from(share.querySelectorAll("*")).find(
            (element) => (element.textContent ?? "").trim() === code,
          )
        : undefined;
      if (codeText && isShown(codeText)) {
        const lines = codeText.getClientRects().length;
        const lineHeight = Number.parseFloat(getComputedStyle(codeText).lineHeight);
        const height = codeText.getBoundingClientRect().height;
        if (lines !== 1 || (Number.isFinite(lineHeight) && height > lineHeight * 1.5)) {
          problems.push(`the room code text takes ${lines} lines (${height.toFixed(1)} px high)`);
        }
      }

      // The page doesn't scroll sideways.
      const root = document.documentElement;
      if (root.scrollWidth > root.clientWidth) {
        problems.push(`the page scrolls sideways (${root.scrollWidth} > ${root.clientWidth})`);
      }

      return {
        header: headerBox,
        items: items.map(({ label, isControl, box }) => ({ label, isControl, box })),
        problems,
      };
    },
    { code: roomCode, tolerance: TOLERANCE_PX },
  );
}

function formatItems(items: MeasuredItem[]): string {
  return items
    .map(
      (item) =>
        `    ${item.label}: x ${item.box.left.toFixed(1)} to ${item.box.right.toFixed(1)} (${(
          item.box.right - item.box.left
        ).toFixed(1)} px wide)`,
    )
    .join("\n");
}

/**
 * Runs the AC-H3f checks at each width and fails with every broken check and the measured width
 * of each header item at that width. Also checks which header shows (AC-H3a) and, while
 * disconnected, where "Reconnecting..." shows.
 */
export async function expectHeaderFits(
  page: Page,
  room: HeaderRoom,
  state: HeaderState,
  widths: readonly number[] = state === "disconnected" ? DISCONNECTED_WIDTHS : HEADER_WIDTHS,
): Promise<void> {
  const header = page.getByTestId("room-header");
  const menuButton = header.getByRole("button", { name: "Room menu" });
  const failures: string[] = [];

  for (const width of widths) {
    await page.setViewportSize({ width, height: VIEWPORT_HEIGHT });
    const isMenuHeader = width < menuHeaderBelow(room.mode);
    await expect(menuButton, `menu header at ${width} px`).toHaveCount(isMenuHeader ? 1 : 0);
    await expect(header.getByRole("button", { name: "Dark mode" })).toHaveCount(
      isMenuHeader ? 0 : 1,
    );
    if (!isMenuHeader) {
      await expect(
        header.getByRole("button", { name: "Leave room" }),
        `Leave room at ${width} px`,
      ).toBeVisible();
    }
    // AC-H3b: interview rooms drop the room code text below 640 px; Collaboration rooms keep it.
    const codeText = header.getByTestId("room-code").getByText(room.roomCode, { exact: true });
    if (room.mode === "interview" && width < ROOM_CODE_TEXT_MIN_WIDTH) {
      await expect(codeText, `room code text at ${width} px`).toBeHidden();
    } else {
      await expect(codeText, `room code text at ${width} px`).toBeVisible();
    }
    if (state === "disconnected") {
      const reconnecting = header.getByText("Reconnecting...", { exact: true });
      if (width >= RECONNECTING_MIN_WIDTH) {
        await expect(reconnecting, `Reconnecting... at ${width} px`).toBeVisible();
      } else {
        await expect(reconnecting, `Reconnecting... at ${width} px`).toBeHidden();
        await expect(page.getByText("Reconnecting to the room...")).toBeVisible();
      }
    }
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const measurement = await measureHeader(page, room.roomCode);
    if (measurement.problems.length > 0) {
      failures.push(
        `${width} px (${room.mode}, ${state}):\n  ${measurement.problems.join("\n  ")}\n  items:\n${formatItems(
          measurement.items,
        )}`,
      );
    }
  }

  expect(failures, failures.join("\n\n")).toEqual([]);
}

/**
 * Proxies the page's room socket (Socket.IO over WebSocket only) so a test can drop it and refuse
 * every reconnect. Install it before the page opens the room. The Yjs socket isn't touched.
 */
export async function installRoomSocketCutter(page: Page): Promise<{ cut: () => Promise<void> }> {
  const state = {
    isRefusing: false,
    open: [] as { client: WebSocketRoute; server: WebSocketRoute }[],
  };
  await page.routeWebSocket(/\/ws\/socket/, (client) => {
    if (state.isRefusing) {
      void client.close({ code: 1011, reason: "refused by test" }).catch(() => {});
      return;
    }
    const server = client.connectToServer();
    state.open.push({ client, server });
  });
  return {
    async cut() {
      state.isRefusing = true;
      for (const { client, server } of state.open.splice(0)) {
        await server.close().catch(() => {});
        await client.close({ code: 1011, reason: "cut by test" }).catch(() => {});
      }
      await expect(page.getByText("Reconnecting to the room...")).toBeVisible();
    },
  };
}
