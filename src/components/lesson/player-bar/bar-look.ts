// The control bar's buttons, as the owner's approved mock of 11 Dec draws them (player-controls.html,
// option B, .cb): 36 px high, transparent on the bar's black, white marks, 13 px semibold labels,
// 20 px icons; an icon button is 36 px square, and a menu's button is shaded while its menu is open.
// White marks, so the bar reads the same on every university's colours, and a white focus ring:
// the theme's primary colour on the bar's black stays under the 3:1 a focus indicator needs (WCAG
// 1.4.11) for every preset but Requisor teal, as low as 1.9:1 for navy, where white is 19.9:1. A
// hover shade, which the mock leaves out, shows what is pressable. No two classes here set the same
// thing, since Tailwind orders its rules by its own scale, not by the order a class attribute lists
// them in.

/** The keyboard's focus on the bar's black: a 2 px white ring, shared by its buttons, sliders and menu items. */
export const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white";

const LOOK = "h-9 flex-none items-center justify-center whitespace-nowrap rounded-lg text-[13px] font-semibold"
  + ` leading-none text-white enabled:hover:bg-white/10 ${FOCUS_RING} disabled:cursor-not-allowed disabled:opacity-45`;
const BASE = `relative inline-flex ${LOOK}`;

/** A button with a label, as the speed's: at least 36 px wide, 8 px in from each side. */
export const BUTTON = `${BASE} min-w-9 px-2`;

/** A button with an icon alone: 36 px square. */
export const ICON_BUTTON = `${BASE} w-9`;

/**
 * An icon button left out on a phone held upright, below Tailwind's sm breakpoint (P7): picture in
 * picture's, for which a 360 px phone's bar has no room. Hidden, not inline-flex, below it, since
 * both set the display and Tailwind would order the two by its own scale.
 */
export const WIDE_ICON_BUTTON = `relative hidden ${LOOK} w-9 sm:inline-flex`;

/** A menu's button while its menu is open. */
export const OPEN = "bg-white/[.16]";

/** P6 b: the captions button while captions are on, a 2 px white line under its icon (.cb.ccon::after). */
export const CAPTIONS_ON = "after:absolute after:inset-x-2 after:bottom-[3px] after:h-0.5 after:rounded-sm after:bg-white";

export const ICON = "h-5 w-5";
