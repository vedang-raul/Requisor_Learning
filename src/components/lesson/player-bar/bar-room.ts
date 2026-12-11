// The learner's control bar's height, and the room the video's frame keeps for it under the picture
// (the owner's approved mock of 11 Dec, player-controls.html, option B): 64 px as P2 draws it, the
// seek bar over the buttons, and 76 px on a phone held upright, where the times sit under the seek
// bar too (P7). The frame keeps the room from the start, before the player has loaded, so nothing
// jumps when the bar comes (P1's notes). Kept apart from the bar's views, so the container, which
// every lesson page loads, takes two class strings and none of the player's code. Tailwind reads
// the classes here, as in any file under src.

/** The bar's height: 76 px, and 64 px from Tailwind's sm breakpoint (640 px) on. */
export const BAR_HEIGHT = "h-[76px] sm:h-16";

/** The room under the picture in the learner's video frame, the bar's height to the pixel. */
export const BAR_ROOM = "pb-[76px] sm:pb-16";
