"use client";

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { RenderOutcome } from "@/lib/media/render-request";
import { useStore } from "@/lib/store";
import { warnWhileSending, type LeaveTarget } from "@/lib/uploads/leave-warning";
import type { DiscardResult, StartJob, StartResult, UploadsController, UploadsDependencies, UploadsState } from "@/lib/uploads/types";
import { createUploadsController } from "@/lib/uploads/uploads-controller";
import { uploadsOwnerOf } from "@/lib/uploads/uploads-store";

// The uploads provider (plan task 3.2a, decisions 1, 2 and 10). It sits in the app shell above
// Shell's session gate, so an upload keeps running across page changes and session refreshes.
// It runs a controller only for a tutor or an admin, whatever the workspace mode, and renders
// nothing of its own. The uploader itself loads through the one import() below, at the first start.

/** The provider's controller: null outside a provider, for learners, and until its effect has run. */
export const UploadsContext = createContext<UploadsController | null>(null);

/**
 * The browser's dependencies. Called only inside the effect, so a server render touches no browser
 * global. fetch is wrapped, so it is never called on another object ("Illegal invocation"); Safari
 * 15.0 to 15.3 have no navigator.locks, and 3.1's uploader then runs without a lock.
 */
export function browserUploadsDependencies(): UploadsDependencies {
  return {
    fetch: (input, init) => fetch(input, init),
    loadRunner: () => import("@/lib/uploads/run-upload"),
    locks: globalThis.navigator?.locks ?? null,
  };
}

/** The page's window, where the leave warning listens; null where there is none (node). */
export function browserLeaveTarget(): LeaveTarget | null {
  return typeof window === "undefined" ? null : window;
}

/**
 * The controller is keyed on the owner alone, through its effect's dependency list: a new user
 * object for the same person, or a switch to the student view, keeps the controller and its
 * uploads; another account disposes it and makes an empty one. Never a React key on what this
 * returns: one that changed with the owner would remount Shell and reset its sign-out memory.
 * While an upload from this tab sends, the browser asks before the page unloads (plan task 3.5).
 */
export function UploadsProvider({ children }: { readonly children: ReactNode }) {
  const owner = uploadsOwnerOf(useStore().state.user);
  const [controller, setController] = useState<UploadsController | null>(null);
  useEffect(() => {
    if (owner === null) return undefined;
    const made = createUploadsController(browserUploadsDependencies());
    const stopWarning = warnWhileSending(made, browserLeaveTarget());
    setController(made);
    return () => {
      stopWarning();
      made.dispose();
      setController((current) => (current === made ? null : current));
    };
  }, [owner]);
  return <UploadsContext.Provider value={controller}>{children}</UploadsContext.Provider>;
}

/**
 * What useUploads gives: the uploads state, and the controller's start and watchLesson, its Retry, Cancel upload
 * and OK (plan task 3.2d1), its Try again on a failed video (plan task 3.2d2) and Make the new version (E2d), and the
 * pause and resume a switch to another source uses (plan task 3.2d4).
 */
export type Uploads = {
  readonly state: UploadsState;
  readonly start: (job: StartJob) => Promise<StartResult>;
  readonly watchLesson: (lessonId: string) => () => void;
  readonly retry: (assetId: string) => boolean;
  readonly discard: (assetId: string, lessonId: string) => Promise<DiscardResult>;
  readonly dismiss: (assetId: string) => void;
  readonly retryRender: (assetId: string, lessonId: string) => Promise<RenderOutcome>;
  readonly makeVersion: UploadsController["makeVersion"];
  readonly pause: (lessonId: string) => void;
  readonly resume: (lessonId: string) => void;
};

// A hook can't be skipped, so with no controller the store hook gets these.
const subscribeToNothing = (): (() => void) => () => undefined;
const noSnapshot = (): null => null;

/** The uploads, or null outside a provider and for learners, as well as before the controller is made. */
export function useUploads(): Uploads | null {
  const controller = useContext(UploadsContext);
  const getSnapshot: () => UploadsState | null = controller?.getSnapshot ?? noSnapshot;
  const state = useSyncExternalStore(controller?.subscribe ?? subscribeToNothing, getSnapshot, getSnapshot);
  // One object per state, so a caller can list it in effect deps.
  return useMemo(
    () => (controller === null || state === null ? null : {
      state, start: controller.start, watchLesson: controller.watchLesson, retry: controller.retry, discard: controller.discard, dismiss: controller.dismiss,
      retryRender: controller.retryRender, makeVersion: controller.makeVersion, pause: controller.pause, resume: controller.resume,
    }),
    [controller, state],
  );
}
