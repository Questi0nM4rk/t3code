import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { selectableProviderOptionChoices } from "@t3tools/client-runtime/model-traits";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DOT_LANGUAGE_MAX_LENGTH,
  DOT_LANGUAGES_MAX,
  DOT_NAME_MAX_LENGTH,
  DOT_PERSONALITY_MAX_LENGTH,
  type Dot,
  type DotDeleteInput,
  type DotVoiceOptions,
  type DotVoiceSettings,
  type EnvironmentId,
  type ModelSelection,
  type ProviderOptionDescriptor,
  type ServerProvider,
} from "@t3tools/contracts";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";
import { orbLookProblems, type OrbLook } from "@t3tools/shared/orbLook";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { PlayIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { OrbEditor } from "../../dot-orb";
import { getProviderModelCapabilities } from "../../providerModels";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { dotCreate, dotDelete, dotList, dotUpdate, dotVoiceOptions } from "../../state/dot";
import { useEnvironmentProviders } from "../../state/environments";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { playDotVoicePreview } from "./dotVoicePreview";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;

/** The item that clears a setting, so the Dot takes the default again. */
const DEFAULT_ITEM = "\u0000default";

/** What the window edits: a new Dot (`dot` null) with its first look, or an existing Dot. */
export interface DotEditorTarget {
  readonly dot: Dot | null;
  readonly look: OrbLook;
}

/** The Codex instance's models, and the service tier of the selected one, as the model picker reads them. */
function modelChoices(providers: ReadonlyArray<ServerProvider>, selection: ModelSelection) {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const models = (provider?.models ?? []).filter(
    (model) => model.isLegacy !== true || model.slug === selection.model,
  );
  const descriptors =
    provider === undefined
      ? []
      : getProviderOptionDescriptors({
          caps: getProviderModelCapabilities(models, selection.model, provider.driver),
          selections: selection.options,
        });
  const speed =
    descriptors.find(
      (descriptor): descriptor is SelectDescriptor =>
        descriptor.type === "select" && descriptor.id === "serviceTier",
    ) ?? null;
  return { models, speed };
}

function SettingSelect(props: {
  readonly label: string;
  readonly value: string;
  readonly shown: string;
  readonly items: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly testId: string;
  readonly onChange: (value: string) => void;
  /** Beside the dropdown, such as the voice's play button. */
  readonly action?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{props.label}</Label>
      <div className="flex gap-2">
        <Select
          value={props.value}
          onValueChange={(value) => {
            if (typeof value === "string") props.onChange(value);
          }}
        >
          <SelectTrigger
            id={id}
            className="min-w-0 flex-1"
            aria-label={props.label}
            data-testid={props.testId}
          >
            <SelectValue>{props.shown}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {props.items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {props.action}
      </div>
    </div>
  );
}

/** What the window sets on the Dot; an absent field is the default. */
interface VoiceDraft {
  readonly voice: string | undefined;
  readonly model: string | undefined;
  readonly serviceTier: string | undefined;
}

/** The voice and its preview, the Dot thread's model and its speed (the Codex service tier). */
function VoiceSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly dotId: Dot["id"] | null;
  readonly options: DotVoiceOptions;
  readonly draft: VoiceDraft;
  readonly onChange: (draft: VoiceDraft) => void;
  readonly onPreviewError: (message: string | null) => void;
}) {
  const gt = useGT();
  const providers = useEnvironmentProviders().get(props.environmentId) ?? [];
  const [previewing, setPreviewing] = useState(false);
  const fallback = props.options.modelSelection;
  const { draft } = props;
  const defaults = modelChoices(providers, fallback);
  const { models, speed } = modelChoices(providers, {
    instanceId: fallback.instanceId,
    model: draft.model ?? fallback.model,
    options:
      draft.serviceTier === undefined ? [] : [{ id: "serviceTier", value: draft.serviceTier }],
  });
  const defaultLabel = gt("Default", { $context: "marks the default option" });
  const nameOf = (slug: string) => models.find((model) => model.slug === slug)?.name ?? slug;
  const tierOptions = speed === null ? [] : selectableProviderOptionChoices(speed);
  const defaultTier =
    defaults.speed?.options.find((option) => option.isDefault === true)?.label ?? null;
  const defaultOf = (value: string | null) =>
    value === null ? defaultLabel : gt("Default ({value})", { value });
  const pick = (value: string) => (value === DEFAULT_ITEM ? undefined : value);

  // Closing the editor stops the voice: its audio and its connection.
  const previewStop = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleanup only: unmounting the editor aborts a playing preview, which holds a peer connection and audio
  useEffect(() => () => previewStop.current?.abort(), []);

  const preview = () => {
    setPreviewing(true);
    props.onPreviewError(null);
    const stop = new AbortController();
    previewStop.current = stop;
    void playDotVoicePreview(
      props.environmentId,
      props.dotId,
      draft.voice ?? null,
      stop.signal,
    ).then(
      () => setPreviewing(false),
      (error: unknown) => {
        setPreviewing(false);
        props.onPreviewError(thrownErrorMessage(error) ?? gt("The voice could not be played."));
      },
    );
  };

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <SettingSelect
          label={gt("Voice", { $context: "the voice a Dot speaks with" })}
          value={draft.voice ?? DEFAULT_ITEM}
          shown={draft.voice ?? defaultLabel}
          items={[
            { value: DEFAULT_ITEM, label: defaultLabel },
            ...props.options.voices.map((voice) => ({ value: voice, label: voice })),
          ]}
          testId="dot-editor-voice"
          onChange={(value) => props.onChange({ ...draft, voice: pick(value) })}
          action={
            <Button
              variant="outline"
              size="icon"
              aria-label={gt("Play this voice")}
              data-testid="dot-editor-voice-preview"
              disabled={previewing}
              onClick={preview}
            >
              <PlayIcon />
            </Button>
          }
        />
        <SettingSelect
          label={gt("Background model")}
          value={draft.model ?? DEFAULT_ITEM}
          shown={
            draft.model === undefined ? defaultOf(nameOf(fallback.model)) : nameOf(draft.model)
          }
          items={[
            { value: DEFAULT_ITEM, label: defaultOf(nameOf(fallback.model)) },
            ...models.map((model) => ({ value: model.slug, label: model.name })),
          ]}
          testId="dot-editor-model"
          // Another model offers its own tiers, so the speed returns to the default.
          onChange={(value) =>
            props.onChange({ ...draft, model: pick(value), serviceTier: undefined })
          }
        />
        <SettingSelect
          label={gt("Speed")}
          value={draft.serviceTier ?? DEFAULT_ITEM}
          shown={
            draft.serviceTier === undefined
              ? defaultOf(defaultTier)
              : (tierOptions.find((option) => option.id === draft.serviceTier)?.label ??
                draft.serviceTier)
          }
          items={[
            { value: DEFAULT_ITEM, label: defaultOf(defaultTier) },
            ...tierOptions
              .filter((option) => option.isDefault !== true)
              .map((option) => ({ value: option.id, label: option.label })),
          ]}
          testId="dot-editor-speed"
          onChange={(value) => props.onChange({ ...draft, serviceTier: pick(value) })}
        />
      </div>
      <p className="text-muted-foreground text-sm" data-testid="dot-editor-effort-note">
        <T>Reasoning effort is picked automatically for each request, from what it asks.</T>
      </p>
    </div>
  );
}

