/**
 * A Dot's languages in its calls. Codex's realtime start has no language field (checked on
 * `codex app-server` 0.174.0), so they reach the voice only as its starting history.
 */

const CZECH = /^(cs|cz|czech|čeština|cestina|česky|cesky)$/iu;

/** The first of the Dot's languages is Czech; T3's own spoken lines then are Czech. */
export function firstLanguageIsCzech(languages: ReadonlyArray<string>): boolean {
  const first = languages[0];
  return first !== undefined && CZECH.test(first.trim());
}

interface InitialItem {
  readonly role: "developer" | "user" | "assistant";
  readonly text: string;
}

/**
 * The voice's starting history for the Dot's languages: which ones the owner speaks and, with
 * two or more, a short made-up exchange where the owner switches and the voice follows.
 */
export function languageItems(languages: ReadonlyArray<string>): ReadonlyArray<InitialItem> {
  const [first, second] = languages;
  if (first === undefined) return [];
  const rule: InitialItem = {
    role: "developer",
    text: `The user speaks ${languages.join(", ")}. Always answer in the language of the user's last words. When the user switches to another of these languages, switch with them at once and keep the new language until they switch again.`,
  };
  if (second === undefined) return [rule];
  return [
    rule,
    { role: "developer", text: "An example of a language switch, before this call started:" },
    { role: "user", text: `(in ${first}) Is the build done?` },
    { role: "assistant", text: `(in ${first}) One moment, I'm asking.` },
    { role: "user", text: `(in ${second}) And the tests?` },
    { role: "assistant", text: `(in ${second}) One moment, I'm asking.` },
    {
      role: "developer",
      text: "End of the example. Never say the language in brackets; just speak it. The call starts now.",
    },
  ];
}
