// The learner's control bar's height, and the room the video's frame keeps for it under the picture
// (the owner's approved mock of 11 Dec, player-controls.html, option B): 64 px as P2 draws it, the
// seek bar over the buttons, and 76 px on the compact bar, where the times sit under the seek bar
// too (P7 a). Since the board's review of step 2 both follow the bar's look, which the container
// reads from the player's own width (bar-width.ts), not Tailwind's sm breakpoint. Since board row
// FBQ-MID (the owner's approved mock of 11 Dec, od-mocks-fbqmid-1211) the bar has three looks: the
// middle bar is 64 px high, as the wide one; the phone bar keeps its fixed 76 px where its row fits,
// its parts' 88 px under Larger text giving up the row's spare height and most of the bar's bottom
// side, with nothing cut (M5's note); and where its buttons wrap onto a second row (M5 c) it grows by
// a row, 40 px at the browser's default text size, 116 px in all, its height following the text:
// the bar's pt-0.5 and pb-1.5, the seek bar's h-4, the times under it (-mt-0.5, a 14 px line) and
// two rows of h-10, 6.375 rem and 14 px, about 135 px under Larger text. A fixed px height there
// would cut into the second row. The frame keeps the room from the start, before the player has
// loaded, so nothing jumps when the bar comes (P1's notes): until the frame's width is first read
// the room is the window's guess, 76 px below Tailwind's sm breakpoint and 64 px from it. Below it
// most players get the phone bar, but players of 568 px and more, in windows of 602 to 639 px, get
// the middle bar, and players under 318 px, in windows under 352 px, the wrapped phone bar. Since the
// verify of the board's fix the first read is a layout effect's, which React renders before the
// browser paints, so the guess shows only where no width can be read: a server's render, or a frame
// hidden with display: none.
// Kept apart from the bar's views, so the container, which every lesson page loads, takes two small
// functions and none of the player's code. Tailwind reads the classes here, as in any file under src.
import type { BarLook } from "@/lib/player/bar-width";

/** The bar's height in the page: 64 px on the wide (P2) and middle (M1) bars, 76 px on the phone bar (P7 a), and a row more, following the text, where it wraps (M5 c). */
export function barHeight(look: BarLook, wrap: boolean): string {
  if (look !== "phone") return "h-16";
  return wrap ? "h-[calc(6.375rem+14px)]" : "h-[76px]";
}

/**
 * The room under the picture in a learner's frame, the bar's height to the pixel; before the frame's
 * width is read (null), the window's guess: 76 px below Tailwind's sm breakpoint (640 px) and 64 px
 * from it.
 */
export function barRoom(look: BarLook | null, wrap: boolean): string {
  if (look === null) return "pb-[76px] sm:pb-16";
  if (look !== "phone") return "pb-16";
  return wrap ? "pb-[calc(6.375rem+14px)]" : "pb-[76px]";
}