/** The languages the owner speaks with the Dot: typed, Enter makes a chip, × removes it. */
function LanguageChips(props: {
  readonly languages: ReadonlyArray<string>;
  readonly onChange: (languages: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const id = useId();
  const [typed, setTyped] = useState("");
  const add = () => {
    const language = typed.trim();
    if (language === "") return;
    const key = language.toLowerCase();
    if (!props.languages.some((known) => known.toLowerCase() === key)) {
      props.onChange([...props.languages, language]);
    }
    setTyped("");
  };
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>
        <T>Languages</T>
      </Label>
      {props.languages.length === 0 ? null : (
        <ul className="flex flex-wrap gap-1.5" data-testid="dot-editor-languages">
          {props.languages.map((language) => (
            <li
              key={language}
              className="inline-flex items-center gap-1 rounded-full border bg-muted py-0.5 ps-2.5 pe-1 text-sm"
            >
              {language}
              <button
                type="button"
                className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                aria-label={gt("Remove {language}", { language })}
                onClick={() => {
                  props.onChange(props.languages.filter((known) => known !== language));
                  // The button unmounts with its chip; keep focus in the editor, not on the dialog.
                  document.getElementById(id)?.focus();
                }}
              >
                <XIcon className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Input
        id={id}
        value={typed}
        maxLength={DOT_LANGUAGE_MAX_LENGTH}
        disabled={props.languages.length >= DOT_LANGUAGES_MAX}
        placeholder={gt("Type a language, then Enter")}
        data-testid="dot-editor-language-input"
        onChange={(event) => setTyped(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          add();
        }}
      />
    </div>
  );
}

/** The voice settings the window saves: only what the owner set; the rest stays the default. */
function voiceSettingsFrom(draft: VoiceDraft): DotVoiceSettings {
  return {
    ...(draft.voice === undefined ? {} : { voice: draft.voice }),
    ...(draft.model === undefined ? {} : { model: draft.model }),
    ...(draft.serviceTier === undefined ? {} : { serviceTier: draft.serviceTier }),
  };
}

function DotEditorForm(props: {
  readonly environmentId: EnvironmentId;
  readonly target: DotEditorTarget;
  /** A save or delete runs; the dialog owns it, so it stays open until the outcome is shown. */
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const { dot } = props.target;
  const nameId = useId();
  const personalityId = useId();
  const [look, setLook] = useState(props.target.look);
  const [name, setName] = useState(dot?.name ?? "");
  const [personality, setPersonality] = useState(dot?.personality ?? "");
  const [languages, setLanguages] = useState<ReadonlyArray<string>>(dot?.languages ?? []);
  const [draft, setDraft] = useState<VoiceDraft>({
    voice: dot?.voice.voice,
    model: dot?.voice.model,
    serviceTier: dot?.voice.serviceTier,
  });
  const [deleting, setDeleting] = useState(false);
  const { busy, setBusy } = props;
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<DotVoiceOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const dots = AsyncResult.getOrElse(
    useAtomValue(dotList({ environmentId: props.environmentId, input: {} })),
    () => [],
  );
  const dotId = dot?.id ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server once per opening for the voices Codex lists and the model the Dot runs with
  useEffect(() => {
    const abort = new AbortController();
    void runAtomCommand(
      appAtomRegistry,
      dotVoiceOptions,
      { environmentId: props.environmentId, input: { dotId } },
      { reportFailure: false, signal: abort.signal },
    ).then((result) => {
      if (abort.signal.aborted) return;
      if (result._tag === "Success") setOptions(result.value);
      else setOptionsError(thrownErrorMessage(squashAtomCommandFailure(result)));
    });
    return () => abort.abort();
  }, [props.environmentId, dotId]);
  const canSave = !busy && options !== null && orbLookProblems(look).length === 0;

  /** Why the name cannot be saved, or null: trimmed, 1 to 32 characters, unique ignoring case. */
  const nameProblem = (trimmed: string) => {
    if (trimmed === "") return gt("Give the Dot a name.");
    if (trimmed.length > DOT_NAME_MAX_LENGTH) {
      return gt("A name has at most {max} characters.", { max: DOT_NAME_MAX_LENGTH });
    }
    const key = trimmed.toLowerCase();
    const other = dots.find(
      (candidate) => candidate.id !== dotId && candidate.name.toLowerCase() === key,
    );
    return other === undefined
      ? null
      : gt('Another Dot is named "{name}". Names are unique, ignoring case.', { name: other.name });
  };

  const save = async () => {
    const trimmed = name.trim();
    const problem = nameProblem(trimmed);
    if (problem !== null) {
      setError(problem);
      return;
    }
    const settings = {
      name: trimmed,
      look,
      personality,
      voice: voiceSettingsFrom(draft),
      ...(languages.length === 0 ? {} : { languages }),
    };
    setBusy(true);
    setError(null);
    const result =
      dot === null
        ? await runAtomCommand(
            appAtomRegistry,
            dotCreate,
            { environmentId: props.environmentId, input: settings },
            { reportFailure: false },
          )
        : await runAtomCommand(
            appAtomRegistry,
            dotUpdate,
            { environmentId: props.environmentId, input: { ...settings, dotId: dot.id } },
            { reportFailure: false },
          );
    setBusy(false);
    if (result._tag === "Failure") {
      setError(thrownErrorMessage(squashAtomCommandFailure(result)));
      return;
    }
    props.onDone();
  };

  const remove = async (keep: DotDeleteInput["keep"]) => {
    if (dot === null) return;
    setDeleting(false);
    setBusy(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      dotDelete,
      { environmentId: props.environmentId, input: { dotId: dot.id, keep } },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Failure") {
      setError(thrownErrorMessage(squashAtomCommandFailure(result)));
      return;
    }
    props.onDone();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {dot === null ? <T>Create Dot</T> : gt("Edit {name}", { name: dot.name })}
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <OrbEditor value={look} onChange={setLook}>
          <div className="grid gap-2">
            <Label htmlFor={nameId}>
              <T>Name</T>
            </Label>
            <Input
              id={nameId}
              value={name}
              data-testid="dot-editor-name"
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </div>
          <div className="grid gap-2">
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor={personalityId}>
                <T>Personality</T>
              </Label>
              <span
                className="text-muted-foreground text-xs tabular-nums"
                data-testid="dot-editor-personality-count"
              >
                {gt("{count}/{max} characters", {
                  count: personality.length,
                  max: DOT_PERSONALITY_MAX_LENGTH,
                })}
              </span>
            </div>
            <Textarea
              id={personalityId}
              rows={5}
              maxLength={DOT_PERSONALITY_MAX_LENGTH}
              value={personality}
              data-testid="dot-editor-personality"
              onChange={(event) => setPersonality(event.currentTarget.value)}
            />
          </div>
          <LanguageChips languages={languages} onChange={setLanguages} />
          {options !== null ? (
            <VoiceSettings
              environmentId={props.environmentId}
              dotId={dotId}
              options={options}
              draft={draft}
              onChange={setDraft}
              onPreviewError={setError}
            />
          ) : optionsError !== null ? (
            <p role="alert" className="text-destructive-foreground text-sm">
              {optionsError}
            </p>
          ) : (
            <p role="status" className="text-muted-foreground text-sm">
              <T>Loading the voices and models…</T>
            </p>
          )}
          {error === null ? null : (
            <p
              role="alert"
              className="text-destructive-foreground text-sm"
              data-testid="dot-editor-error"
            >
              {error}
            </p>
          )}
        </OrbEditor>
      </DialogPanel>
      <DialogFooter>
        {dot === null ? null : (
          <Button
            variant="destructive-outline"
            className="sm:me-auto"
            disabled={busy}
            data-testid="dot-editor-delete"
            onClick={() => setDeleting(true)}
          >
            <T>Delete</T>
          </Button>
        )}
        <Button variant="outline" disabled={busy} onClick={props.onDone}>
          <T>Cancel</T>
        </Button>
        <Button disabled={!canSave} data-testid="dot-editor-save" onClick={() => void save()}>
          <T>Save</T>
        </Button>
      </DialogFooter>
      {dot === null ? null : (
        <AlertDialog open={deleting} onOpenChange={setDeleting}>
          <AlertDialogPopup data-testid="dot-delete-dialog">
            <AlertDialogHeader>
              <AlertDialogTitle>
                {gt('Delete the Dot "{name}"?', { name: dot.name })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                <T>
                  Keep its thread archived and hidden, so its history stays, or delete its project
                  and threads for good. A call with it ends first.
                </T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="ghost" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button
                variant="outline"
                data-testid="dot-delete-keep"
                onClick={() => void remove("archive")}
              >
                <T>Keep it archived</T>
              </Button>
              <Button
                variant="destructive"
                data-testid="dot-delete-everything"
                onClick={() => void remove("everything")}
              >
                <T>Delete everything</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      )}
    </>
  );
}

/**
 * The create and edit window of a Dot: its look, name, personality, languages and voice
 * settings. Nothing is saved until Save; Cancel and closing drop the draft.
 */
export function DotEditorDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly target: DotEditorTarget | null;
  /** New on every opening, so the form starts from the target again. */
  readonly openKey: number;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        // Escape, an outside click or the close button would lose a running save's outcome.
        if (!open && busy) return;
        props.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-w-3xl" data-testid="dot-editor">
        {props.target === null ? null : (
          <DotEditorForm
            key={props.openKey}
            environmentId={props.environmentId}
            target={props.target}
            busy={busy}
            setBusy={setBusy}
            onDone={() => props.onOpenChange(false)}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
