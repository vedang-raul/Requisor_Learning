import type { UploadsController, UploadsState } from "@/lib/uploads/types";

// The leave warning (plan task 3.5). While an upload from this tab sends its parts, a full page
// load (closing or reloading the tab, the address bar, a plain link) first brings up the browser's
// own "Leave site?" dialog, where the browser shows one: Chrome asks only once the page has had a
// click or a key press, and iOS Safari never asks. Moving around inside /app is a client
// navigation, which keeps the provider and its uploads, so it needs no warning, unless Next falls
// back to a full page load (after a new deploy, or when its RSC fetch fails or isn't answered with
// a 200 flight response): the warning then shows for that move too. Browsers show their own words
// and ignore a page's, so this module holds no text. A beforeunload listener can keep a page out
// of some browsers' back and forward cache, so the provider's warning is on the window only while
// an upload sends. Plan task 3.3a adds warnWhile, which the recorder holds from Stop until its take
// is uploaded, as the take lives only in its tab until then. It imports only types, so it adds these
// few lines to the shell chunk and nothing more.

/** The parts of a beforeunload event the warning sets. The browser's event fits it, and so does a plain Event. */
export type LeaveEvent = { preventDefault(): void; returnValue: unknown };

/** The part of the window the warning listens on. The page's window fits it. */
export type LeaveTarget = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/**
 * True while any upload this tab runs is sending its parts: from started, which 3.2a applies once
 * the create call has answered, until finished. Any other state, ended or one a later task adds,
 * doesn't count. Task 3.4 shares this rule, for "uploading counts as activity", so there is one.
 */
export function anyUploadSending(state: UploadsState): boolean {
  return Object.values(state.uploads).some((entry) => entry.state === "sending");
}

/**
 * Asks the browser to confirm leaving, in its own words. preventDefault makes current browsers
 * ask. true reads as the string "true", and a non-empty returnValue asks under the old rule and
 * the spec's alike. It returns nothing: addEventListener ignores what a listener returns.
 */
export function warnBeforeLeaving(event: LeaveEvent): void {
  event.preventDefault();
  event.returnValue = true; // Chrome and Edge before 119 ask only when this is set.
}

/**
 * Keeps the warning on target while any upload in source sends. Returns the stop.
 * - Each call has a listener of its own: the DOM drops a second add of the same function for the
 *   same event, so with one shared listener, one warning's removal would take away another's.
 * - The stop takes a held listener away itself. 3.2a's dispose tells no one, so an upload it
 *   aborts stays "sending" in the last snapshot.
 * - With no target, as in node, it follows nothing and never touches the source.
 */
export function warnWhileSending(
  source: Pick<UploadsController, "subscribe" | "getSnapshot">,
  target: LeaveTarget | null,
): () => void {
  if (target === null) return () => undefined;
  const listener = (event: Event): void => warnBeforeLeaving(event);
  let held = false;
  const sync = (): void => {
    const sending = anyUploadSending(source.getSnapshot());
    if (sending === held) return;
    held = sending;
    if (sending) target.addEventListener("beforeunload", listener);
    else target.removeEventListener("beforeunload", listener);
  };
  const unsubscribe = source.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    if (held) target.removeEventListener("beforeunload", listener);
    held = false;
  };
}

/**
 * Keeps the warning on target until the stop it returns is called: the recorder's, from Stop until its
 * take is uploaded (plan task 3.3a, decision 6).
 * - A listener of its own, as warnWhileSending's are, so neither one's removal takes the other's away.
 * - The stop counts once: a second call removes nothing.
 * - With no target, as in node, it adds nothing, and its stop does nothing.
 */
export function warnWhile(target: LeaveTarget | null): () => void {
  if (target === null) return () => undefined;
  const listener = (event: Event): void => warnBeforeLeaving(event);
  target.addEventListener("beforeunload", listener);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    target.removeEventListener("beforeunload", listener);
  };
}
