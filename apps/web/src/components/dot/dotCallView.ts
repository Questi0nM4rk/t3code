import type { DotCallEvent, DotCallRole } from "@t3tools/contracts";

export interface DotCaption {
  readonly role: DotCallRole;
  readonly text: string;
  readonly final: boolean;
}

export interface DotCallView {
  readonly captions: ReadonlyArray<DotCaption>;
  /** The spoken request the Dot thread is working on, between relay start and done. */
  readonly working: string | null;
  readonly closed: boolean;
  readonly closedReason: string | null;
}

const MAX_CAPTIONS = 4;

export const EMPTY_DOT_CALL_VIEW: DotCallView = {
  captions: [],
  working: null,
  closed: false,
  closedReason: null,
};

function withCaption(captions: ReadonlyArray<DotCaption>, next: DotCaption): DotCaption[] {
  const last = captions.at(-1);
  const kept =
    last !== undefined && last.role === next.role && !last.final ? captions.slice(0, -1) : captions;
  return [...kept, next].slice(-MAX_CAPTIONS);
}

export function reduceDotCallView(view: DotCallView, event: DotCallEvent): DotCallView {
  switch (event.type) {
    case "transcript.delta": {
      const last = view.captions.at(-1);
      const text =
        last !== undefined && last.role === event.role && !last.final
          ? last.text + event.delta
          : event.delta;
      return {
        ...view,
        captions: withCaption(view.captions, { role: event.role, text, final: false }),
      };
    }
    case "transcript.done":
      return {
        ...view,
        captions: withCaption(view.captions, { role: event.role, text: event.text, final: true }),
      };
    case "relay.started":
      return { ...view, working: event.text };
    case "relay.done":
      return { ...view, working: null };
    case "closed":
      return { ...view, working: null, closed: true, closedReason: event.reason };
  }
}
