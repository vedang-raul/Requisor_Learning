// The control bar's menus from the keyboard (option B of the owner's mock of 11 Dec, P3, and the
// ARIA menu button pattern): the arrows, Home and End move the focus among the items, wrapping at
// either end, and an open menu puts it on the chosen item. Escape, Tab and the picks themselves are
// bar-handlers.ts's. Jest runs in node, so the menu is a stand-in.
import { focusChosen, menuMove, moveMenuFocus } from "@/lib/player/bar-menu";
import { fakeMenu } from "./fixtures/bar-menu-fixtures";

describe("the bar's menu keys", () => {
  it("reads ArrowDown, ArrowUp, Home and End as moves, and nothing else", () => {
    expect(["ArrowDown", "ArrowUp", "Home", "End"].map(menuMove)).toEqual(["next", "previous", "first", "last"]);
    expect(["ArrowLeft", "ArrowRight", "Enter", " ", "Escape", "Tab", "a", ""].map(menuMove)).toEqual(Array(8).fill(null));
  });

  it("moves the focus from the item that has it, wrapping at either end", () => {
    const menu = fakeMenu([false, true, false]);
    const [first, second, third] = menu.items;
    moveMenuFocus(menu.element, second, "next");
    moveMenuFocus(menu.element, third, "next");
    moveMenuFocus(menu.element, first, "previous");
    moveMenuFocus(menu.element, third, "first");
    moveMenuFocus(menu.element, first, "last");
    expect(menu.focused()).toEqual([2, 0, 2, 0, 2]);
  });

  it("from outside the items, as from the menu's own button, goes to the first or the last", () => {
    const menu = fakeMenu([false, false, false]);
    moveMenuFocus(menu.element, { name: "the speed button" }, "next");
    moveMenuFocus(menu.element, null, "previous");
    expect(menu.focused()).toEqual([0, 2]);
  });

  it("does nothing without a menu or without items", () => {
    expect(() => moveMenuFocus(null, null, "next")).not.toThrow();
    const empty = fakeMenu([]);
    moveMenuFocus(empty.element, null, "first");
    focusChosen(empty.element);
    expect(empty.focused()).toEqual([]);
  });

  it("an open menu puts the focus on the chosen item, or the first without one", () => {
    const chosen = fakeMenu([false, false, true]);
    focusChosen(chosen.element);
    const none = fakeMenu([false, false]);
    focusChosen(none.element);
    expect([chosen.focused(), none.focused()]).toEqual([[2], [0]]);
    expect(() => focusChosen(null)).not.toThrow();
  });

  it("an item that refuses the focus throws nothing", () => {
    const menu = fakeMenu([true]);
    menu.items[0].focus.mockImplementation(() => { throw new Error("refused"); });
    expect(() => focusChosen(menu.element)).not.toThrow();
    expect(() => moveMenuFocus(menu.element, null, "next")).not.toThrow();
  });
});
