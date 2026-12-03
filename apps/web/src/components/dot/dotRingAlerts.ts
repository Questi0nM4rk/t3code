import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { DotRing, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";
import { createElement } from "react";

import { getClientSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { dotRings } from "../../state/dot";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { hasDesktopNotifications, threadNotificationTag } from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { pickUpDotCall, ringingDot, useDotCallStore } from "./dotCall";
import { DotRingToastHero } from "./DotRingToastHero";

/** Long enough to reach the window from another app; the orb keeps ringing after it closes. */
const RING_TOAST_MS = 30_000;

const RING_MESSAGE_MAX = 80;

/** One line of the ring's words, at most `RING_MESSAGE_MAX` characters with the cut marked "…". */
export function ringMessageLine(message: string): string {
  const letters = Array.from(message.replace(/\s+/g, " ").trim());
  return letters.length <= RING_MESSAGE_MAX
    ? letters.join("")
    : `${letters.slice(0, RING_MESSAGE_MAX - 1).join("")}…`;
}

/**
 * Toasts each new ring once, plus an OS notification under the thread's own tag when unfocused,
 * and closes both when the ring stops. Rings in the first list (a reload) or during a call are
 * left to the orb's count.
 */
export function startDotRingAlerts(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  const announced = new Set<string>();
  // Kept apart: a toast times out after 30 s while its OS notification stays until closed.
  const toasts = new Map<string, ReturnType<typeof toastManager.add>>();
  const notifications = new Map<string, Notification>();
  // The rings the server holds now: a ring can leave while its Dot is still being looked up.
  let waitingRingIds = new Set<string>();

  const withdraw = (ringId: string) => {
    const toastId = toasts.get(ringId);
    if (toastId !== undefined) toastManager.close(toastId);
    toasts.delete(ringId);
    notifications.get(ringId)?.close();
    notifications.delete(ringId);
  };
  const withdrawAll = () => {
    for (const ringId of new Set([...toasts.keys(), ...notifications.keys()])) withdraw(ringId);
  };
  // A call answers every ring at once, so their alerts go when it starts.
  const stopCallWatch = useDotCallStore.subscribe((state, previous) => {
    if (previous.phase === "idle" && state.phase !== "idle") withdrawAll();
  });

  const announce = async (environmentId: EnvironmentId, ring: DotRing) => {
    const openThread = (threadId: ThreadId) =>
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
      });
    const pickUp = () => {
      withdraw(ring.id);
      if (useDotCallStore.getState().phase === "idle") pickUpDotCall(environmentId, openThread);
    };
    const dot = await ringingDot(environmentId);
    if (!waitingRingIds.has(ring.id) || useDotCallStore.getState().phase !== "idle") return;
    const title = m(msg("{name} is calling", { name: dot.name }));
    const toastId = toastManager.add({
      title: ring.title,
      description: ringMessageLine(ring.message),
      timeout: RING_TOAST_MS,
      data: {
        hideCopyButton: true,
        hero: createElement(DotRingToastHero, { name: dot.name, look: dot.look }),
        actionLayout: "stacked-end",
      },
      onRemove: () => {
        if (toasts.get(ring.id) === toastId) toasts.delete(ring.id);
      },
      actionProps: { children: m(msg("Pick up")), onClick: pickUp },
    });
    toasts.set(ring.id, toastId);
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
        tag: threadNotificationTag(environmentId, ring.threadId),
      });
      notifications.set(ring.id, notification);
      notification.addEventListener("close", () => {
        if (notifications.get(ring.id) === notification) notifications.delete(ring.id);
      });
      notification.addEventListener("click", () => {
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
    let seeded = false;
    stopRings = registry.subscribe(
      dotRings({ environmentId, input: {} }),
      (result) => {
        // Before the first list and while reconnecting there is nothing new to announce.
        const rings = AsyncResult.getOrElse(result, () => null);
        if (rings === null) return;
        const waiting = new Set(rings.map((ring) => ring.id));
        waitingRingIds = waiting;
        for (const ringId of new Set([...toasts.keys(), ...notifications.keys()])) {
          if (!waiting.has(ringId)) withdraw(ringId);
        }
        const quiet = !seeded || useDotCallStore.getState().phase !== "idle";
        seeded = true;
        for (const ring of rings) {
          if (announced.has(ring.id)) continue;
          announced.add(ring.id);
          if (!quiet) {
            announce(environmentId, ring).catch((error: unknown) => {
              toastManager.add({
                type: "error",
                title: m(msg("Couldn't show the Dot's call")),
                description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
              });
            });
          }
        }
      },
      { immediate: true },
    );
  };
  const stopPrimary = registry.subscribe(primaryEnvironmentIdAtom, watch, { immediate: true });

  return () => {
    stopPrimary();
    stopRings();
    stopCallWatch();
  };
}
