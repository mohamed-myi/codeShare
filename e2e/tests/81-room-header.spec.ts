import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  goToSolver,
  joinRoom,
  type RoomMode,
  resetTestState,
  selectProblem,
} from "../support/app";
import {
  expectHeaderFits,
  HEADER_WIDTHS,
  type HeaderRoom,
  installRoomSocketCutter,
} from "../support/roomHeader";

// Room header (longrun live-test-fixes, task b03-room-header): AC-H3a (through AC-H3f),
// AC-H3b, AC-H3c, AC-H3d, AC-H3e and AC-H3f (the helper also checks AC-H3b's room code text at
// every width, which covers Collaboration rooms), checked against real boxes and computed styles in a
// browser (R-17). Each describe creates 1 room with 30-character names and resizes it through
// the widths; it doesn't create a room per width. The target is set once per room, because
// target changes share the toggle limit (D5).

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 375, height: 740 };

function thirtyCharacters(name: string): string {
  if (name.length !== 30) throw new Error(`"${name}" has ${name.length} characters, not 30`);
  return name;
}

const ALICE = thirtyCharacters("Alexandria Montgomery-Whitaker");
const BOB = thirtyCharacters("Bartholomew Fitzgerald-Ramseys");
const INTERVIEWER = thirtyCharacters("Isabella Wellingtons-Pemberton");
const CANDIDATE = thirtyCharacters("Cassandra Huntington-Blackwell");

type View = "solver" | "problems";

interface Person {
  name: string;
  page: Page;
  cut: () => Promise<void>;
}

/** Opens a page in its own browser context with a room socket the test can cut. */
async function newPerson(browser: Browser, name: string): Promise<Person> {
  const page = await browser.newPage();
  await page.setViewportSize(DESKTOP);
  const { cut } = await installRoomSocketCutter(page);
  return { name, page, cut };
}

/** Moves to a view at the full width, where the view toggle is in the header bar. */
async function showView(page: Page, view: View): Promise<void> {
  await page.setViewportSize(DESKTOP);
  if (view === "solver") await goToSolver(page);
  else await goToProblems(page);
  const toggle = page.getByTestId("room-header").getByRole("button", {
    name: view === "solver" ? "Problems" : "Back to Solver",
  });
  await expect(toggle).toBeVisible();
}

function header(page: Page): Locator {
  return page.getByTestId("room-header");
}

/** True when the element is in the accessibility tree but takes no visible space. */
function isVisuallyHiddenButRead(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
      if (node.getAttribute("aria-hidden") === "true") return false;
    }
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      (rect.width <= 1 && rect.height <= 1) ||
      style.clipPath === "inset(50%)" ||
      style.clip === "rect(0px, 0px, 0px, 0px)"
    );
  });
}

/** Checks the avatar is a 24 px circle filled with its own presence color. */
async function expectOnlineAvatar(avatar: Locator): Promise<void> {
  await expect(avatar).toBeVisible();
  const measured = await avatar.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const probe = document.createElement("span");
    probe.style.color = style.getPropertyValue("--presence-color").trim();
    element.appendChild(probe);
    const presenceColor = getComputedStyle(probe).color;
    probe.remove();
    return {
      width: rect.width,
      height: rect.height,
      radius: Number.parseFloat(style.borderTopLeftRadius),
      presenceVariable: style.getPropertyValue("--presence-color").trim(),
      background: style.backgroundColor,
      presenceColor,
    };
  });
  expect(Math.abs(measured.width - 24)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(measured.height - 24)).toBeLessThanOrEqual(0.5);
  expect(measured.radius).toBeGreaterThanOrEqual(12);
  expect(measured.presenceVariable).not.toBe("");
  expect(measured.background).toBe(measured.presenceColor);
}

interface NameBox {
  name: string;
  found: boolean;
  textOverflow: string;
  scrollWidth: number;
  clientWidth: number;
  text: string;
}

function measureNames(page: Page, names: string[]): Promise<NameBox[]> {
  return page.evaluate((list) => {
    const bar = document.querySelector('[data-testid="room-header"]');
    return list.map((name) => {
      const element = Array.from(bar?.querySelectorAll<HTMLElement>("[title]") ?? []).find(
        (candidate) =>
          candidate.getAttribute("title") === name && candidate.getAttribute("role") !== "img",
      );
      if (!element)
        return { name, found: false, textOverflow: "", scrollWidth: 0, clientWidth: 0, text: "" };
      return {
        name,
        found: true,
        textOverflow: getComputedStyle(element).textOverflow,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        text: (element.textContent ?? "").trim(),
      };
    });
  }, names);
}

