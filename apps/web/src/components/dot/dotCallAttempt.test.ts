import { describe, expect, it, vi } from "vite-plus/test";

import { createDotCallAttempts, keepForAttempt } from "./dotCallAttempt";

const fakeStream = () => {
  const track = { stop: vi.fn() };
  return { track, stream: { getTracks: () => [track] } };
};

describe("createDotCallAttempts", () => {
  it("ends an attempt on hang-up and on a newer attempt", () => {
    const attempts = createDotCallAttempts();
    const first = attempts.begin();
    expect(first.isCurrent()).toBe(true);

    attempts.cancel();
    expect(first.isCurrent()).toBe(false);

    const second = attempts.begin();
    const third = attempts.begin();
    expect(second.isCurrent()).toBe(false);
    expect(third.isCurrent()).toBe(true);
  });
});

describe("keepForAttempt", () => {
  it("stops the microphone that arrives after a hang-up", () => {
    const attempts = createDotCallAttempts();
    const attempt = attempts.begin();
    const { track, stream } = fakeStream();

    attempts.cancel();

    expect(keepForAttempt(attempt, stream)).toBeNull();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("hands the microphone to a current attempt", () => {
    const attempt = createDotCallAttempts().begin();
    const { track, stream } = fakeStream();

    expect(keepForAttempt(attempt, stream)).toBe(stream);
    expect(track.stop).not.toHaveBeenCalled();
  });
});
