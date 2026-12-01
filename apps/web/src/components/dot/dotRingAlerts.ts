import type { DotRing, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";

import { getClientSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { dotRings } from "../../state/dot";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { hasDesktopNotifications, threadNotificationTag } from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { pickUpDotCall } from "./dotCall";

/** Long enough to reach the window from another app; the orb keeps ringing after it closes. */
const RING_TOAST_MS = 30_000;

function ringDescription(ring: DotRing): string {
  return ring.message === null
    ? m(msg("{thread} needs your approval.", { thread: ring.title }))
    : `${ring.title}: ${ring.message}`;
}

/**
 * Announces each new ring of the primary environment once: a toast with "Pick up", and an OS
 * notification too while the window is not focused. The OS notification takes the thread's own
 * notification tag, so it replaces the thread's "Approval needed" instead of stacking beside it.
 */
export function startDotRingAlerts(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  const announced = new Set<string>();

  const announce = (environmentId: EnvironmentId, ring: DotRing) => {
    const openThread = (threadId: ThreadId) =>
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
      });
    const pickUp = () => pickUpDotCall(environmentId, openThread);
    const title = m(msg("The Dot is calling"));
    const description = ringDescription(ring);
    const toastId = toastManager.add({
      type: "info",
      title,
      description,
      timeout: RING_TOAST_MS,
      data: { hideCopyButton: true },
      actionProps: {
        children: m(msg("Pick up")),
        onClick: () => {
          toastManager.close(toastId);
          pickUp();
        },
      },
    });
    if (
      (document.visibilityState === "visible" && document.hasFocus()) ||
      !hasDesktopNotifications(getClientSettings().notificationMode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    ) {
      return;
    }
    try {
      const notification = new Notification(title, {
        body: description,
        tag: threadNotificationTag(environmentId, ring.threadId),
      });
      notification.addEventListener("click", () => {
        notification.close();
        toastManager.close(toastId);
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        pickUp();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  let stopRings = () => {};
  const watch = (environmentId: EnvironmentId | null) => {
    stopRings();
    stopRings = () => {};
    if (environmentId === null) return;
    stopRings = registry.subscribe(
      dotRings({ environmentId, input: {} }),
      (result) => {
        // Before the first list and while reconnecting there is nothing new to announce.
        const rings = AsyncResult.getOrElse(result, () => null);
        if (rings === null) return;
        for (const ring of rings) {
          if (announced.has(ring.id)) continue;
          announced.add(ring.id);
          announce(environmentId, ring);
        }
      },
      { immediate: true },
    );
  };
  const stopPrimary = registry.subscribe(primaryEnvironmentIdAtom, watch, { immediate: true });

  return () => {
    stopPrimary();
    stopRings();
  };
}
