import type { DotLook } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { DotOrb } from "../../dot-orb";

const RING_ORB_SIZE = 48;

/** The calling Dot at the top of its ring toast: the ringing orb, then its name. */
export function DotRingToastHero(props: { readonly name: string; readonly look: DotLook }) {
  const gt = useGT();
  return (
    // -mr-5 takes back the 20 px the toast's text column keeps free for the close button, so the hero centres on the toast.
    <div className="-mr-5 flex flex-col items-center gap-1 pb-1" data-testid="dot-ring-toast-hero">
      <span className="sr-only">{gt("{name} is calling", { name: props.name })}</span>
      <span aria-hidden className="mt-3 mb-2 block">
        <DotOrb look={props.look} state="ringing" size={RING_ORB_SIZE} />
      </span>
      <p aria-hidden className="max-w-full truncate font-medium">
        {props.name}
      </p>
    </div>
  );
}
