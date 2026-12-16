import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { ProblemsPage } from "../pages/ProblemsPage.tsx";
import { initialRoomState } from "../reducers/roomReducer.ts";
import { server } from "./mocks/server.ts";

vi.mock("../hooks/useSocket.ts", () => ({ useSocket: () => ({ connected: true }) }));
vi.mock("../hooks/useRoom.ts", () => ({ useRoom: () => ({ state: initialRoomState }) }));
it("hides problem API details and restores focus after retries", async () => {
  let available = false;
  server.use(
    http.get("*/api/problems", () =>
      available ? HttpResponse.json({ problems: [] }) : new HttpResponse(null, { status: 500 }),
    ),
  );
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <ProblemsPage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Couldn't load problems\.$/);
  await user.click(screen.getByRole("button", { name: "Retry" }));
  const again = await screen.findByRole("button", { name: "Retry" });
  expect(again).toHaveFocus();
  available = true;
  await user.click(again);
  expect(await screen.findByRole("textbox")).toHaveFocus();
});
