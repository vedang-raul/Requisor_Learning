// lecture-v1's renditions, for the tests of the player's quality rules (playback-choices.test.ts)
// and of the cap the hls.js controller sets from them (hls-controller-quality.test.ts). They are
// read from the job the profile builds (src/lib/media/profiles/lecture-v1.ts), not written out, so
// these tests weigh the ladder the app really renders. Builders only: a helper that calls Jest's
// expect stays in a test file.
import type { OutputGroup } from "@aws-sdk/client-mediaconvert";
import { buildLectureV1Job } from "@/lib/media/profiles/lecture-v1";
import type { Rendition } from "@/lib/player/playback-choices";
import { TEST_MEDIA_CONFIG } from "../../media/fixtures/config";
import { LECTURE_V1_INPUT } from "../../media/fixtures/lecture-v1-expected";

const GROUPS: readonly OutputGroup[] = buildLectureV1Job(TEST_MEDIA_CONFIG, LECTURE_V1_INPUT).Settings?.OutputGroups ?? [];
const HLS_GROUP = GROUPS.find((group) => group.OutputGroupSettings?.Type === "HLS_GROUP_SETTINGS");

/** lecture-v1's renditions in the profile's ladder order, each as its output's VideoDescription sizes it. */
export const LECTURE_V1_RENDITIONS: readonly Rendition[] = Object.freeze((HLS_GROUP?.Outputs ?? []).map((output) => Object.freeze({
  width: output.VideoDescription?.Width ?? 0,
  height: output.VideoDescription?.Height ?? 0,
})));

/** The same renditions as hls.js lists them, lowest first: it sorts its levels by RESOLUTION's height (hls.d.ts). */
export const LECTURE_V1_LEVELS: readonly Rendition[] = Object.freeze([...LECTURE_V1_RENDITIONS].sort((a, b) => a.height - b.height));

/**
 * What the editing preview's hls.js lists: one level of 0x0. The preview plays only the 360p copy,
 * and its src is that copy's own media playlist (editor-media.ts, EDITOR_PLAYLIST), with no master
 * playlist, so no RESOLUTION for hls.js to size the level from.
 */
export const EDITOR_LEVELS: readonly Rendition[] = Object.freeze([Object.freeze({ width: 0, height: 0 })]);

/**
 * The ladder's lowest rendition alone, sized: a lone level hls.js can size, tested apart from the
 * rule for an unsized level. It is under the floor of 720 lines (playback-choices.ts, FLOOR_LINES),
 * so the floor offers it on any screen.
 */
export const LOWEST_LEVEL_ALONE: readonly Rendition[] = Object.freeze(LECTURE_V1_LEVELS.slice(0, 1));

/**
 * The ladder's highest rendition alone, sized and over the floor, so the rule that a cap holding
 * nothing back is no cap is tested where the floor doesn't already hold the cap back.
 */
export const HIGHEST_LEVEL_ALONE: readonly Rendition[] = Object.freeze(LECTURE_V1_LEVELS.slice(-1));

/**
 * A ladder with nothing at or under the floor of 720 lines, lowest first, as hls.js lists it: 1080p
 * and 2160p. No profile builds it. On lecture-v1's ladder the floor always offers 360p and 720p, so
 * the rules it never reaches there are tested on this one: the lowest always offered, and the cap
 * on Auto never below it.
 */
export const ABOVE_THE_FLOOR_LEVELS: readonly Rendition[] = Object.freeze([
  Object.freeze({ width: 1920, height: 1080 }),
  Object.freeze({ width: 3840, height: 2160 }),
]);
