import { DOT_HANDOVER_MAX_LENGTH, type DotId, type DotRing } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/**
 * The tools the call's helper calls beside `relay`, answered by T3 at once. Codex's realtime v3
 * takes no tools of its own: the voice hands every request to the helper, which picks the tool.
 */
export const DOT_HANG_UP_TOOL = {
  type: "function",
  name: "hang_up",
  description:
    'End the call. Only when the owner explicitly ends it ("bye", "that\'s all", "to je vše"); never on your own, never on silence.',
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
} as const;

export const DOT_LIST_DOTS_TOOL = {
  type: "function",
  name: "list_dots",
  description:
    "List the Dots, the owner's voice assistants: each name, the first line of its personality, and which one is this Dot.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
} as const;

export const DOT_TRANSFER_TOOL = {
  type: "function",
  name: "transfer",
  description:
    'Transfer the call to another Dot when the owner asks ("transfer me to Jeff"): this call ends and that Dot speaks to him at once, knowing what he wants.',
  inputSchema: {
    type: "object",
    properties: {
      dot: { type: "string", description: "The Dot's name as the owner said it." },
      handover: {
        type: "string",
        description: "One short sentence: what the owner wants from that Dot.",
      },
    },
    required: ["dot", "handover"],
    additionalProperties: false,
  },
} as const;

export const DOT_WHO_CALLED_TOOL = {
  type: "function",
  name: "who_called",
  description:
    "Which threads rang this Dot and what they wanted: those still waiting, and those reported in this call.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
} as const;

const TransferArguments = Schema.Struct({ dot: Schema.String, handover: Schema.String });
const decodeTransferArguments = Schema.decodeUnknownOption(TransferArguments);

interface NamedDot {
  readonly id: DotId;
  readonly name: string;
}

/** What T3 says back for each tool, in the owner's language. */
export function voiceToolLines(czech: boolean) {
  return czech
    ? {
        bye: "Na slyšenou.",
        transferring: (name: string) => `Přepojuju tě na ${name}.`,
        unknownDot: (said: string, names: string) =>
          `Dot jménem ${said} neexistuje. Doty jsou: ${names}.`,
        sameDot: (name: string) => `Tohle už je ${name}.`,
        badTransfer: "transfer potřebuje jméno Dota a co od něj chce.",
        dots: "Doty",
        thisDot: "tenhle",
        nobodyCalled: "Nikdo nevolal.",
        waiting: "Čekají",
        reported: "Řečeno v tomto hovoru",
      }
    : {
        bye: "Bye.",
        transferring: (name: string) => `Transferring you to ${name}.`,
        unknownDot: (said: string, names: string) =>
          `There is no Dot named ${said}. The Dots are: ${names}.`,
        sameDot: (name: string) => `This is ${name} already.`,
        badTransfer: "transfer needs the Dot's name and what the owner wants.",
        dots: "The Dots",
        thisDot: "this one",
        nobodyCalled: "No thread called.",
        waiting: "Waiting",
        reported: "Reported in this call",
      };
}

export type VoiceToolLines = ReturnType<typeof voiceToolLines>;

/** `list_dots`: every Dot by name, this one marked, with its personality's first line. */
export function listDotsText(
  lines: VoiceToolLines,
  dots: ReadonlyArray<{ readonly id: DotId; readonly name: string; readonly personality: string }>,
  thisDotId: DotId,
): string {
  const entries = dots.map((dot) => {
    const name = dot.id === thisDotId ? `${dot.name} (${lines.thisDot})` : dot.name;
    return dot.personality === "" ? name : `${name}: ${dot.personality}`;
  });
  return `${lines.dots}: ${entries.join("; ")}`;
}

/**
 * `transfer`: the Dot it goes to, matched by name without case or spacing, or the sentence the
 * voice says instead. This Dot and an unknown name are refused.
 */
export function pickTransfer(
  lines: VoiceToolLines,
  args: unknown,
  dots: ReadonlyArray<NamedDot>,
  thisDotId: DotId,
):
  | { readonly ok: true; readonly dot: NamedDot; readonly handover: string }
  | { readonly ok: false; readonly text: string } {
  const decoded = decodeTransferArguments(args);
  const said = decoded._tag === "Some" ? decoded.value.dot.trim() : "";
  // Capped where it enters, so it fits the contract of the call it starts.
  const handover =
    decoded._tag === "Some"
      ? decoded.value.handover.trim().slice(0, DOT_HANDOVER_MAX_LENGTH).trim()
      : "";
  if (said === "" || handover === "") return { ok: false, text: lines.badTransfer };
  const key = (name: string) => name.trim().toLowerCase();
  const dot = dots.find((candidate) => key(candidate.name) === key(said));
  if (dot === undefined) {
    return { ok: false, text: lines.unknownDot(said, dots.map((other) => other.name).join(", ")) };
  }
  if (dot.id === thisDotId) return { ok: false, text: lines.sameDot(dot.name) };
  return { ok: true, dot, handover };
}

/** `who_called`: this Dot's rings still waiting, then those reported in this call. */
export function whoCalledText(
  lines: VoiceToolLines,
  waiting: ReadonlyArray<DotRing>,
  reported: ReadonlyArray<DotRing>,
): string {
  const list = (rings: ReadonlyArray<DotRing>) =>
    rings.map((ring) => `"${ring.title}": ${ring.message}`).join("; ");
  const parts = [
    ...(waiting.length === 0 ? [] : [`${lines.waiting}: ${list(waiting)}`]),
    ...(reported.length === 0 ? [] : [`${lines.reported}: ${list(reported)}`]),
  ];
  return parts.length === 0 ? lines.nobodyCalled : parts.join(". ");
}

/** The developer line that has the Dot a call was transferred to speak first. */
export function handoverLine(handover: string): string {
  return `T3: The owner was just transferred to you from another Dot. He wants: "${handover}". Greet him now in one sentence that says what he wants, and wait for him before you do anything.`;
}
