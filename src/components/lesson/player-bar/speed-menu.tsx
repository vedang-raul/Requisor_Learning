// The control bar's speed button and menu (the owner's approved mock of 11 Dec,
// player-controls.html, option B, P3): the button shows the speed and is named "Speed: 1.5x"; its
// menu, under the heading "Speed", lists the speeds offered, the current one ticked. It follows the
// ARIA menu button pattern: the button says it opens a menu and whether it is open, the menu is a
// role="menu" of menuitemradio buttons, each saying whether it is checked, and the focus moves
// among them with the arrows (bar-handlers.ts). The menu's look and placement are the captions
// menu's too (menu-parts.tsx). A plain function, no hooks; no "use client": only the bar's client
// component renders it.
import type { ReactElement } from "react";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import { speedLabel } from "@/lib/player/bar-speeds";
import type { BarFacts } from "@/lib/player/bar-state";
import { PLAYER_BAR_WORDS } from "@/lib/player/player-words";
import { BUTTON, OPEN } from "./bar-look";
import { menuAnchor, menuItem, openMenu, type MenuRefs } from "./menu-parts";

export type { MenuRefs };

/** The speed button and, while it is open, its menu (P3). */
export function speedMenu({ speed, speeds, menu, look, wrap }: BarFacts, { onSpeedButton, onSpeed, onMenuKey }: BarHandlers, refs: MenuRefs): ReactElement {
  const open = menu === "speed";
  const label = speedLabel(speed);
  const choices = speeds.map((choice) =>
    menuItem({ key: String(choice), label: speedLabel(choice), checked: choice === speed, onPick: () => onSpeed(choice) }, look));
  return (
    <div ref={refs.anchor} onKeyDown={onMenuKey} className={menuAnchor(wrap)}>
      <button
        ref={refs.button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={PLAYER_BAR_WORDS.speedButton(label)}
        onClick={onSpeedButton}
        className={open ? `${BUTTON} ${OPEN}` : BUTTON}
      >
        {label}
      </button>
      {open ? openMenu(PLAYER_BAR_WORDS.speed, choices, refs.menu, look, wrap) : null}
    </div>
  );
}
