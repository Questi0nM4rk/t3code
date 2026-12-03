import type { DotCallEvent, DotCallRole, DotCallTransfer } from "@t3tools/contracts";

export interface DotCaption {
  readonly role: DotCallRole;
  readonly text: string;
  readonly final: boolean;
}

export interface DotCallView {
  readonly captions: ReadonlyArray<DotCaption>;
  /** Spoken requests the Dot thread works on, by relay call, oldest first. */
  readonly working: ReadonlyArray<{ readonly callId: string; readonly text: string }>;
  readonly closed: boolean;
  readonly closedReason: string | null;
  /** The Dot the voice transferred the call to; the client calls it at once. */
  readonly transfer: DotCallTransfer | null;
}

const MAX_CAPTIONS = 4;

export const EMPTY_DOT_CALL_VIEW: DotCallView = {
  captions: [],
  working: [],
  closed: false,
  closedReason: null,
  transfer: null,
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
      return {
        ...view,
        working: [
          ...view.working.filter((relay) => relay.callId !== event.callId),
          { callId: event.callId, text: event.text },
        ],
      };
    case "relay.done":
      return { ...view, working: view.working.filter((relay) => relay.callId !== event.callId) };
    case "closed":
      return {
        ...view,
        working: [],
        closed: true,
        closedReason: event.reason,
        transfer: event.transfer ?? null,
      };
  }
}
