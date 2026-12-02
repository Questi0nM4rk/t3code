import { T } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogAction,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogDescription,
} from "~/components/ui/dialog";
import { OrbEditor } from "./OrbEditor";
import { orbLookProblems, type OrbLook } from "@t3tools/shared/orbLook";

/** The editor in a dialog. Edits are a draft until Apply; Cancel and closing drop them. */
export function OrbEditorDialog({
  open,
  onOpenChange,
  value,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: OrbLook;
  onApply: (look: OrbLook) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setDraft(value);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <T>Dot look</T>
          </DialogTitle>
          <DialogDescription>
            <T>Shape, color and face of the Dot. Generate draws a new random look.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <OrbEditor value={draft} onChange={setDraft} />
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          <DialogAction
            disabled={orbLookProblems(draft).length > 0}
            onClick={() => {
              onApply(draft);
              onOpenChange(false);
            }}
          >
            <T>Apply</T>
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