/** Every element in the header that must stay whole while the names shrink. */
function measureWholeParts(page: Page, testIds: string[]) {
  return page.evaluate((ids) => {
    const bar = document.querySelector('[data-testid="room-header"]');
    return ids.map((id) => {
      const element = bar?.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      return {
        id,
        found: Boolean(element),
        text: (element?.textContent ?? "").trim(),
        scrollWidth: element?.scrollWidth ?? 0,
        clientWidth: element?.clientWidth ?? 0,
      };
    });
  }, testIds);
}

// ---------------------------------------------------------------------------

test.describe("Room header in a Collaboration room", () => {
  test.describe.configure({ timeout: 180_000 });

  let alice: Person;
  let bob: Person;
  let room: HeaderRoom;

  test.beforeAll(async ({ browser, playwright }) => {
    const request = await playwright.request.newContext();
    await resetTestState(request);
    await request.dispose();

    alice = await newPerson(browser, ALICE);
    bob = await newPerson(browser, BOB);
    const roomCode = await createRoom(alice.page, { displayName: ALICE });
    await joinRoom(bob.page, roomCode, BOB);
    room = { mode: "collaboration" satisfies RoomMode, roomCode };

    await goToProblems(alice.page);
    await selectProblem(alice.page, "two-sum");
  });

  test.afterAll(async () => {
    await alice?.page.context().close();
    await bob?.page.context().close();
  });

  test("AC-H3f: no header control is covered or out of reach at any width, as each person, on the Solver and on Problems", async () => {
    for (const person of [alice, bob]) {
      for (const view of ["solver", "problems"] as const) {
        await test.step(`${person.name === ALICE ? "first" : "second"} person on ${view}`, async () => {
          await showView(person.page, view);
          await expectHeaderFits(person.page, room, "connected");
        });
      }
    }
  });

  test("AC-H3c: each avatar is a 24 px circle in the person's presence color, named with the name and state", async () => {
    const page = alice.page;
    await showView(page, "solver");
    await page.setViewportSize(PHONE);
    const bar = header(page);
    await expect(bar.getByRole("button", { name: "Room menu" })).toBeVisible();

    for (const name of [ALICE, BOB]) {
      const avatar = bar.getByRole("img", { name: `${name}, online`, exact: true });
      await expectOnlineAvatar(avatar);
      await expect(avatar).toHaveAttribute("title", `${name}, online`);
      await expect(avatar).toHaveText(name.charAt(0).toUpperCase());
    }
  });

  test("AC-H3e: at 840 px a name that doesn't fit ends with an ellipsis and keeps the full name in a tooltip", async () => {
    const page = alice.page;
    await showView(page, "solver");
    await page.setViewportSize({ width: 840, height: 800 });
    await expect(header(page).getByRole("button", { name: "Leave room" })).toBeVisible();

    const names = await measureNames(page, [ALICE, BOB]);
    for (const name of names) {
      expect(name.found, `${name.name} has a name element with a title`).toBe(true);
      expect(name.text).toBe(name.name);
      expect(name.textOverflow, `${name.name} text-overflow`).toBe("ellipsis");
      expect(name.scrollWidth, `${name.name} is cut`).toBeGreaterThan(name.clientWidth);
    }
    // The presence dots stay whole.
    for (const name of [ALICE, BOB]) {
      const dot = header(page).getByRole("img", { name: `${name} online`, exact: true });
      const box = await dot.boundingBox();
      expect(box?.width ?? 0, `${name} presence dot width`).toBeGreaterThanOrEqual(5.5);
    }
  });

  test("AC-H3f: the menu header fits while disconnected", async () => {
    const page = alice.page;
    await showView(page, "solver");
    await alice.cut();
    await expectHeaderFits(page, room, "disconnected");
  });
});

// ---------------------------------------------------------------------------

