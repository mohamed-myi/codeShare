import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { AccessGate } from "../components/AccessGate.js";
import { server } from "./mocks/server.js";

function renderGate() {
  return render(
    <AccessGate>
      <div>App ready</div>
    </AccessGate>,
  );
}

describe("AccessGate", () => {
  it("renders children when the browser already has an access session", async () => {
    server.use(
      http.get("*/api/access/session", () => {
        return HttpResponse.json({ authenticated: true, label: "Recruiter" });
      }),
    );

    renderGate();

    await waitFor(() => {
      expect(screen.getByText("App ready")).toBeDefined();
    });
  });

  it("prompts for an invite code and unlocks after a valid login", async () => {
    server.use(
      http.get("*/api/access/session", () => {
        return HttpResponse.json({ authenticated: false });
      }),
      http.post("*/api/access/login", () => {
        return HttpResponse.json({ authenticated: true, label: "Recruiter" });
      }),
    );

    renderGate();

    await waitFor(() => {
      expect(screen.getByLabelText("Invite code")).toBeDefined();
      expect(screen.queryByRole("button", { name: "Dark mode" })).toBeNull();
    });

    fireEvent.change(screen.getByLabelText("Invite code"), {
      target: { value: "demo-code" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enter" }));

    await waitFor(() => {
      expect(screen.getByText("App ready")).toBeDefined();
    });
  });

  it("shows an error when invite login fails", async () => {
    server.use(
      http.get("*/api/access/session", () => {
        return HttpResponse.json({ authenticated: false });
      }),
      http.post("*/api/access/login", () => {
        return HttpResponse.json({ error: "Invalid invite code." }, { status: 401 });
      }),
    );

    renderGate();

    await waitFor(() => {
      expect(screen.getByLabelText("Invite code")).toBeDefined();
    });

    fireEvent.change(screen.getByLabelText("Invite code"), {
      target: { value: "bad-code" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enter" }));

    await waitFor(() => {
      expect(screen.getByText("Invalid invite code.")).toBeDefined();
    });
  });

  it("shows a retryable unavailable state when access verification fails", async () => {
    server.use(
      http.get("*/api/access/session", () => {
        return HttpResponse.json({ error: "Service unavailable" }, { status: 503 });
      }),
    );

    renderGate();

    await waitFor(() => {
      expect(
        screen.getByText("We couldn't check your access. Check your connection and press Retry."),
      ).toBeDefined();
      expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    });
    expect(screen.queryByLabelText("Invite code")).toBeNull();
  });

  it("returns to the locked prompt when active access is revoked", async () => {
    server.use(
      http.get("*/api/access/session", () => {
        return HttpResponse.json({ authenticated: true, label: "Recruiter" });
      }),
    );

    renderGate();

    await waitFor(() => {
      expect(screen.getByText("App ready")).toBeDefined();
    });

    window.dispatchEvent(
      new CustomEvent("codeshare:access-required", {
        detail: { reason: "session_revoked" },
      }),
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Invite code")).toBeDefined();
      expect(screen.getByText("Access expired. Enter your invite code again.")).toBeDefined();
    });
  });
});

it("announces repeated errors and clears field validity on edit", async () => {
  server.use(
    http.get("*/api/access/session", () => HttpResponse.json({ authenticated: false })),
    http.post(
      "*/api/access/login",
      () => new HttpResponse(null, { status: 429, headers: { "retry-after": "61" } }),
    ),
  );
  renderGate();
  const input = await screen.findByLabelText("Invite code");
  expect(screen.getByText("Invite code")).toBeVisible();
  expect(
    screen
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"))
      .sort(),
  ).toEqual(["/privacy", "/status", "/terms"]);
  fireEvent.change(input, { target: { value: "bad" } });
  let previous = null;
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByRole("button", { name: "Enter" }));
    const alert = await screen.findByRole("alert");
    expect(alert).not.toBe(previous);
    expect(alert).toHaveTextContent("Too many attempts. Try again in 2 minutes.");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", alert.id);
    previous = alert;
  }
  fireEvent.change(input, { target: { value: "new" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(input).not.toHaveAttribute("aria-invalid");
  expect(input).not.toHaveAttribute("aria-describedby");
});
it("restores focus when Retry fails again and when access is confirmed", async () => {
  let available = false;
  server.use(
    http.get("*/api/access/session", () =>
      available
        ? HttpResponse.json({ authenticated: true })
        : new HttpResponse(null, { status: 503 }),
    ),
  );
  render(
    <>
      <span id="page-start" tabIndex={-1} />
      <AccessGate>Ready</AccessGate>
    </>,
  );
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "We couldn't check your access. Check your connection and press Retry.",
  );
  fireEvent.click(retry);
  const again = await screen.findByRole("button", { name: "Retry" });
  expect(again).toHaveFocus();
  available = true;
  fireEvent.click(again);
  await screen.findByText("Ready");
  expect(document.getElementById("page-start")).toHaveFocus();
});
