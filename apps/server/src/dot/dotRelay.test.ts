import { describe, expect, it } from "@effect/vitest";
import { RunId } from "@t3tools/contracts";

import {
  DOT_RELAY_NO_ANSWER,
  DOT_RELAY_NO_RUN,
  DOT_RELAY_STILL_WORKING,
  extractRelayInput,
  ownerSpeaksCzech,
  parseRelayRequest,
  relayAnswer,
} from "./dotRelay.ts";

const run = RunId.make("run-1");
const other = RunId.make("run-0");

describe("extractRelayInput", () => {
  it("takes the words inside <input> when Codex wraps them", () => {
    expect(extractRelayInput("<input>\nWhich threads wait for me?\n</input>")).toBe(
      "Which threads wait for me?",
    );
    expect(extractRelayInput("Request: <input>status of hook-kit</input> please")).toBe(
      "status of hook-kit",
    );
  });

  it("keeps unwrapped words", () => {
    expect(extractRelayInput("  Which threads wait for me? ")).toBe("Which threads wait for me?");
  });
});

describe("parseRelayRequest", () => {
  it("refuses an effort outside low, medium and high", () => {
    expect(parseRelayRequest({ text: "hi", effort: "max" }).ok).toBe(false);
  });

  it("refuses a request with no words", () => {
    expect(parseRelayRequest({ text: "<input> </input>", effort: "low" }).ok).toBe(false);
  });
});

describe("relayAnswer", () => {
  it("answers with the run's last non-empty assistant message", () => {
    expect(
      relayAnswer({
        timedOut: false,
        runId: run,
        messages: [
          { role: "assistant", text: "From an older run.", runId: other },
          { role: "user", text: "T3: Spoken in a voice call.\nstatus?", runId: run },
          { role: "assistant", text: "Two threads wait for you.", runId: run },
          { role: "assistant", text: "  ", runId: run },
        ],
      }),
    ).toBe("Two threads wait for you.");
  });

  it("says the agent is still working when the wait timed out", () => {
    expect(relayAnswer({ timedOut: true, runId: run, messages: [] })).toBe(DOT_RELAY_STILL_WORKING);
  });

  it("says no run started when the message started none", () => {
    expect(relayAnswer({ timedOut: false, runId: null, messages: [] })).toBe(DOT_RELAY_NO_RUN);
  });

  it("never answers with another run's message", () => {
    expect(
      relayAnswer({
        timedOut: false,
        runId: run,
        messages: [{ role: "assistant", text: "From an older run.", runId: other }],
      }),
    ).toBe(DOT_RELAY_NO_ANSWER);
  });
});

describe("ownerSpeaksCzech", () => {
  it("counts Czech letters against Polish ones", () => {
    expect(ownerSpeaksCzech(["Co dělá vlákno hook-kit? Řekni mi stav."])).toBe(true);
    expect(ownerSpeaksCzech(["Co robi wątek? Pokaż zmiany."])).toBe(false);
    expect(ownerSpeaksCzech([])).toBe(false);
  });
});
