import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useMediaQuery } from "~/hooks/useMediaQuery";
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
const LARGE_SIZE = 160;
const NARROW_LARGE_SIZE = 96;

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
  // Narrow, the preview sits above the fields and stays there, so its Dot is smaller.
  const largeSize = useMediaQuery("max-md") ? NARROW_LARGE_SIZE : LARGE_SIZE;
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
    <div className="flex flex-col items-center gap-4 max-md:gap-2" data-testid="orb-preview">
      <div className="flex w-full flex-col items-center gap-4 rounded-xl bg-muted/50 p-6 max-md:flex-row max-md:justify-center max-md:p-3">
        <OrbHandles look={look} size={largeSize} onChange={onChange}>
          {(editing) => (
            <SimulatedOrb
              look={look}
              simulating={voiceRunning && !editing}
              size={largeSize}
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
      {/* Narrow, the controls share one row, so the preview that stays on top stays short. */}
      <div className="flex flex-col items-center gap-4 max-md:w-full max-md:flex-row max-md:gap-2">
        <ToggleGroup
          aria-label={gt("Preview state")}
          className="flex-wrap justify-center max-md:min-w-0 max-md:flex-1 max-md:flex-nowrap max-md:justify-start max-md:overflow-x-auto"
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
          className="shrink-0"
          onClick={() => {
            if (!simulating && !isVoicedState(state)) setState("speaking");
            setSimulating(!simulating);
          }}
        >
          {simulating ? gt("Stop voice") : gt("Simulate voice")}
        </Button>
      </div>
    </div>
  );
}
