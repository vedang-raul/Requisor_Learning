// The control bar's menus from the keyboard (the owner's approved mock of 11 Dec,
// player-controls.html, option B, P3), after the ARIA menu button pattern: the menu's items are
// menuitemradio buttons, the arrows, Home and End move the focus among them, wrapping at either
// end, and an open menu puts the focus on the chosen item. Escape, Tab and the picks are
// bar-handlers.ts's. The menu comes in as the parts of an element this reads, so Jest can stand in
// for it; focus moves without scrolling (focusQuietly), and an item that refuses it throws nothing.
import { focusQuietly } from "./page-actions";

/** The parts of a menu element this reads. An HTMLElement fits it. */
export type MenuElement = Pick<ParentNode, "querySelector" | "querySelectorAll">;

/** Where a key moves the focus in a menu. */
export type MenuMove = "next" | "previous" | "first" | "last";

const ITEM = '[role="menuitemradio"]';
const CHOSEN = '[role="menuitemradio"][aria-checked="true"]';

const MOVES: ReadonlyMap<string, MenuMove> = new Map<string, MenuMove>([
  ["ArrowDown", "next"], ["ArrowUp", "previous"], ["Home", "first"], ["End", "last"],
]);

/** The move a key asks for in an open menu, or null for any other key. */
export function menuMove(key: string): MenuMove | null {
  return MOVES.get(key) ?? null;
}

/** Puts the focus on the chosen item, or on the first when none is chosen, as the menu opens. */
export function focusChosen(menu: MenuElement | null): void {
  if (menu === null) return;
  focusQuietly(menu.querySelector<HTMLElement>(CHOSEN) ?? menu.querySelector<HTMLElement>(ITEM));
}

/** The index a move lands on among count items, from the one at from, or from outside them (-1). */
function landing(from: number, count: number, move: MenuMove): number {
  switch (move) {
    case "first":
      return 0;
    case "last":
      return count - 1;
    case "next":
      return from < 0 ? 0 : (from + 1) % count;
    case "previous":
      return from < 0 ? count - 1 : (from - 1 + count) % count;
  }
}

/**
 * Moves the focus among the menu's items from the element that has it: an item, or something
 * outside them, as the menu's own button, from which next goes to the first and previous to the last.
 */
export function moveMenuFocus(menu: MenuElement | null, from: unknown, move: MenuMove): void {
  if (menu === null) return;
  const items = Array.from(menu.querySelectorAll<HTMLElement>(ITEM));
  if (items.length === 0) return;
  focusQuietly(items[landing(items.indexOf(from as HTMLElement), items.length, move)]);
}
