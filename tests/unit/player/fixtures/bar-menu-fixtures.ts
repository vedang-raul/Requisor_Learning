// A stand-in for one of the control bar's menus (option B of the owner's mock of 11 Dec), for the
// bar's tests. Jest runs in node, with no DOM, so it answers only the selectors the bar uses for its
// items, menuitemradio buttons with aria-checked, and throws on any other, so a selector that drifts
// fails here. Each item writes down when it is focused. Builders only.

export const ITEM_SELECTOR = '[role="menuitemradio"]';
export const CHOSEN_SELECTOR = '[role="menuitemradio"][aria-checked="true"]';

export type FakeItem = { readonly index: number; readonly checked: boolean; readonly focus: jest.Mock };

export type FakeMenu = {
  readonly element: Pick<ParentNode, "querySelector" | "querySelectorAll">;
  readonly items: readonly FakeItem[];
  /** The indexes of the items focused, in order. */
  readonly focused: () => readonly number[];
};

/** A menu with one item for each flag, checked where the flag is true. */
export function fakeMenu(checked: readonly boolean[]): FakeMenu {
  const order: number[] = [];
  const items: readonly FakeItem[] = checked.map((isChecked, index) => ({ index, checked: isChecked, focus: jest.fn(() => { order.push(index); }) }));
  const element = {
    querySelector: (selector: string) => {
      if (selector === CHOSEN_SELECTOR) return items.find((item) => item.checked) ?? null;
      if (selector === ITEM_SELECTOR) return items[0] ?? null;
      throw new Error(`the bar asks its menu for no ${selector}`);
    },
    querySelectorAll: (selector: string) => {
      if (selector !== ITEM_SELECTOR) throw new Error(`the bar asks its menu for no list of ${selector}`);
      return items;
    },
  } as unknown as Pick<ParentNode, "querySelector" | "querySelectorAll">;
  return { element, items, focused: () => [...order] };
}
