// The control bar's quality button and menu (the owner's approved mock of 11 Dec,
// player-controls.html, option B's step 2: P1, P2, P4, P5 and P7): the button, after the speed,
// shows what Auto plays now, "Auto (720p)", or the size the learner picked, "720p", and is named
// "Quality: " and that; on the compact bar, P7 a's look, which a phone held upright gets and, since
// the board's review of step 2, any player too narrow for the wide row, it reads just "Auto", and
// since board row FBQ-MID so it does on M1's middle bar (Q3), whose menu opens as the wide bar's. Its
// menu, under the heading "Quality", lists Auto, then the sizes the screen is offered, highest
// first, the one in use ticked. The words and the items are qualityFacts's (bar-quality.ts), from
// the quality port's reading in plain numbers, never hls.js's levels. A video with one size has no
// button, nor has one Safari's own player plays (P7 b). It follows the speed menu's pattern
// (speed-menu.tsx) and shares its look (menu-parts.tsx), with the bar's white marks (bar-look.ts).
// A plain function, no hooks; no "use client": only the bar's client component renders it.
import type { ReactElement } from "react";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import type { BarFacts } from "@/lib/player/bar-state";
import { PLAYER_BAR_WORDS } from "@/lib/player/player-words";
import { BUTTON, OPEN } from "./bar-look";
import { menuAnchor, menuItem, openMenu, type MenuRefs } from "./menu-parts";

/** The quality button and, while it is open, its menu (P4, P5, P7 a, M1); nothing where there is no choice of size. */
export function qualityMenu({ quality, menu, look, wrap }: BarFacts, { onQualityButton, onQuality, onMenuKey }: BarHandlers, refs: MenuRefs): ReactElement | null {
  if (quality === null) return null;
  const open = menu === "quality";
  const choices = quality.items.map(({ key, choice, label, checked }) => menuItem({ key, label, checked, onPick: () => onQuality(choice) }, look));
  return (
    <div ref={refs.anchor} onKeyDown={onMenuKey} className={menuAnchor(wrap)}>
      <button
        ref={refs.button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={quality.name}
        onClick={onQualityButton}
        className={open ? `${BUTTON} ${OPEN}` : BUTTON}
      >
        {quality.text}
      </button>
      {open ? openMenu(PLAYER_BAR_WORDS.quality, choices, refs.menu, look, wrap) : null}
    </div>
  );
}
