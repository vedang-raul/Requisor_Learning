// What the learner's control bar watches for its quality button (the owner's approved mock of 11
// Dec, player-controls.html, option B's step 2): the quality port on the player's link, whose
// reading it takes at once and then each new one, for the bar's life. Since the board's review of
// step 2 the bar no longer watches the window for whether it is the compact one (P7 a): the
// container reads the player's own width from its frame and tells it (watchPlayerWidth,
// player-effects-width.test.ts). Jest runs in node; the port is the real hub (quality-port.ts), with
// a stand-in instance plugged into it.
import config from "../../../tailwind.config";
import { barRoom } from "@/components/lesson/player-bar/bar-room";
import * as barEffects from "@/lib/player/bar-effects";
import type { BarUpdate } from "@/lib/player/bar-state";
import { barLayout } from "@/lib/player/bar-width";
import { makeQualityHub, NO_QUALITY, type QualitySource } from "@/lib/player/quality-port";

const { watchQuality } = barEffects;

/** A stand-in hls.js instance's quality source, offering the heights given and taking any pick. */
const offering = (heights: readonly number[]): QualitySource => ({ fitScreen: () => heights, apply: () => true });

const qualityUpdates = (dispatched: readonly BarUpdate[]) => dispatched.flatMap((change) => (change.type === "quality" ? [change.reading] : []));

describe("watching the quality port", () => {
  // The hub is on the link before the bar asks (the bar's effect runs before the player's), so
  // its first reading is a new hub's, and the sizes come once the manifest is parsed.
  it("hands the bar the port's reading at once, then each new one, until the cleanup", () => {
    const hub = makeQualityHub();
    const dispatched: BarUpdate[] = [];
    const cleanup = watchQuality({ port: hub, dispatch: (change) => { dispatched.push(change); } });
    const line = hub.plug(offering([1080, 720, 360]), "start");
    line.parsed();
    line.switched(720);
    cleanup();
    line.switched(1080);
    expect(qualityUpdates(dispatched)).toEqual([
      NO_QUALITY, { heights: [1080, 720, 360], choice: "auto", playing: null }, { heights: [1080, 720, 360], choice: "auto", playing: 720 },
    ]);
    expect(qualityUpdates(dispatched)[0]).toBe(NO_QUALITY);
  });

  // Try again remounts the bar on the same link: the new bar takes up what the hub holds at once.
  it("takes up what the hub already holds, as a remounted bar on the same link does", () => {
    const hub = makeQualityHub();
    hub.plug(offering([720, 360]), "carry").parsed();
    const dispatched: BarUpdate[] = [];
    watchQuality({ port: hub, dispatch: (change) => { dispatched.push(change); } });
    expect(qualityUpdates(dispatched)).toEqual([{ heights: [720, 360], choice: "auto", playing: null }]);
  });
});

// Changed on purpose for the board's review of step 2. These pins held the bar's compact flag to
// the window's media query for Tailwind's sm breakpoint (640 px), at which the bar's look switched
// in CSS. That left the wide row, with the quality button, to players narrower than it needs, as on
// an iPad held upright, where it ran past the frame's clipped edge. The compact bar is now P7 a's
// look for any player too narrow for the wide row, by the player's own width (bar-width.ts).
describe("whether the bar is compact", () => {
  // Changed on purpose for the verify of the board's fix: noteCompact joins bar-effects. It is D16's
  // focus rule as the bar turns compact, as the container says, not a watch of the width or a query.
  // Changed on purpose for FBQ-MID: noteLook takes its place, the same rule for every change of look.
  it("is not the bar's to watch: watchQuality hands it the port's readings alone, and bar-effects has no media query", () => {
    const dispatched: BarUpdate[] = [];
    const cleanup = watchQuality({ port: makeQualityHub(), dispatch: (change) => { dispatched.push(change); } });
    cleanup();
    expect(dispatched.map(({ type }) => type)).toEqual(["quality"]);
    expect(Object.keys(barEffects).filter((name) => /query|compact|look/i.test(name))).toEqual(["noteLook"]);
  });

  // Before the frame's width is first read, the room under the picture is the window's guess at
  // Tailwind's sm breakpoint (bar-room.ts): 76 px below it, 64 px from it. Changed on purpose for
  // FBQ-MID: below it the phone bar is no longer every player's. Players from 568 px, in windows of
  // 602 to 639 px, get the middle bar, 64 px high, and players under 318 px, in windows under 352 px,
  // the wrapped phone bar, 116 px; the guess is 12 px and 40 px off there. The first read is a layout
  // effect's, rendered before the browser paints, so the guess shows only where no width can be read:
  // a server's render, or a frame hidden with display: none.
  it("leaves the room's first guess at Tailwind's sm breakpoint, which the app's Tailwind config leaves as Tailwind has it", () => {
    const tailwindTheme = jest.requireActual<{ readonly screens: Readonly<Record<string, string>> }>("tailwindcss/defaultTheme");
    expect([tailwindTheme.screens.sm, barRoom(null, false)]).toEqual(["640px", "pb-[76px] sm:pb-16"]);
    const theme = (config.theme ?? {}) as Readonly<Record<string, unknown>> & { readonly extend?: Readonly<Record<string, unknown>> };
    expect([theme.screens, theme.extend?.screens]).toEqual([undefined, undefined]);
    // Changed on purpose for the verify of the board's fix: compactBar takes the root's font size and full screen.
    // Changed on purpose for FBQ-MID: barLayout gives the look, and the windows below sm where the guess is off.
    const atDefault = { rootPx: 16, largerText: false, fullScreen: false };
    expect([351, 352, 601, 602, 639].map((window) => barLayout(window - 2 * 16 - 2, atDefault)))
      .toStrictEqual([{ look: "phone", wrap: true }, { look: "phone", wrap: false }, { look: "phone", wrap: false }, { look: "middle", wrap: false }, { look: "middle", wrap: false }]);
  });
});
