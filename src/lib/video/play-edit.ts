// Plays an edit on the Phase 4 player's video by skipping what is not kept (plan task E2c, decision
// 18; editor.html:386, :493: "Play the edit" previews in the browser by skipping the cut parts). The
// engine is driven by where the video stands: at each tick it reads the position and acts on that
// alone, so a place the tutor drags to on the browser's own bar is played from, with no index to
// fall out of step. It reads the element through a function at every tick, because the player
// swaps it at a session renewal or a media-error recovery and has none to hand out in between.
// It waits, and never gives up waiting, while there is no element, while it is seeking and while it
// has no data where it stands: that is how an element being rebuilt reads, and a stall reads the
// same, so ending the play there would let the video run on through the cut parts. It leaves a
// paused video alone and never pauses between kept parts: a pause is the tutor's, and the editor's
// shell ends the play on it. It calls play() once, at its start; a play the browser refuses ends
// the play, or the shell would wait for ever, but an aborted one does not, since a rebuild or the
// tutor's pause aborts it.
import type { Span } from "@/lib/video/video-editing";

/** What the engine reads and moves: the video element fits it. */
export type PlayMedia = {
  currentTime: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly seeking: boolean;
  readonly readyState: number;
  play(): Promise<void>;
  pause(): void;
};

export type PlayEditInput<Id> = {
  /** The element now, or null while the player has none to hand out. */
  readonly media: () => PlayMedia | null;
  /** The kept parts, in order, in seconds of the original: keptOf's list. */
  readonly kept: readonly Span[];
  /** The window's setTimeout and clearTimeout fit; each is called bare (player-effects.ts:26-33). */
  readonly setTimer: (run: () => void, ms: number) => Id;
  readonly clearTimer: (id: Id) => void;
  /** Called once: after the last kept part, or when the browser refuses to play. Never after the stop. */
  readonly onDone: () => void;
};

// Today's editor checks about 30 times a second (video-editor.tsx).
const TICK_MS = 33;
// Today's editor leaves a kept part this early, so a tick that comes late does not show the cut.
const LOOKAHEAD_SECONDS = 0.04;
// A seek may land a frame early; without this slack the engine would seek for ever.
const SEEK_SLACK_SECONDS = 0.1;
// HTMLMediaElement.HAVE_CURRENT_DATA: the element has data where it stands.
const HAVE_CURRENT_DATA = 2;

// A pending play() rejects with AbortError when the element reloads or pause() comes first, read as
// hls-controller.ts reads it.
const isAbort = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { readonly name?: unknown }).name === "AbortError";

/** An element the engine can act on, and where it stands. */
type Ready = { readonly element: PlayMedia; readonly at: number };

// Null while there is no element, while it is seeking, while it has no data where it stands, or
// while its time is not a number: how an element being rebuilt reads, and the engine waits.
function readyOf(element: PlayMedia | null): Ready | null {
  if (element === null || element.readyState < HAVE_CURRENT_DATA || element.seeking) return null;
  const at = element.currentTime;
  return Number.isFinite(at) ? { element, at } : null;
}

// The first kept part whose end the position has not reached, or undefined past the last one.
const nextKept = (kept: readonly Span[], at: number): Span | undefined => kept.find((part) => at < part.end - LOOKAHEAD_SECONDS);

// The first step: a seek to where the play starts, from the playhead, or from the first kept part
// when the video has ended or stands at or past the last one's end; then the one play(). A play
// the browser refuses calls refused; an aborted one does not.
function begin({ element, at }: Ready, next: Span | undefined, first: Span, refused: () => void): void {
  if (element.ended || next === undefined) element.currentTime = first.start;
  else if (at < next.start - SEEK_SLACK_SECONDS) element.currentTime = next.start;
  element.play().catch((error: unknown) => {
    if (!isAbort(error)) refused();
  });
}

/**
 * Starts playing the edit and returns its stop, which clears its timer and touches nothing else.
 * The timers are taken out of the input and called bare: the window's own throw when called on
 * another object. At most one timer is ever pending: a tick forgets its own before it sets the next.
 */
export function playEdit<Id>(input: PlayEditInput<Id>): () => void {
  const { media, kept, setTimer, clearTimer, onDone } = input;
  if (kept.length === 0) {
    onDone();
    return () => undefined;
  }
  let stopped = false;
  let begun = false;
  let pending: { readonly id: Id } | null = null;
  const stop = (): void => {
    stopped = true;
    if (pending !== null) clearTimer(pending.id);
    pending = null;
  };
  const refused = (): void => {
    if (stopped) return;
    stop();
    onDone();
  };
  const step = (): void => {
    const ready = readyOf(media());
    if (ready === null) return;
    const { element, at } = ready;
    const next = nextKept(kept, at);
    if (!begun) {
      begun = true;
      begin(ready, next, kept[0], refused);
    } else if (element.ended || next === undefined) {
      stop();
      element.pause();
      onDone();
    } else if (!element.paused && at < next.start - SEEK_SLACK_SECONDS) {
      element.currentTime = next.start;
    }
  };
  const schedule = (): void => {
    pending = { id: setTimer(tick, TICK_MS) };
  };
  const tick = (): void => {
    pending = null;
    if (stopped) return;
    step();
    if (!stopped) schedule();
  };
  // The step in the call never finishes: it waits, or it begins the play.
  step();
  schedule();
  return stop;
}
