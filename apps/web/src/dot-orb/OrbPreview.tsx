import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { DotOrb } from "./DotOrb";
import { isVoicedState, simulatedVoiceLevel, type OrbState } from "./orbGeometry";
import type { OrbLook } from "@t3tools/shared/orbLook";

const ORB_STATES: readonly OrbState[] = [
  "idle",
  "ringing",
  "listening",
  "thinking",
  "speaking",
  "muted",
];
const SMALL_SIZES = [32, 48] as const;
/**
 * The made-up voice changes as often as the call's level meter, so the orb's size eases between
 * levels as in a call; a new level every frame would restart that easing before it moves.
 */
const VOICE_SAMPLE_MS = 100;

// Own component so the level state re-renders only the orbs, never the editor's sliders.
function SimulatedOrb({
  look,
  state,
  simulating,
  size,
}: {
  look: OrbLook;
  state: OrbState;
  simulating: boolean;
  size: number;
}) {
  const [level, setLevel] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an interval clock feeds the made-up voice; it runs only while the person has it switched on
  useEffect(() => {
    if (!simulating) return;
    const timer = setInterval(
      () => setLevel(simulatedVoiceLevel(performance.now() / 1000)),
      VOICE_SAMPLE_MS,
    );
    return () => clearInterval(timer);
  }, [simulating]);
  return <DotOrb level={simulating ? level : 0} look={look} size={size} state={state} />;
}

/** The live preview: a large Dot, two small ones, a state switch and a made-up voice. */
export function OrbPreview({ look }: { look: OrbLook }) {
  const gt = useGT();
  const [state, setState] = useState<OrbState>("idle");
  const [simulating, setSimulating] = useState(false);
  // The button stays pressed in the states without a voice, but no frame is asked for there.
  const voiceRunning = simulating && isVoicedState(state);
  const stateLabels: Record<OrbState, string> = {
    idle: gt("Idle"),
    ringing: gt("Ringing"),
    listening: gt("Listening"),
    thinking: gt("Thinking"),
    speaking: gt("Speaking"),
    muted: gt("Muted"),
  };

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="flex w-full flex-col items-center gap-4 rounded-xl bg-muted/50 p-6">
        <SimulatedOrb look={look} simulating={voiceRunning} size={160} state={state} />
        <div className="flex items-end gap-4">
          {SMALL_SIZES.map((size) => (
            <SimulatedOrb
              key={size}
              look={look}
              simulating={voiceRunning}
              size={size}
              state={state}
            />
          ))}
        </div>
      </div>
      <ToggleGroup
        aria-label={gt("Preview state")}
        className="flex-wrap justify-center"
        value={[state]}
        onValueChange={(next) => {
          const picked = ORB_STATES.find((s) => s === next[0]);
          if (picked) setState(picked);
        }}
      >
        {ORB_STATES.map((s) => (
          <Toggle key={s} value={s}>
            {stateLabels[s]}
          </Toggle>
        ))}
      </ToggleGroup>
      <Button
        aria-pressed={simulating}
        variant="outline"
        onClick={() => {
          if (!simulating && !isVoicedState(state)) setState("speaking");
          setSimulating(!simulating);
        }}
      >
        {simulating ? gt("Stop voice") : gt("Simulate voice")}
      </Button>
    </div>
  );
}
