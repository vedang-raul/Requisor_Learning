// The control bar's captions button and menu (the owner's approved mock of 11 Dec,
// player-controls.html, option B, P6), in place of the browser's own captions button: the button
// is named "Captions" and carries a line under its icon while captions are on (P6 b); its menu,
// under the heading "Captions", lists "Off", then each of the video's caption tracks by the label
// its session gives it, the one showing ticked. It follows the speed menu's pattern (speed-menu.tsx)
// and shares its look (menu-parts.tsx). A video without captions has no captions button, as the
// browser's own controls had none. A plain function, no hooks; no "use client": only the bar's
// client component renders it.
import type { ReactElement } from "react";
import { Captions } from "lucide-react";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import type { BarFacts } from "@/lib/player/bar-state";
import type { SessionCaption } from "@/lib/player/playback-session";
import { PLAYER_BAR_WORDS } from "@/lib/player/player-words";
import { CAPTIONS_ON, ICON, ICON_BUTTON, OPEN } from "./bar-look";
import { menuAnchor, menuItem, openMenu, type MenuRefs } from "./menu-parts";

/** A caption track as the menu lists it: its language, which names it, and its label, which the learner reads. */
export type CaptionChoice = Pick<SessionCaption, "language" | "label">;

// Off's key: parentheses never appear in a language tag, so no track's key can match it.
const OFF_KEY = "(off)";

/** The captions button's look: shaded while its menu is open, with the line under it while captions are on. */
function buttonLook(open: boolean, on: boolean): string {
  const look = open ? `${ICON_BUTTON} ${OPEN}` : ICON_BUTTON;
  return on ? `${look} ${CAPTIONS_ON}` : look;
}

/** The captions button and, while it is open, its menu (P6); nothing for a video without captions. */
export function captionsMenu(
  { captions, menu, look, wrap }: BarFacts,
  { onCaptionsButton, onCaptions, onMenuKey }: BarHandlers,
  refs: MenuRefs,
  tracks: readonly CaptionChoice[],
): ReactElement | null {
  if (tracks.length === 0) return null;
  const open = menu === "captions";
  const choices = [
    menuItem({ key: OFF_KEY, label: PLAYER_BAR_WORDS.captionsOff, checked: captions === null, onPick: () => onCaptions(null) }, look),
    ...tracks.map(({ language, label }) => menuItem({ key: language, label, checked: captions === language, onPick: () => onCaptions(language) }, look)),
  ];
  return (
    <div ref={refs.anchor} onKeyDown={onMenuKey} className={menuAnchor(wrap)}>
      <button
        ref={refs.button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={PLAYER_BAR_WORDS.captions}
        onClick={onCaptionsButton}
        className={buttonLook(open, captions !== null)}
      >
        <Captions className={ICON} aria-hidden="true" />
      </button>
      {open ? openMenu(PLAYER_BAR_WORDS.captions, choices, refs.menu, look, wrap) : null}
    </div>
  );
}
