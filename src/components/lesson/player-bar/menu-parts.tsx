// The parts the control bar's menus share (the owner's approved mock of 11 Dec,
// player-controls.html, option B): the speed menu (P3), the captions menu (P6) and, since step 2,
// the quality menu (P4, P5), each opening upward over the picture, in the approved captions menu's
// look (.ccm), 26 px above its button on the wide bar and, since board row FBQ-MID, on the middle bar
// as well (M1 c). On the phone bar (P7 a's look, by the player's width since the board's review of
// step 2) it has closer rows, so all six speeds fit over a 16:9 picture, and sits right on the row
// of buttons, at the row's right edge rather than its button's. First where the phone bar's buttons
// wrap (M5 c; the review of the wrapped menus): it opens from the second row, whose first button is
// captions, so its menu, ending at its button, ran past the frame's left edge, and one starting there
// would run past the right edge wherever the row has no quality button (P7 b). Since FB-LANGS D7 on
// the one-row phone bar too (U13 (a), the owner's answer of 12 Dec), where P7 a drew each menu on its
// button: the machine-translated captions track's longer name ran that menu past the frame's left
// edge on the narrowest one-row players. A menu is a role="menu" named and headed as its button,
// of menuitemradio buttons, each saying whether it is checked and ticked when it is, after the ARIA
// menu button pattern (bar-handlers.ts moves the focus among them). Plain functions, no hooks; no
// "use client": only the bar's client component renders them.
import type { ReactElement, Ref } from "react";
import { Check } from "lucide-react";
import type { BarLook } from "@/lib/player/bar-width";
import { FOCUS_RING } from "./bar-look";

/** Where React writes a menu's elements: its anchor, the button with the menu; its button; and the menu. */
export type MenuRefs = {
  readonly anchor: Ref<HTMLDivElement>;
  readonly button: Ref<HTMLButtonElement>;
  readonly menu: Ref<HTMLDivElement>;
};

// A menu's button and the menu, side by side. On the wide and middle bars the anchor is relative, so
// the menu opens from its button; on the phone bar it is static, so the menu opens from the row,
// which is relative there, wrapped or not (bar-view.tsx).
const ANCHOR = "relative inline-flex flex-none";
const ANCHOR_PHONE = "static inline-flex flex-none";
const MENU = "absolute right-0 z-10 min-w-[150px] whitespace-nowrap rounded-[10px] bg-zinc-900 p-1.5 text-[13px] text-white"
  + " shadow-[0_8px_24px_rgba(0,0,0,.4)]";
// 26 px above its button on the wide and middle bars.
const MENU_WIDE = `${MENU} bottom-[calc(100%+26px)]`;
// On the phone bar, at the row's right edge and right on its last row of buttons, whose top is 2.375
// rem above the row's bottom either way. The one row is h-10, and its h-9 buttons sit in its middle
// (items-center), so their top is where bottom-full set a menu on its own button before FB-LANGS D7.
// The wrapped row is h-20, and its two rows of h-9 buttons and the 0 px break between them share the
// rest in four spaces of 0.125 rem (content-evenly), so the second row's top is there too.
const MENU_PHONE = `${MENU} bottom-[2.375rem]`;
const HEADING = "px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[.05em] text-zinc-400";
const ITEM = `flex w-full items-center gap-2 rounded-md px-2.5 text-left hover:bg-white/10 ${FOCUS_RING}`;
// Closer rows on the phone bar.
const ITEM_PHONE = `${ITEM} py-1`;
const ITEM_WIDE = `${ITEM} py-1.5`;
const CHECKED = "bg-white/[.12]";
const TICK = "h-3.5 w-3.5 flex-none";

/** One choice in a menu: its key, what it reads, whether it is the one in use, and what picking it does. */
export type MenuChoice = { readonly key: string; readonly label: string; readonly checked: boolean; readonly onPick: () => void };

/** Whether the bar's menus sit right on its row of buttons at its right end, with closer rows: on the phone bar alone (P7 a, M5 c, U13 (a)); the middle bar's open as the wide bar's (M1 c). */
const onPhone = (look: BarLook): boolean => look === "phone";

/** A menu's anchor, holding its button and the menu side by side: the box the menu opens from, except on the phone bar, where the row is (M5 c, U13 (a)). */
export const menuAnchor = (look: BarLook): string => (onPhone(look) ? ANCHOR_PHONE : ANCHOR);

/** Where an open menu sits: on the phone bar, right on its row of buttons at the row's right edge; else 26 px above its button. */
function menuPlace(look: BarLook): string {
  return onPhone(look) ? MENU_PHONE : MENU_WIDE;
}

/** One choice in a menu: ticked and checked when it is the one in use; reached by the arrows, not Tab. Closer on the phone bar. */
export function menuItem({ key, label, checked, onPick }: MenuChoice, barLook: BarLook): ReactElement {
  const look = onPhone(barLook) ? ITEM_PHONE : ITEM_WIDE;
  return (
    <button
      key={key}
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      tabIndex={-1}
      onClick={onPick}
      className={checked ? `${look} ${CHECKED}` : look}
    >
      {checked ? <Check className={TICK} aria-hidden="true" /> : <span aria-hidden="true" className={TICK} />}
      {label}
    </button>
  );
}

/**
 * An open menu, named and headed as given, holding its choices: on the phone bar right on its row of
 * buttons at the row's right edge, one row or two; 26 px above its button on the others. The heading
 * is for the eye: the menu's name says it to a screen reader.
 */
export function openMenu(name: string, choices: readonly ReactElement[], ref: Ref<HTMLDivElement>, look: BarLook): ReactElement {
  return (
    <div ref={ref} role="menu" aria-label={name} className={menuPlace(look)}>
      <p aria-hidden="true" className={HEADING}>{name}</p>
      {choices}
    </div>
  );
}
