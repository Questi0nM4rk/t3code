/**
 * The Dot's look. A placeholder circle scaled by the call's voice level (0 to 1), its only
 * input, so a later design can replace it without touching the call.
 */
export function DotOrb(props: { readonly level: number }) {
  return (
    <span
      aria-hidden="true"
      className="block size-2.5 rounded-full bg-current transition-transform duration-75"
      style={{ transform: `scale(${1 + props.level * 0.9})` }}
    />
  );
}
