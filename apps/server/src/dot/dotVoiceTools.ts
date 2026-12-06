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
    'Transfer the call to another Dot when the owner asks ("transfer me to Jeff"): this call ends and that Dot speaks to them at once, knowing what they want.',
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
        notEnding: "Nezavěšuju, rozloučení nezaznělo.",
        notTransferring: (name: string) => `Nepřepojuju, o přepojení na ${name} nikdo nežádal.`,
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
        notEnding: "Not hanging up: you did not say goodbye.",
        notTransferring: (name: string) => `Not transferring: you did not ask for ${name}.`,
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

/** A name as speech-to-text may spell it: lower case, no accents, letters and digits only. */
const plainName = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        previous[j]! + 1,
        row[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = row;
  }
  return previous[b.length]!;
}

const SOUND_GROUPS = ["bfpv", "cgjkqsxz", "dt", "l", "mn", "r"];

/** Soundex's letter groups over the whole name, the first letter too: Jeff and Geoff agree. */
function soundKey(name: string): string {
  let key = "";
  let last = "";
  for (const letter of name) {
    const group = SOUND_GROUPS.findIndex((letters) => letters.includes(letter));
    const code = group === -1 ? "" : String(group + 1);
    // A vowel parts two equal codes; h and w do not.
    if (code === "" && letter !== "h" && letter !== "w") last = "";
    if (code !== "" && code !== last) key += code;
    if (code !== "") last = code;
  }
  return key;
}

/** Speech-to-text misspells names: within 2 letters, or sounding alike. */
function soundsLikeName(said: string, name: string): boolean {
  const heard = plainName(said);
  const own = plainName(name);
  if (heard === "" || own === "") return false;
  return editDistance(heard, own) <= 2 || soundKey(heard) === soundKey(own);
}

/**
 * `transfer`: the Dot it goes to, matched by name without case or spacing, else the one Dot whose
 * name sounds like the spoken one; or the sentence the voice says instead. This Dot, an unknown
 * name and a name several Dots sound like are refused.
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
  const alike = dots.filter((candidate) => soundsLikeName(said, candidate.name));
  const dot =
    dots.find((candidate) => key(candidate.name) === key(said)) ??
    (alike.length === 1 ? alike[0] : undefined);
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
export function handoverLine(from: string, handover: string): string {
  return `T3: The owner was just transferred to you from ${from}. They want: "${handover}". Greet them now in one sentence that says what they want, and wait for them before you do anything.`;
}

const plainWords = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("’", "'");

// The owner's own ways to end a call, in English and Czech, without accents.
const ENDS_CALL =
  /\b(bye|goodbye|that'?s all|that is all|hang up|end the call|to je vse|to je vsechno|nashle|na shledanou|zaves|konec hovoru)\b/u;
// What the owner may add after a goodbye: thanks, in English and Czech, without accents.
const AFTER_GOODBYE = /^(thanks|thank you( (so|very) much)?|cheers|(moc )?dekuj[iu]|diky)$/u;
// The owner's own ways to ask for another Dot.
const ASKS_TRANSFER =
  /\b(transfer|connect|put me through|switch|(talk|speak) (to|with)|prepoj\w*|spoj\w*|predej\w*|chci mluvit)\b/u;

/**
 * Whether the owner's last spoken words end the call; only then does a hang-up run. The goodbye
 * is the last thing said, followed at most by thanks or this Dot's name: "I said bye earlier, keep
 * talking" goes on.
 */
export function ownerEndsCall(words: string, name: string): boolean {
  const own = plainWords(name).trim();
  const clauses = plainWords(words)
    .split(/[.,!?;:]+/u)
    .map((clause) => clause.trim())
    .filter((clause) => clause !== "");
  let last = clauses.pop();
  while (last !== undefined && (AFTER_GOODBYE.test(last) || last === own)) last = clauses.pop();
  return last !== undefined && ENDS_CALL.test(last);
}

/**
 * Whether the owner's last spoken words ask for a transfer to that Dot: a transfer word and the
 * Dot's name as speech-to-text may spell it, both.
 */
export function ownerAsksTransfer(words: string, name: string): boolean {
  const plain = plainWords(words);
  return (
    ASKS_TRANSFER.test(plain) &&
    plain.split(/[^\p{L}\p{N}]+/u).some((word) => word.length >= 3 && soundsLikeName(word, name))
  );
}
