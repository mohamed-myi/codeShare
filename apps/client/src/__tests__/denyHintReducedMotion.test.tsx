// b01-ui-layer, CI fix: under reduced motion the reduced-motion rule only
// shortens transitions to 0.01ms, so a color transition still makes the
// computed color read as the rest color right after hover. The Deny button
// turns its transition off under reduced motion so the hover color is final.

import type { PendingHintRequest } from "@codeshare/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProblemHintStatus } from "../components/ProblemHintStatus.tsx";

const request: PendingHintRequest = {
  requestId: "request-1",
  requestedBy: "user-alice",
  requestedAt: "2026-12-13T09:00:00.000Z",
};

describe("the hint Deny button under reduced motion", () => {
  it("turns off its transition so the hover color applies at once", () => {
    render(
      <ProblemHintStatus
        hintsUsed={0}
        hintLimit={3}
        pendingHintRequest={request}
        isHintStreaming={false}
        executionInProgress={false}
        hintTexts={[]}
        streamingHintText=""
        currentUserId="user-bob"
        mode="collaboration"
        onRequestHint={vi.fn()}
        onApproveHint={vi.fn()}
        onDenyHint={vi.fn()}
      />,
    );
    const classes = screen.getByTestId("deny-hint-button").className.split(/\s+/);
    expect(classes).toContain("motion-reduce:transition-none");
  });
});
