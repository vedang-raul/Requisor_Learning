// The control bar's last two buttons (the owner's approved mock of 11 Dec, player-controls.html,
// option B): picture in picture (Q3), shown only where the browser offers it, waiting for the first
// play, since browsers refuse it until the video has loaded (P1), pressed while the video is in it,
// and left out of the compact bar, which has no room for it on a 360 px phone (P7 a's look, which
// since the board's review of step 2 any player too narrow for the wide row takes), and since board
// row FBQ-MID out of the middle bar too, the first control to go at the middle width (M1, Q1): it is
// the wide bar's alone, as lookDraws says (bar-width.ts), which the focus rule reads too; and full
// screen (P8), named "Full screen", or "Exit full screen" while the whole player is in it, with the
// matching icon. Plain functions, no hooks; no "use client": only the bar's client component
// renders them.
import type { ReactElement } from "react";
import { Maximize, Minimize, PictureInPicture2 } from "lucide-react";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import type { BarFacts } from "@/lib/player/bar-state";
import { lookDraws } from "@/lib/player/bar-width";
import { PLAYER_BAR_WORDS } from "@/lib/player/player-words";
import { ICON, ICON_BUTTON } from "./bar-look";

/** Picture in picture's button (Q3), or nothing where the browser doesn't offer it, or on the middle and phone bars (M1, P7 a). */
export function pictureInPictureButton({ pictureInPicture, started, look }: BarFacts, { onPictureInPicture }: BarHandlers): ReactElement | null {
  if (pictureInPicture === "none" || !lookDraws(look, "pictureInPicture")) return null;
  return (
    <button
      type="button"
      aria-label={PLAYER_BAR_WORDS.pictureInPicture}
      aria-pressed={pictureInPicture === "on"}
      disabled={!started}
      onClick={onPictureInPicture}
      className={ICON_BUTTON}
    >
      <PictureInPicture2 className={ICON} aria-hidden="true" />
    </button>
  );
}

/** The full-screen button (P8): Full screen, or Exit full screen while the whole player is in it. */
export function fullScreenButton({ fullScreen }: BarFacts, { onFullScreen }: BarHandlers): ReactElement {
  const Icon = fullScreen ? Minimize : Maximize;
  return (
    <button type="button" aria-label={fullScreen ? PLAYER_BAR_WORDS.exitFullScreen : PLAYER_BAR_WORDS.fullScreen} onClick={onFullScreen} className={ICON_BUTTON}>
      <Icon className={ICON} aria-hidden="true" />
    </button>
  );
}
