import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { DotOrb, generateOrbLook, OrbEditor, OrbEditorDialog } from "./index";

const look = generateOrbLook(7);

describe("DotOrb", () => {
  it("asks for no animation frame until a voice is audible while speaking", async () => {
    using frames = vi.spyOn(window, "requestAnimationFrame");
    await using screen = await render(<DotOrb level={0.8} look={look} size={32} state="idle" />, {
      router: false,
    });
    await screen.rerender(<DotOrb level={0} look={look} size={32} state="speaking" />);
    expect(frames).not.toHaveBeenCalled();

    await screen.rerender(<DotOrb level={0.8} look={look} size={32} state="speaking" />);
    expect(frames).toHaveBeenCalled();
  });
});

describe("OrbEditor", () => {
  it("refuses a body color too dark for the face and applies a light one", async () => {
    const onChange = vi.fn();
    await using _screen = await render(<OrbEditor value={look} onChange={onChange} />, {
      router: false,
    });
    const brightness = page.getByRole("slider", { name: "Body color brightness" });
    await act(() => brightness.element().focus());

    await userEvent.keyboard("{Home}");
    await expect.element(page.getByText(/too dark for the face/)).toBeVisible();
    expect(onChange).not.toHaveBeenCalled();

    await userEvent.keyboard("{End}");
    await expect.element(page.getByText(/contrast with the face/)).toBeVisible();
    expect(onChange).toHaveBeenCalled();
  });
});

describe("OrbEditorDialog", () => {
  it.each([
    { button: "Apply", applied: true },
    { button: "Cancel", applied: false },
  ])("$button after Generate gives the new look: $applied", async ({ button, applied }) => {
    const onApply = vi.fn();
    await using _screen = await render(
      <OrbEditorDialog open value={look} onApply={onApply} onOpenChange={() => {}} />,
      { router: false },
    );
    // The test page loads no stylesheet, so the unstyled dialog layout hides buttons from pointer hit tests.
    const press = (name: string) =>
      act(() => {
        const element = page.getByRole("button", { name }).element();
        if (!(element instanceof HTMLElement)) throw new Error(`${name} is not an HTML element`);
        element.click();
      });
    await press("Generate");
    await press(button);

    expect(onApply).toHaveBeenCalledTimes(applied ? 1 : 0);
    if (applied) expect(onApply.mock.calls[0]?.[0]).not.toEqual(look);
  });
});
