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
import { pickUpDotCall, useDotCallStore } from "./dotCall";

/** Long enough to reach the window from another app; the orb keeps ringing after it closes. */
const RING_TOAST_MS = 30_000;

function ringDescription(ring: DotRing): string {
  return ring.message === null
    ? m(msg("{thread} needs your approval.", { thread: ring.title }))
    : `${ring.title}: ${ring.message}`;
}

/**
 * Toasts each new ring once, plus an OS notification under the thread's own tag when unfocused,
 * and closes both when the ring stops. Rings in the first list (a reload) or during a call are
 * left to the orb's count.
 */
export function startDotRingAlerts(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  const announced = new Set<string>();
  const shown = new Map<
    string,
    { readonly toastId: ReturnType<typeof toastManager.add>; notification: Notification | null }
  >();

  const withdraw = (ringId: string) => {
    const alert = shown.get(ringId);
    if (alert === undefined) return;
    shown.delete(ringId);
    toastManager.close(alert.toastId);
    alert.notification?.close();
  };

  const announce = (environmentId: EnvironmentId, ring: DotRing) => {
    const openThread = (threadId: ThreadId) =>
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
      });
    const pickUp = () => {
      withdraw(ring.id);
      pickUpDotCall(environmentId, openThread);
    };
    const title = m(msg("The Dot is calling"));
    const description = ringDescription(ring);
    const toastId = toastManager.add({
      type: "info",
      title,
      description,
      timeout: RING_TOAST_MS,
      data: { hideCopyButton: true },
      onRemove: () => {
        if (shown.get(ring.id)?.toastId === toastId) shown.delete(ring.id);
      },
      actionProps: { children: m(msg("Pick up")), onClick: pickUp },
    });
    const alert = { toastId, notification: null as Notification | null };
    shown.set(ring.id, alert);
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
      alert.notification = notification;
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
        for (const ringId of shown.keys()) {
          if (!waiting.has(ringId)) withdraw(ringId);
        }
        const quiet = !seeded || useDotCallStore.getState().phase !== "idle";
        seeded = true;
        for (const ring of rings) {
          if (announced.has(ring.id)) continue;
          announced.add(ring.id);
          if (!quiet) announce(environmentId, ring);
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
