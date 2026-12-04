import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { DotOrb } from "./DotOrb";
import { OrbHandles } from "./OrbHandles";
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

// Own component so the frame-rate level state re-renders only the orbs, never the editor's sliders.
function SimulatedOrb({
  look,
  state,
  simulating,
  size,
  still = false,
}: {
  look: OrbLook;
  state: OrbState;
  simulating: boolean;
  size: number;
  still?: boolean;
}) {
  const [level, setLevel] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a requestAnimationFrame clock feeds the made-up voice; it runs only while the person has it switched on
  useEffect(() => {
    if (!simulating) return;
    let frame = requestAnimationFrame(function tick(now) {
      setLevel(simulatedVoiceLevel(now / 1000));
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [simulating]);
  return (
    <DotOrb level={simulating ? level : 0} look={look} size={size} state={state} still={still} />
  );
}

/**
 * The live preview: a large Dot to edit by dragging, two small ones, a state switch and a made-up
 * voice. While the large Dot is edited it rests, idle and still, so the handles stay on its parts.
 */
export function OrbPreview({
  look,
  onChange,
}: {
  look: OrbLook;
  onChange: (look: OrbLook) => void;
}) {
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
        <OrbHandles look={look} size={160} onChange={onChange}>
          {(editing) => (
            <SimulatedOrb
              look={look}
              simulating={voiceRunning && !editing}
              size={160}
              state={editing ? "idle" : state}
              still={editing}
            />
          )}
        </OrbHandles>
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
