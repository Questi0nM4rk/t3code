import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  getDescriptorStringValue,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import {
  runAtomCommand,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DOT_PERSONALITY_MAX_LENGTH,
  type Dot,
  type DotVoiceOptions,
  type DotVoiceSettings,
  type EnvironmentId,
  type ModelSelection,
  type ProviderOptionDescriptor,
  type ServerProvider,
} from "@t3tools/contracts";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";
import { orbLookProblems, type OrbLook } from "@t3tools/shared/orbLook";
import { T, useGT } from "gt-react";
import { useEffect, useId, useState } from "react";

import { OrbEditor } from "../../dot-orb";
import { ensureLocalApi } from "../../localApi";
import { getProviderModelCapabilities } from "../../providerModels";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { dotCreate, dotDelete, dotUpdate, dotVoiceOptions } from "../../state/dot";
import { useEnvironmentProviders } from "../../state/environments";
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

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;

/** What the window edits: a new Dot (`dot` null) with its first look, or an existing Dot. */
export interface DotEditorTarget {
  readonly dot: Dot | null;
  readonly look: OrbLook;
}

/** One of the model's own options by its id, as the model picker reads it. */
function modelOption(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
  id: "reasoningEffort" | "serviceTier",
): SelectDescriptor | null {
  return (
    descriptors.find(
      (descriptor): descriptor is SelectDescriptor =>
        descriptor.type === "select" && descriptor.id === id,
    ) ?? null
  );
}

/** The Codex instance's models, and the options of the selected one, as the model picker reads them. */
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
  return {
    models,
    effort: modelOption(descriptors, "reasoningEffort"),
    speed: modelOption(descriptors, "serviceTier"),
  };
}

function setOption(selection: ModelSelection, id: string, value: string): ModelSelection {
  const options = (selection.options ?? []).filter((option) => option.id !== id);
  return { ...selection, options: [...options, { id, value }] };
}

function SettingSelect(props: {
  readonly label: string;
  readonly value: string | null;
  /** Shown while nothing is picked. */
  readonly shown: string;
  readonly items: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly testId: string;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{props.label}</Label>
      <Select
        value={props.value}
        disabled={props.items.length === 0}
        onValueChange={(value) => {
          if (typeof value === "string") props.onChange(value);
        }}
      >
        <SelectTrigger id={id} aria-label={props.label} data-testid={props.testId}>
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
    </div>
  );
}

/** The voice, the Dot thread's model, its reasoning effort and its speed (the Codex service tier). */
function VoiceSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly options: DotVoiceOptions;
  readonly voice: string | undefined;
  readonly selection: ModelSelection;
  readonly onVoiceChange: (voice: string) => void;
  readonly onSelectionChange: (selection: ModelSelection) => void;
}) {
  const gt = useGT();
  const providers = useEnvironmentProviders().get(props.environmentId) ?? [];
  const { models, effort, speed } = modelChoices(providers, props.selection);
  const choices = (descriptor: SelectDescriptor | null) =>
    descriptor === null
      ? []
      : selectableProviderOptionChoices(descriptor).map((option) => ({
          value: option.id,
          label: option.label,
        }));
  const shownChoice = (descriptor: SelectDescriptor | null) => {
    const value = getDescriptorStringValue(descriptor, props.selection);
    return {
      value,
      label: descriptor?.options.find((option) => option.id === value)?.label ?? "",
    };
  };
  const shownEffort = shownChoice(effort);
  const shownSpeed = shownChoice(speed);
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <SettingSelect
        label={gt("Voice", { $context: "the voice a Dot speaks with" })}
        value={props.voice ?? null}
        shown={props.voice ?? gt("Default", { $context: "marks the default option" })}
        items={props.options.voices.map((voice) => ({ value: voice, label: voice }))}
        testId="dot-editor-voice"
        onChange={props.onVoiceChange}
      />
      <SettingSelect
        label={gt("Background model")}
        value={props.selection.model}
        shown={
          models.find((model) => model.slug === props.selection.model)?.name ??
          props.selection.model
        }
        items={models.map((model) => ({ value: model.slug, label: model.name }))}
        testId="dot-editor-model"
        // Another model offers its own levels and tiers, so the options start from its defaults.
        onChange={(model) => props.onSelectionChange({ ...props.selection, model, options: [] })}
      />
      <SettingSelect
        label={gt("Reasoning effort")}
        value={shownEffort.value}
        shown={shownEffort.label}
        items={choices(effort)}
        testId="dot-editor-effort"
        onChange={(value) =>
          props.onSelectionChange(setOption(props.selection, "reasoningEffort", value))
        }
      />
      <SettingSelect
        label={gt("Speed")}
        value={shownSpeed.value}
        shown={shownSpeed.label}
        items={choices(speed)}
        testId="dot-editor-speed"
        onChange={(value) =>
          props.onSelectionChange(setOption(props.selection, "serviceTier", value))
        }
      />
    </div>
  );
}

/** The voice, and the model, effort and tier the window shows, as the Dot's settings to save. */
function voiceSettingsFrom(
  providers: ReadonlyArray<ServerProvider>,
  voice: string | undefined,
  selection: ModelSelection,
): DotVoiceSettings {
  const choices = modelChoices(providers, selection);
  const effort = getDescriptorStringValue(choices.effort, selection);
  const tier = getDescriptorStringValue(choices.speed, selection);
  return {
    ...(voice === undefined ? {} : { voice }),
    model: selection.model,
    ...(effort === null ? {} : { reasoningEffort: effort }),
    ...(tier === null ? {} : { serviceTier: tier }),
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
  const [voice, setVoice] = useState(dot?.voice.voice);
  const [picked, setPicked] = useState<ModelSelection | null>(null);
  const { busy, setBusy } = props;
  const [error, setError] = useState<string | null>(null);
  const providers = useEnvironmentProviders().get(props.environmentId) ?? [];
  const [options, setOptions] = useState<DotVoiceOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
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
  const selection = picked ?? options?.modelSelection ?? null;
  const canSave =
    !busy && selection !== null && name.trim().length > 0 && orbLookProblems(look).length === 0;

  const save = async () => {
    if (selection === null) return;
    const settings = {
      name: name.trim(),
      look,
      personality,
      voice: voiceSettingsFrom(providers, voice, selection),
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

  const remove = async () => {
    if (dot === null) return;
    const confirmed = await settlePromise(() =>
      ensureLocalApi().dialogs.confirm(
        gt('Delete the Dot "{name}"?\nIts thread is archived, so its history stays.', {
          name: dot.name,
        }),
        { variant: "destructive" },
      ),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return;
    setBusy(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      dotDelete,
      { environmentId: props.environmentId, input: { dotId: dot.id } },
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
        <div className="grid gap-6">
          <OrbEditor value={look} onChange={setLook} />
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
          {options !== null && selection !== null ? (
            <VoiceSettings
              environmentId={props.environmentId}
              options={options}
              voice={voice}
              selection={selection}
              onVoiceChange={setVoice}
              onSelectionChange={setPicked}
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
            <p role="alert" className="text-destructive-foreground text-sm">
              {error}
            </p>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        {dot === null ? null : (
          <Button
            variant="destructive-outline"
            className="sm:me-auto"
            disabled={busy}
            data-testid="dot-editor-delete"
            onClick={() => void remove()}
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
    </>
  );
}

/**
 * The create and edit window of a Dot: its look, name, personality and voice settings. Nothing
 * is saved until Save; Cancel and closing drop the draft.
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
