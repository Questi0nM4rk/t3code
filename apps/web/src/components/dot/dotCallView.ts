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

/** The voice can start answering before the user's words are final, so each role keeps its own open caption. */
function withCaption(
  captions: ReadonlyArray<DotCaption>,
  role: DotCallRole,
  update: (open: DotCaption | undefined) => DotCaption,
): DotCaption[] {
  const index = captions.findLastIndex((caption) => caption.role === role && !caption.final);
  if (index === -1) return [...captions, update(undefined)].slice(-MAX_CAPTIONS);
  return captions.map((caption, at) => (at === index ? update(caption) : caption));
}

export function reduceDotCallView(view: DotCallView, event: DotCallEvent): DotCallView {
  switch (event.type) {
    case "transcript.delta":
      return {
        ...view,
        captions: withCaption(view.captions, event.role, (open) => ({
          role: event.role,
          text: (open?.text ?? "") + event.delta,
          final: false,
        })),
      };
    case "transcript.done":
      return {
        ...view,
        captions: withCaption(view.captions, event.role, () => ({
          role: event.role,
          text: event.text,
          final: true,
        })),
      };
    case "relay.started":
      return { ...view, working: event.text };
    case "relay.done":
      return { ...view, working: null };
    case "closed":
      return { ...view, working: null, closed: true, closedReason: event.reason };
  }
}
