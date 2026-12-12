// The parts the control bar's menus share (the owner's approved mock of 11 Dec,
// player-controls.html, option B): the speed menu (P3), the captions menu (P6) and, since step 2,
// the quality menu (P4, P5), each opening upward over the picture from its button, in the approved
// captions menu's look (.ccm), 26 px above its button, on the wide bar and, since board row FBQ-MID,
// on the middle bar as well (M1 c); on the phone bar (P7 a's look, by the player's width since the
// board's review of step 2) it sits right on the button, with closer rows, so all six speeds fit
// over a 16:9 picture. Where the phone bar's buttons wrap it opens from the second row, the first
// row's height more above it (M5 c), at the row's right edge rather than its button's (the review of
// the wrapped menus): captions is that row's first button, so its menu, ending at its button, ran
// past the frame's left edge, and one starting there would run past the right edge wherever the row
// has no quality button (P7 b). A menu is a role="menu" named and headed as its button,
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

// A menu's button and the menu, side by side, so the menu opens from the button; on the wrapped bar
// the anchor is static, so the menu opens from the row, which is relative there (bar-view.tsx).
const ANCHOR = "relative inline-flex flex-none";
const ANCHOR_WRAPPED = "static inline-flex flex-none";
const MENU = "absolute right-0 z-10 min-w-[150px] whitespace-nowrap rounded-[10px] bg-zinc-900 p-1.5 text-[13px] text-white"
  + " shadow-[0_8px_24px_rgba(0,0,0,.4)]";
// Right on its button on the phone bar, and 26 px above it on the wide and middle bars.
const MENU_PHONE = `${MENU} bottom-full`;
const MENU_WIDE = `${MENU} bottom-[calc(100%+26px)]`;
// On the wrapped bar, at the row's right edge and right on its second row: the row is h-20, and its
// two rows of h-9 buttons and the 0 px break between them share the rest in four spaces of 0.125 rem
// (content-evenly), so the second row's top is 2.375 rem above the row's bottom.
const MENU_WRAPPED = `${MENU} bottom-[2.375rem]`;
const HEADING = "px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[.05em] text-zinc-400";
const ITEM = `flex w-full items-center gap-2 rounded-md px-2.5 text-left hover:bg-white/10 ${FOCUS_RING}`;
// Closer rows on the phone bar.
const ITEM_PHONE = `${ITEM} py-1`;
const ITEM_WIDE = `${ITEM} py-1.5`;
const CHECKED = "bg-white/[.12]";
const TICK = "h-3.5 w-3.5 flex-none";

/** One choice in a menu: its key, what it reads, whether it is the one in use, and what picking it does. */
export type MenuChoice = { readonly key: string; readonly label: string; readonly checked: boolean; readonly onPick: () => void };

/** Whether the bar's menus sit right on their buttons, with closer rows: on the phone bar alone (P7 a); the middle bar's open as the wide bar's (M1 c). */
const onButton = (look: BarLook): boolean => look === "phone";

/** A menu's anchor, holding its button and the menu side by side: the box the menu opens from, except on the wrapped bar, where the row is (M5 c). */
export const menuAnchor = (wrap: boolean): string => (wrap ? ANCHOR_WRAPPED : ANCHOR);

/** Where an open menu sits: on the wrapped bar, right on the second row at its right edge; else at its button, right on it on the phone bar and 26 px above it on the others. */
function menuPlace(look: BarLook, wrap: boolean): string {
  if (wrap) return MENU_WRAPPED;
  return onButton(look) ? MENU_PHONE : MENU_WIDE;
}

/** One choice in a menu: ticked and checked when it is the one in use; reached by the arrows, not Tab. Closer on the phone bar. */
export function menuItem({ key, label, checked, onPick }: MenuChoice, barLook: BarLook): ReactElement {
  const look = onButton(barLook) ? ITEM_PHONE : ITEM_WIDE;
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
 * An open menu, named and headed as given, holding its choices, right on its button on the phone
 * bar, and on the second row at its right edge where the bar wraps. The heading is for the eye: the
 * menu's name says it to a screen reader.
 */
export function openMenu(name: string, choices: readonly ReactElement[], ref: Ref<HTMLDivElement>, look: BarLook, wrap: boolean): ReactElement {
  return (
    <div ref={ref} role="menu" aria-label={name} className={menuPlace(look, wrap)}>
      <p aria-hidden="true" className={HEADING}>{name}</p>
      {choices}
    </div>
  );
}
