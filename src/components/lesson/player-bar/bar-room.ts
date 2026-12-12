// The learner's control bar's height, and the room the video's frame keeps for it under the picture
// (the owner's approved mock of 11 Dec, player-controls.html, option B): 64 px as P2 draws it, the
// seek bar over the buttons, and 76 px on the compact bar, where the times sit under the seek bar
// too (P7 a). Since the board's review of step 2 both follow whether the bar is compact, which the
// container reads from the player's own width (bar-width.ts), not Tailwind's sm breakpoint. The
// frame keeps the room from the start, before the player has loaded, so nothing jumps when the bar
// comes (P1's notes): until the frame's width is first read the room is the window's guess, which
// is right below the sm breakpoint, where every player is compact. Since the verify of the board's
// fix the first read is a layout effect's, which React renders before the browser paints, so the
// guess shows only where no width can be read: a server's render, or a frame hidden with display:
// none.
// Kept apart from the bar's views, so the container, which every lesson page loads, takes two small
// functions and none of the player's code. Tailwind reads the classes here, as in any file under src.

/** The bar's height in the page: 76 px on the compact bar (P7 a), and 64 px on the wide one (P2). */
export const barHeight = (compact: boolean): string => (compact ? "h-[76px]" : "h-16");

/**
 * The room under the picture in a learner's frame, the bar's height to the pixel; before the frame's
 * width is read (null), the window's guess: 76 px below Tailwind's sm breakpoint (640 px), whose
 * players are all compact, at most 605 px wide, and 64 px from it.
 */
export function barRoom(compact: boolean | null): string {
  if (compact === null) return "pb-[76px] sm:pb-16";
  return compact ? "pb-[76px]" : "pb-16";
}
