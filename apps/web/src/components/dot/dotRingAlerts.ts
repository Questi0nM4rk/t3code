import type { DotId, DotRing, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";
import { createElement } from "react";

import { getClientSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { dotList, dotRings } from "../../state/dot";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { hasDesktopNotifications, threadNotificationTag } from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { pickUpDotCall, useDotCallStore } from "./dotCall";
import { DotRingToastHero } from "./DotRingToastHero";

/** Long enough to reach the window from another app; the orb keeps ringing after it closes. */
const RING_TOAST_MS = 30_000;

const RING_MESSAGE_MAX = 80;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One line of the ring's words, at most `RING_MESSAGE_MAX` characters with the cut marked "…". */
export function ringMessageLine(message: string): string {
  const letters = Array.from(
    graphemes.segment(message.replace(/\s+/g, " ").trim()),
    (part) => part.segment,
  );
  return letters.length <= RING_MESSAGE_MAX
    ? letters.join("")
    : `${letters.slice(0, RING_MESSAGE_MAX - 1).join("")}…`;
}

/**
 * Toasts each new ring once, plus an OS notification under the thread's own tag when unfocused,
 * and closes both when the ring stops. Rings in the first list (a reload), and rings to the Dot in
 * a call, are left to the orb's count and the call's voice; a ring to any other Dot alerts at once,
 * during a call too.
 */
export function startDotRingAlerts(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  const announced = new Set<string>();
  // Kept apart: a toast times out after 30 s while its OS notification stays until closed.
  const toasts = new Map<string, ReturnType<typeof toastManager.add>>();
  const notifications = new Map<string, Notification>();
  // The Dot each alerted ring rang.
  const ringDots = new Map<string, DotId>();

  const withdraw = (ringId: string) => {
    const toastId = toasts.get(ringId);
    if (toastId !== undefined) toastManager.close(toastId);
    toasts.delete(ringId);
    notifications.get(ringId)?.close();
    notifications.delete(ringId);
    ringDots.delete(ringId);
  };
  // A call with a Dot answers every ring of that Dot at once, so their alerts go once the call
  // knows its Dot.
  const stopCallWatch = useDotCallStore.subscribe((state, previous) => {
    // The rings that waited for the call's Dot to be known are announced now, if they still wait.
    if (latest !== null && state.dotId !== previous.dotId) {
      consider(latest.environmentId, latest.rings);
    }
    if (state.phase === "idle" || state.dotId === null) return;
    if (previous.phase !== "idle" && previous.dotId === state.dotId) return;
    for (const [ringId, dotId] of ringDots) if (dotId === state.dotId) withdraw(ringId);
  });

  const announce = (environmentId: EnvironmentId, ring: DotRing) => {
    const openThread = (threadId: ThreadId) =>
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
      });
    // Ends any call, calls the ringing Dot and makes it the Active Dot.
    const pickUp = () => {
      withdraw(ring.id);
      void pickUpDotCall(environmentId, ring.dotId, openThread);
    };
    // The ringing Dot, from the list the app already holds; an alert never waits for it.
    const dot = AsyncResult.getOrElse(
      registry.get(dotList({ environmentId, input: {} })),
      () => [],
    ).find((candidate) => candidate.id === ring.dotId);
    ringDots.set(ring.id, ring.dotId);
    const title =
      dot === undefined
        ? m(msg("The Dot is calling"))
        : m(msg("{name} is calling", { name: dot.name }));
    const toastId = toastManager.add({
      title: ring.title,
      // One visual line, cut by the box; the text itself is capped too.
      description: createElement(
        "span",
        { className: "block truncate" },
        ringMessageLine(ring.message),
      ),
      timeout: RING_TOAST_MS,
      data: {
        hideCopyButton: true,
        hero:
          dot === undefined
            ? undefined
            : createElement(DotRingToastHero, { name: dot.name, look: dot.look }),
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

  // The newest list, so the end of a call can announce the rings that waited through it.
  let latest: {
    readonly environmentId: EnvironmentId;
    readonly rings: ReadonlyArray<DotRing>;
  } | null = null;
  /**
   * Announces each ring not announced yet. During a call, a ring to the Dot in the call is left to
   * the voice, and every ring waits while the call's Dot is not known yet.
   */
  const consider = (environmentId: EnvironmentId, rings: ReadonlyArray<DotRing>) => {
    const call = useDotCallStore.getState();
    for (const ring of rings) {
      if (announced.has(ring.id)) continue;
      if (call.phase !== "idle") {
        if (call.dotId === null) continue;
        if (call.dotId === ring.dotId) {
          announced.add(ring.id);
          continue;
        }
      }
      announced.add(ring.id);
      announce(environmentId, ring);
    }
  };

  let stopRings = () => {};
  const watch = (environmentId: EnvironmentId | null) => {
    stopRings();
    stopRings = () => {};
    latest = null;
    if (environmentId === null) return;
    let seeded = false;
    stopRings = registry.subscribe(
      dotRings({ environmentId, input: {} }),
      (result) => {
        // Before the first list and while reconnecting there is nothing new to announce.
        const rings = AsyncResult.getOrElse(result, () => null);
        if (rings === null) return;
        latest = { environmentId, rings };
        const waiting = new Set(rings.map((ring) => ring.id));
        for (const ringId of new Set([...toasts.keys(), ...notifications.keys()])) {
          if (!waiting.has(ringId)) withdraw(ringId);
        }
        // The first list (a reload) is left to the orb's count.
        if (!seeded) {
          seeded = true;
          for (const ring of rings) announced.add(ring.id);
          return;
        }
        consider(environmentId, rings);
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
