"use client";

/**
 * InactivityGuard
 * ───────────────
 * Signs the user out after an hour with no input (TIMEOUT_MS in src/lib/session/inactivity.ts).
 * Input is any mouse move, click, key press, scroll or touch, or the tab being shown or hidden.
 * While this tab sends an upload, or something holds the session (the recorder, while recording
 * or paused), the guard renews the session every 10 minutes and stamps the time in localStorage,
 * so the other tabs wait too. Only next-auth's own session read renews it; API calls never do.
 */

import { useEffect, useRef } from "react";
import { getSession, signOut } from "next-auth/react";
import { useUploads } from "@/components/layout/uploads-provider";
import { BUSY_KEY, createInactivityGuard, type GuardController, type GuardDependencies } from "@/lib/session/inactivity";
import { isSessionHeld, subscribeSessionHolds } from "@/lib/session/session-holds";
import { anyUploadSending } from "@/lib/uploads/leave-warning";

const WINDOW_EVENTS: (keyof WindowEventMap)[] = [
  "mousemove",
  "mousedown",
  "keydown",
  "scroll",
  "touchstart",
];

/**
 * The browser's side of the controller, made only inside the effect, so a server render touches
 * no browser global. getSession is next-auth's own session read, which sets the session cookie
 * again for an hour; broadcast false keeps the other tabs from reading it again too.
 */
function guardDependencies(): GuardDependencies {
  return {
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer),
    readShared: () => window.localStorage.getItem(BUSY_KEY),
    writeShared: (value) => window.localStorage.setItem(BUSY_KEY, value),
    refresh: () => {
      void getSession({ broadcast: false });
    },
    signOut: () => {
      void signOut({ callbackUrl: "/" });
    },
    subscribeHolds: subscribeSessionHolds,
    isHeld: isSessionHeld,
  };
}

/**
 * Renders nothing. The create effect comes first, so on mount the second one finds the
 * controller; after that, the second runs again only when this tab starts or stops sending an
 * upload, though useUploads renders the guard on every progress change.
 */
export function InactivityGuard() {
  const guardRef = useRef<GuardController | null>(null);
  const uploads = useUploads();
  const uploading = uploads !== null && anyUploadSending(uploads.state);

  useEffect(() => {
    const guard = createInactivityGuard(guardDependencies());
    guardRef.current = guard;
    const onActivity = () => guard.activity();
    WINDOW_EVENTS.forEach((event) => window.addEventListener(event, onActivity, { passive: true }));
    // visibilitychange fires on document, not window
    document.addEventListener("visibilitychange", onActivity, { passive: true });

    return () => {
      WINDOW_EVENTS.forEach((event) => window.removeEventListener(event, onActivity));
      document.removeEventListener("visibilitychange", onActivity);
      guard.dispose();
      if (guardRef.current === guard) guardRef.current = null;
    };
  }, []);

  useEffect(() => {
    guardRef.current?.setUploading(uploading);
  }, [uploading]);

  return null;
}