test.describe("Room header in an interview room", () => {
  test.describe.configure({ timeout: 180_000 });

  let interviewer: Person;
  let candidate: Person;
  let room: HeaderRoom;

  test.beforeAll(async ({ browser, playwright }) => {
    const request = await playwright.request.newContext();
    await resetTestState(request);
    await request.dispose();

    interviewer = await newPerson(browser, INTERVIEWER);
    candidate = await newPerson(browser, CANDIDATE);
    const roomCode = await createRoom(interviewer.page, {
      displayName: INTERVIEWER,
      mode: "interview",
    });
    await joinRoom(candidate.page, roomCode, CANDIDATE);
    room = { mode: "interview" satisfies RoomMode, roomCode };

    // The first pick starts the timer. The AI interviewer stays off, so End interview shows.
    await goToProblems(interviewer.page);
    await selectProblem(interviewer.page, "two-sum");

    // Set the target once, at the full width.
    const bar = header(interviewer.page);
    await bar.getByRole("button", { name: "Add interview target" }).click();
    await interviewer.page.getByLabel("Target minutes").fill("10");
    await interviewer.page.getByRole("button", { name: "Set", exact: true }).click();
    for (const person of [interviewer, candidate]) {
      await expect(header(person.page).getByTestId("interview-target")).toContainText("10 min");
    }
    await expect(bar.getByRole("button", { name: "End interview" })).toBeVisible();
  });

  test.afterAll(async () => {
    await interviewer?.page.context().close();
    await candidate?.page.context().close();
  });

  test("AC-H3f: no header control is covered or out of reach at any width, as the candidate and the interviewer, on the Solver and on Problems", async () => {
    for (const person of [candidate, interviewer]) {
      for (const view of ["solver", "problems"] as const) {
        await test.step(`${person === interviewer ? "interviewer" : "candidate"} on ${view}`, async () => {
          await showView(person.page, view);
          await expectHeaderFits(person.page, room, "connected");
        });
      }
    }
  });

  test("AC-H3b: below 640 px the room code text hides, and below 350 px the target text is visually hidden", async () => {
    const page = interviewer.page;
    await showView(page, "solver");
    const bar = header(page);
    const share = bar.getByRole("button", { name: `Share room ${room.roomCode}` });
    const code = share.getByText(room.roomCode, { exact: true });
    const target = bar.getByTestId("interview-target");

    for (const width of [320, 349, 350, 639, 640]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(share, `Share at ${width} px`).toBeVisible();
      await expect(share, `Share name at ${width} px`).toHaveAccessibleName(
        `Share room ${room.roomCode}`,
      );
      if (width < 640) await expect(code, `room code at ${width} px`).toBeHidden();
      else await expect(code, `room code at ${width} px`).toBeVisible();

      await expect(target, `target text at ${width} px`).toContainText("10 min");
      if (width < 350) {
        expect(
          await isVisuallyHiddenButRead(target),
          `target text at ${width} px is visually hidden`,
        ).toBe(true);
      } else {
        expect(await isVisuallyHiddenButRead(target), `target text at ${width} px shows`).toBe(
          false,
        );
        await expect(target).toBeVisible();
      }
    }
  });

  test("AC-H3c: each avatar is a 24 px circle named with the name, role and state", async () => {
    const page = interviewer.page;
    await showView(page, "solver");
    await page.setViewportSize(PHONE);
    const bar = header(page);
    await expect(bar.getByRole("button", { name: "Room menu" })).toBeVisible();

    const own = bar.getByRole("img", {
      name: `${INTERVIEWER}, Interviewer (you), online`,
      exact: true,
    });
    const partner = bar.getByRole("img", { name: `${CANDIDATE}, Candidate, online`, exact: true });
    for (const [avatar, name, label] of [
      [own, INTERVIEWER, `${INTERVIEWER}, Interviewer (you), online`],
      [partner, CANDIDATE, `${CANDIDATE}, Candidate, online`],
    ] as const) {
      await expectOnlineAvatar(avatar);
      await expect(avatar).toHaveAttribute("title", label);
      await expect(avatar).toHaveText(name.charAt(0).toUpperCase());
    }
  });

  test("AC-H3d: at 375 px the open menu lists the people above full-height menu items", async () => {
    const page = interviewer.page;
    await showView(page, "solver");
    await page.setViewportSize(PHONE);
    await header(page).getByRole("button", { name: "Room menu" }).click();
    const menu = page.getByRole("menu", { name: "Room menu" });
    await expect(menu).toBeVisible();
    // The popup slides in (select-menu-in). Mid-slide its fractional offset makes a 36 px item
    // measure 35.99998 px, under its whole-pixel scrollHeight, so measure once it has settled.
    await menu.evaluate((element) =>
      Promise.all(
        (element.parentElement ?? element)
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished.catch(() => undefined)),
      ),
    );

    const items = menu.locator("[role=menuitem], [role=menuitemcheckbox]");
    await expect(items).toHaveText([
      "Problems",
      "Change target",
      "End interview",
      "Leave room",
      "Help",
      "Dark mode",
    ]);

    const measured = await menu.evaluate(
      (element, names) => {
        const popup = element.parentElement as HTMLElement;
        const outsideMenu = Array.from(popup.children).filter((child) => child !== element);
        const popupStyle = getComputedStyle(popup);
        return {
          items: Array.from(
            element.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemcheckbox']"),
          ).map((item) => ({
            label: (item.textContent ?? "").trim(),
            height: item.getBoundingClientRect().height,
            scrollHeight: item.scrollHeight,
          })),
          peopleAboveMenu: names.map((name) =>
            outsideMenu.some(
              (child) =>
                (child.textContent ?? "").includes(name) &&
                Boolean(child.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING),
            ),
          ),
          isTallerThanPopup: popup.scrollHeight > popup.clientHeight,
          overflowY: popupStyle.overflowY,
        };
      },
      [INTERVIEWER, CANDIDATE],
    );

    for (const item of measured.items) {
      expect(item.height, `${item.label} height`).toBeGreaterThanOrEqual(item.scrollHeight);
    }
    expect(measured.peopleAboveMenu).toEqual([true, true]);
    if (measured.isTallerThanPopup) expect(["auto", "scroll"]).toContain(measured.overflowY);
    await page.keyboard.press("Escape");
  });

  test("AC-H3e: at 1280 px the names end with an ellipsis and the role badges stay whole", async () => {
    const page = interviewer.page;
    await showView(page, "solver");
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(header(page).getByRole("button", { name: "Leave room" })).toBeVisible();

    const names = await measureNames(page, [INTERVIEWER, CANDIDATE]);
    for (const name of names) {
      expect(name.found, `${name.name} has a name element with a title`).toBe(true);
      expect(name.text).toBe(name.name);
      expect(name.textOverflow, `${name.name} text-overflow`).toBe("ellipsis");
      expect(name.scrollWidth, `${name.name} is cut`).toBeGreaterThan(name.clientWidth);
    }

    const badges = await measureWholeParts(page, [
      "role-badge-interviewer",
      "role-badge-candidate",
    ]);
    expect(badges.map((badge) => badge.text)).toEqual(["Interviewer (you)", "Candidate"]);
    for (const badge of badges) {
      expect(badge.scrollWidth, `${badge.id} is whole`).toBeLessThanOrEqual(badge.clientWidth);
    }
  });

  test("AC-H3f: the menu header fits while disconnected, as the candidate and the interviewer", async () => {
    await Promise.all([candidate, interviewer].map(({ page }) => showView(page, "solver")));
    await Promise.all([candidate.cut(), interviewer.cut()]);
    for (const person of [candidate, interviewer]) {
      await test.step(person === interviewer ? "interviewer" : "candidate", async () => {
        await expectHeaderFits(person.page, room, "disconnected");
      });
    }
  });
});

