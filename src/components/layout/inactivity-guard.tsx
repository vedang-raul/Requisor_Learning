"use client";

/**
 * InactivityGuard
 * ───────────────
 * Signs the user out after an hour with no input (TIMEOUT_MS in src/lib/session/inactivity.ts).
 * Input is any mouse move, click, key press, scroll or touch in this tab, and a press in the
 * recorder's floating window, which is another window: the recorder reports it through
 * session-holds.ts. The tab being shown or hidden starts the hour again too, but it is no input
 * for the limits below: a display that turns off shows or hides the tab with nobody there.
 * While this tab sends an upload, or something holds the session (the recorder, while recording,
 * paused, or keeping a stopped take not yet uploaded with lecture video on; the caption editor and
 * the lesson video editor, while they have unsaved work), the guard renews the session every 10
 * minutes and stamps the time in localStorage, so the other tabs wait too. Only next-auth's own
 * session read renews it; API calls never do. It renews only while input is recent: for 60
 * minutes after the last input for a paused or stopped take or unsaved work, and for 4 hours 30
 * minutes for a recording or an upload (PAUSED_HOLD_MS and LONG_HOLD_MS). After that the usual
 * hour runs from the last renewal, so a computer left alone is signed out.
 */

import { useEffect, useRef } from "react";
import { getSession, signOut } from "next-auth/react";
import { useUploads } from "@/components/layout/uploads-provider";
import { BUSY_KEY, createInactivityGuard, type GuardController, type GuardDependencies } from "@/lib/session/inactivity";
import { sessionHoldLimit, subscribeSessionHolds, subscribeSessionInput } from "@/lib/session/session-holds";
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
    holdLimit: sessionHoldLimit,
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
    // A handler of its own: the tab shown or hidden starts the hour again but is no input.
    const onVisibility = () => guard.visibility();
    WINDOW_EVENTS.forEach((event) => window.addEventListener(event, onActivity, { passive: true }));
    // visibilitychange fires on document, not window
    document.addEventListener("visibilitychange", onVisibility, { passive: true });
    // A press in the recorder's floating window, which these listeners never hear.
    const stopInput = subscribeSessionInput(onActivity);

    return () => {
      WINDOW_EVENTS.forEach((event) => window.removeEventListener(event, onActivity));
      document.removeEventListener("visibilitychange", onVisibility);
      stopInput();
      guard.dispose();
      if (guardRef.current === guard) guardRef.current = null;
    };
  }, []);

  useEffect(() => {
    guardRef.current?.setUploading(uploading);
  }, [uploading]);

  return null;
}
