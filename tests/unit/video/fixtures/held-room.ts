// The room a held line keeps before it shows (D9: the first trim never moves Use this take for the lesson), checked as
// text, as a test without a browser can: a line with its room's words, each time no longer in shape than the room's,
// is never wider word for word than its room when both are set in the same tabular digits, all one width (the held
// row sets them for both cells: in Inter they change more than the digits, TKFIX-5); so wherever the line breaks,
// the room breaks no later, and the line never needs more lines than the room at any width or text size.
// The recorder's two held lines use it: R1's length line (take-review-views.test.ts) and the trim mock's R2 line under
// Use this take (take-panel.test.ts). Tests share it.
import type { Edit } from "@/lib/video/edit-cuts";
import { moveTrim } from "@/lib/video/trim-input";

/** A time on the editor's clock, with the full stop a sentence may end it with: 0:04, 12:31. or 1:02:41. */
const TIME = /^\d+(?::\d\d){1,2}\.?$/;

/** A word with each digit read as 0: the shape it takes in tabular digits, which all share one width. */
const shapeOf = (word: string): string => word.replace(/\d/g, "0");

/**
 * Where a line could be wider than its room, word for word: a word the room doesn't have, or a time whose shape isn't
 * the end of the room's, so it has a digit or a colon the room's time lacks. Empty when the room holds the line.
 */
export function widerThanRoom(line: string, room: string): readonly string[] {
  const words = line.split(" ");
  const held = room.split(" ");
  if (words.length !== held.length) return [`"${line}" has ${words.length} words, its room ${held.length}`];
  return words.flatMap((word, index) => {
    const roomWord = held[index];
    if (word === roomWord) return [];
    const fits = TIME.test(word) && TIME.test(roomWord) && shapeOf(roomWord).endsWith(shapeOf(word));
    return fits ? [] : [`"${word}" over "${roomWord}" in "${line}"`];
  });
}

/** Times on both sides of the clock's edges, where a time on its clock grows: 9:59 to 10:00, 59:59 to 1:00:00. */
const EDGES: readonly number[] = [0, 0.4, 4, 9.6, 59.4, 59.6, 599.4, 599.6, 3599.4, 3599.6];

/**
 * Trims of a take, from it whole: each end moved to each time, in both orders, at the clock's edges and near the take's
 * own ends, so the trim's times and its kept length take every shape they can, up to the take's own length's.
 */
export function trimsAcross(whole: Edit): readonly Edit[] {
  const length = whole.duration;
  const times = [...new Set([...EDGES, length / 3, length / 2, length - 4, length - 0.6, length - 0.4, length])]
    .filter((time) => time >= 0 && time <= length);
  return times.flatMap((start) => times.flatMap((end) => [
    moveTrim(moveTrim(whole, "start", start), "end", end), moveTrim(moveTrim(whole, "end", end), "start", start),
  ]));
}