// ---------------------------------------------------------------------------

test.describe("Room header in an interview room after the end", () => {
  // f02 (AC-M16e): the "Ended" label counts as a header item at every AC-H3f width.
  test.describe.configure({ timeout: 240_000 });

  let interviewer: Person;
  let candidate: Person;
  let room: HeaderRoom;

  test.beforeAll(async ({ browser, playwright }) => {
    const request = await playwright.request.newContext();
    await resetTestState(request);
    await request.dispose();

    interviewer = await newPerson(browser, INTERVIEWER);
    candidate = await newPerson(browser, CANDIDATE);
    const roomCode = await createRoom(interviewer.page, {
      displayName: INTERVIEWER,
      mode: "interview",
    });
    await joinRoom(candidate.page, roomCode, CANDIDATE);
    room = { mode: "interview" satisfies RoomMode, roomCode };

    await goToProblems(interviewer.page);
    await selectProblem(interviewer.page, "two-sum");

    const bar = header(interviewer.page);
    await bar.getByRole("button", { name: "Add interview target" }).click();
    await interviewer.page.getByLabel("Target minutes").fill("10");
    await interviewer.page.getByRole("button", { name: "Set", exact: true }).click();
    for (const person of [interviewer, candidate]) {
      await expect(header(person.page).getByTestId("interview-target")).toContainText("10 min");
    }

    // The AI interviewer is off, so the header's End stops the timer (AC-M16a).
    await bar.getByRole("button", { name: "End interview" }).click();
    const confirm = interviewer.page.getByRole("dialog", { name: "End the interview?" });
    await confirm.getByRole("button", { name: "End interview" }).click();
    for (const person of [interviewer, candidate]) {
      await expect(header(person.page).getByTestId("interview-ended")).toHaveText("Ended");
    }
  });

  test.afterAll(async () => {
    await interviewer?.page.context().close();
    await candidate?.page.context().close();
  });

  test("AC-M16e: the ended header fits at every width with 'Ended' shown, as the candidate and the interviewer, on the Solver and on Problems", async () => {
    for (const person of [candidate, interviewer]) {
      for (const view of ["solver", "problems"] as const) {
        await test.step(`${person === interviewer ? "interviewer" : "candidate"} on ${view}`, async () => {
          await showView(person.page, view);
          const bar = header(person.page);
          const ended = bar.getByTestId("interview-ended");
          const target = bar.getByTestId("interview-target");
          for (const width of HEADER_WIDTHS) {
            await expectHeaderFits(person.page, room, "ended", [width]);
            await expect(ended, `"Ended" at ${width} px`).toBeVisible();
            await expect(target, `target text at ${width} px`).toContainText("10 min");
            expect(
              await isVisuallyHiddenButRead(target),
              `target text at ${width} px is visually hidden only below 640 px`,
            ).toBe(width < 640);
          }
        });
      }
    }
  });
});
