export interface DotCallAttempt {
  readonly isCurrent: () => boolean;
}

/** Each call attempt gets an identity before its first await; a hang-up or a newer attempt ends it. */
export function createDotCallAttempts() {
  let current = 0;
  return {
    begin: (): DotCallAttempt => {
      const id = ++current;
      return { isCurrent: () => current === id };
    },
    cancel: () => {
      current++;
    },
  };
}

interface StoppableStream {
  getTracks(): ReadonlyArray<{ stop(): void }>;
}

/** A stream that arrives for an ended attempt is stopped at once, so its microphone closes. */
export function keepForAttempt<S extends StoppableStream>(
  attempt: DotCallAttempt,
  stream: S,
): S | null {
  if (attempt.isCurrent()) return stream;
  for (const track of stream.getTracks()) track.stop();
  return null;
}
