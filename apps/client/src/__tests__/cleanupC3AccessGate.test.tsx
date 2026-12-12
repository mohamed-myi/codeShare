import { render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { AccessGate } from "../components/AccessGate.js";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import { server } from "./mocks/server.js";

function TitledPage() {
  usePageTitle("Solver");
  return <div>App ready</div>;
}

describe("c3 entry 15: the access gate screens set the site title", () => {
  it("sets CodeShare on the locked screen", async () => {
    server.use(http.get("*/api/access/session", () => HttpResponse.json({ authenticated: false })));
    document.title = "Previous page | CodeShare";

    render(
      <AccessGate>
        <TitledPage />
      </AccessGate>,
    );

    await screen.findByLabelText("Invite code");
    expect(document.title).toBe("CodeShare");
  });

  it("sets CodeShare while checking", () => {
    server.use(http.get("*/api/access/session", () => new Promise<never>(() => {})));
    document.title = "Previous page | CodeShare";

    render(
      <AccessGate>
        <TitledPage />
      </AccessGate>,
    );

    expect(document.title).toBe("CodeShare");
  });

  it("keeps an authorized page's own title", async () => {
    server.use(
      http.get("*/api/access/session", () =>
        HttpResponse.json({ authenticated: true, label: "Recruiter" }),
      ),
    );

    render(
      <AccessGate>
        <TitledPage />
      </AccessGate>,
    );

    await screen.findByText("App ready");
    await waitFor(() => expect(document.title).toBe("Solver | CodeShare"));
  });
});
