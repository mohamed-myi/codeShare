import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestConfig } from "../../__tests__/helpers/configHelper.js";
import type { CircuitState } from "../../lib/circuitBreaker.js";
import { createGroqClient } from "../GroqClient.js";
import { createOpenAIClient } from "../OpenAIClient.js";

// AC-XC3: the AI hints (Groq) client reports its breaker changes through onCircuitStateChange, as
// the OpenAI client already does. AC-XC4: the half open single trial holds for every breaker.

const config = createTestConfig({
  GROQ_API_KEY: "groq-test-key",
  OPENAI_API_KEY: "openai-test-key",
  GROQ_CB_FAILURE_THRESHOLD: 1,
  GROQ_CB_RESET_TIMEOUT_MS: 1_000,
  OPENAI_CB_FAILURE_THRESHOLD: 1,
  OPENAI_CB_RESET_TIMEOUT_MS: 1_000,
});

function completion(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

type Complete = (messages: Array<{ role: "user"; content: string }>) => Promise<string>;

interface ClientCase {
  name: string;
  create(onCircuitStateChange?: (from: CircuitState, to: CircuitState) => void): {
    complete: Complete;
  };
}

const cases: ClientCase[] = [
  {
    name: "groq",
    create: (onCircuitStateChange) =>
      createGroqClient(config, onCircuitStateChange ? { onCircuitStateChange } : undefined),
  },
  {
    name: "openai",
    create: (onCircuitStateChange) =>
      createOpenAIClient(config, onCircuitStateChange ? { onCircuitStateChange } : undefined),
  },
];

const ASK = [{ role: "user" as const, content: "hello" }];

describe("AI client breakers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("the Groq client reports each state change through onCircuitStateChange", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const changes: Array<[CircuitState, CircuitState]> = [];
    const fetchMock = vi.fn().mockImplementation(async () => new Response("down", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = createGroqClient(config, {
      onCircuitStateChange: (from, to) => changes.push([from, to]),
    });

    await client.complete(ASK).catch(() => {});
    expect(changes).toEqual([["closed", "open"]]);

    vi.advanceTimersByTime(1_000);
    fetchMock.mockImplementation(async () => completion("ok"));
    await client.complete(ASK);

    expect(changes).toEqual([
      ["closed", "open"],
      ["open", "half_open"],
      ["half_open", "closed"],
    ]);
  });

  it.each(cases)("$name: half open sends 1 trial and refuses calls made while it runs", async ({
    create,
  }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fetchMock = vi.fn().mockImplementation(async () => new Response("down", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = create();

    await client.complete(ASK).catch(() => {});
    vi.advanceTimersByTime(1_000);

    let finishTrial: (response: Response) => void = () => {};
    fetchMock.mockReset();
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finishTrial = resolve;
        }),
    );
    fetchMock.mockImplementation(async () => completion("not the trial"));

    const trial = client.complete(ASK);
    const refused = await client.complete(ASK).catch((error: unknown) => error);

    expect(refused).toMatchObject({ errorType: "circuit_open" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    finishTrial(completion("trial"));
    await expect(trial).resolves.toBe("trial");
    await expect(client.complete(ASK)).resolves.toBe("not the trial");
  });
});
