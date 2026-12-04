// The uploaded video's loading and error overlay (plan task 4.2.10, decisions D5 and D11): the
// mock's P2 "Loading video" line, with its slow line, and its P4 a to d, each with one button.
// One outer element and one role="status" element stay on the page in every state, so screen
// readers announce each change through the same live region; the button sits outside it, so it is
// not read as part of the message. With nothing to say, the outer element is sr-only and covers
// nothing. No "use client": only the client container renders it, and it takes function props.
import type { ReactElement, ReactNode } from "react";
import { CloudOff, Hourglass, Loader2, LogIn, RotateCcw, WifiOff, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PlayerError } from "@/lib/player/playback-errors";
import type { OverlayView } from "@/lib/player/player-state";
import { PLAYER_WORDS } from "@/lib/player/player-words";

// The view's type lives beside the player's state (task 4.2.12), since src/lib/player never imports
// a component; it is exported here too, as the overlay's prop type.
export type { OverlayView };

type VideoOverlayProps = {
  readonly view: OverlayView;
  /** Try again, under P4 a to c. */
  readonly onTryAgain: () => void;
  /** Sign in, under P4 d. */
  readonly onSignIn: () => void;
};

// The look is the mock's (player.html 303-306). on-dark marks a dark surface for globals.css, whose
// high-contrast rules would otherwise turn the grey second line dark, as for a white page (task 4.2.10a).
const COVER = "absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 py-3 text-center text-white on-dark";
// Loading lets clicks through to the browser's controls under it; an error takes them for its button.
// Every loading look dims what is under it with a wash, for the reason given above PILL.
const LOADING_LOOK = `pointer-events-none ${COVER} bg-zinc-950/60`;
const ERROR_LOOK = `${COVER} bg-zinc-950`;
// The loading words always sit in a darker pill over the wash, because the frame under them is
// unknown: a poster, the black box, or a paused frame, after a play on an expired session or a
// re-read while watching. Over a bright frame the two keep the words readable. Over black their
// colours all but vanish, but not the pill's padding, so black takes the mock's P2 a spacing, not
// P2 b's: the spinner 6px higher and 14px above the words, not 8px (task 4.2.10b).
const PILL = "rounded-[10px] bg-zinc-950/80 px-3 py-1.5";
const SECOND_LINE = "mt-0.5 text-xs text-zinc-400";
const ERROR_ICONS: Readonly<Record<PlayerError, LucideIcon>> = { a: WifiOff, b: CloudOff, c: Hourglass, d: LogIn };

function lookOf(view: OverlayView): string {
  if (view.kind === "none") return "sr-only";
  if (view.kind === "error") return ERROR_LOOK;
  return LOADING_LOOK;
}

function iconOf(view: OverlayView): ReactElement | null {
  if (view.kind === "loading") return <Loader2 className="h-7 w-7 animate-spin text-primary" aria-hidden="true" />;
  if (view.kind === "none") return null;
  const Icon = ERROR_ICONS[view.error];
  return <Icon className="h-7 w-7 text-primary" aria-hidden="true" />;
}

function wordsOf(view: OverlayView): ReactNode {
  if (view.kind === "none") return null;
  if (view.kind === "loading") {
    return (
      <>
        <p className="text-sm">{PLAYER_WORDS.loading}</p>
        {view.slow && <p className={SECOND_LINE}>{PLAYER_WORDS.stillLoading}</p>}
      </>
    );
  }
  const { title, detail } = PLAYER_WORDS.errors[view.error];
  return (
    <>
      <p className="text-sm font-medium">{title}</p>
      <p className={SECOND_LINE}>{detail}</p>
    </>
  );
}

// Signed out (d) is the one error a new session can't mend; signing in again can. The handlers are
// called with nothing, so no click event reaches them. Button has no variant for a dark
// background, so its classes give it the mock's white look over its primary one. That white face
// sits inside the cover's on-dark marker, so it takes no zinc-300 or zinc-400: under high contrast,
// globals.css would lighten them on white (task 4.2.10a).
function buttonOf(view: OverlayView, { onTryAgain, onSignIn }: VideoOverlayProps): ReactElement | null {
  if (view.kind !== "error") return null;
  const signIn = view.error === "d";
  const Icon = signIn ? LogIn : RotateCcw;
  return (
    <Button
      type="button"
      size="sm"
      className="bg-white text-zinc-900 hover:bg-zinc-100"
      onClick={() => (signIn ? onSignIn() : onTryAgain())}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {signIn ? PLAYER_WORDS.signIn : PLAYER_WORDS.tryAgain}
    </Button>
  );
}

export function VideoOverlay(props: VideoOverlayProps) {
  const { view } = props;
  // Three places in every state, an absent icon or button holding its own, so React keeps the
  // status element as it is and only its words change.
  return (
    <div className={lookOf(view)}>
      {iconOf(view)}
      <div role="status" className={view.kind === "loading" ? PILL : undefined}>
        {wordsOf(view)}
      </div>
      {buttonOf(view, props)}
    </div>
  );
}
