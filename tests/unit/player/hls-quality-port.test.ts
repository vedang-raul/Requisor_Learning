// The hls.js controller's quality port (the owner's approved mock of 11 Dec, player-controls.html,
// option B's step 2: P1, P2, P4, P5 and P7, with Q2 and Q5). Each instance plugs into the hub on
// the player's link (quality-port.ts), so the bar, which has the same link, reads and picks through
// it: the sizes lecture-v1 is made in that the screen can show, by height, re-read on request; the
// height hls.js plays now, from its level switches; and the learner's choice. A pick goes to
// hls.js's nextLevel, is put back by a renewal's next instance before it loads, and goes back to
// Auto on a new video; Auto picked again takes up the screen's cap afresh. hls.js's levels hold the
// rendition's URLs, with the playback token's path, and once loaded the segment URLs: none of it
// may reach the port, what it tells the bar, the bar's facts or the container's reports. Safari's
// own player plugs nothing in. Jest runs in node, with no DOM: the element is
// hls-controller-fixtures.ts's stand-in, whose document's window gives the screen, and hls.js is
// fake-hls.ts's, which writes down each cap on Auto and each nextLevel.
import type { HlsLevel } from "@/lib/player/attach-hls";
import { qualityFacts } from "@/lib/player/bar-quality";
import { startHlsController, type Carry, type PlayerLink, type PlayerReport } from "@/lib/player/hls-controller";
import { startNativeController } from "@/lib/player/native-controller";
import type { ScreenView } from "@/lib/player/playback-choices";
import { NO_QUALITY, qualityPortOf, type QualityPort, type QualityReading } from "@/lib/player/quality-port";
import { startHlsPlayer } from "@/lib/player/start-hls-player";
import { PLAYLIST_SRC, fakeHls, type Fake, type Step } from "./fixtures/fake-hls";
import { FakeVideo, emitHls, loads, parsedWith, resetting, setup, windowWith } from "./fixtures/hls-controller-fixtures";
import { EDITOR_LEVELS, LECTURE_V1_LEVELS, LOWEST_LEVEL_ALONE } from "./fixtures/lecture-renditions";
import { FakeNativeVideo } from "./fixtures/native-video";

const LAPTOP_768 = windowWith(1366, 768, 1); // P4
const SCREEN_1080 = windowWith(1920, 1080, 1); // P5
const SCALED_1080 = windowWith(1536, 864, 1.25); // P5's note: a 1920 x 1080 laptop set to 125%
const MONITOR_1440 = windowWith(2560, 1440, 1);
const PHONE = windowWith(390, 844, 3); // P7: 1170 x 2532 real pixels

const LECTURE = parsedWith(LECTURE_V1_LEVELS);
// hls.js lists lecture-v1's levels lowest first: 360p, 720p, 1080p.
const [LEVEL_360, LEVEL_720, LEVEL_1080] = [0, 1, 2];

/** The steps of one kind, in order: each cap on Auto, say, or each nextLevel. */
const stepsOf = (steps: readonly Step[], ...kinds: readonly string[]): readonly Step[] => steps.filter(([step]) => kinds.includes(step));

/** The steps the quality port makes on hls.js: the caps on Auto and the picks. */
const qualitySteps = (steps: readonly Step[]): readonly Step[] => stepsOf(steps, "autoLevelCapping", "nextLevel");

/** The port on a link, as the bar reaches it. */
const portOf = (link: PlayerLink): QualityPort => qualityPortOf(link);

/** A link with no container behind it, shared by the instances on one element, as the player's is. */
const quietLink = (): PlayerLink => ({ carry: null, media: null, report: () => undefined, renewalDue: () => false });

const reading = (heights: readonly number[], choice: QualityReading["choice"] = "auto", playing: number | null = null): QualityReading =>
  ({ heights, choice, playing });

/** Starts an instance on the element and the link given, as a renewal or a new version does, on a fresh fake hls.js. */
function startOn(video: FakeVideo, link: PlayerLink, resume: "start" | "carry"): { readonly fake: Fake; readonly cleanup: (() => void) | undefined } {
  const fake = fakeHls();
  const cleanup = startHlsController({ Hls: resetting(fake.Hls, video), media: video.element, playback: { src: PLAYLIST_SRC, resume }, link });
  return { fake, cleanup };
}

/** The window the element is shown in from now on, as when the learner moves it to another screen. */
const moveTo = (video: FakeVideo, screen: ScreenView): void => {
  video.ownerDocument = { defaultView: screen };
};

describe("the sizes the port offers", () => {
  it("P4: a 1366 x 768 laptop is offered 720p and 360p once the manifest is parsed, with Auto chosen and nothing playing yet", () => {
    const { link, fire } = setup({ screen: LAPTOP_768 });
    expect(portOf(link).read()).toBe(NO_QUALITY);
    fire("MANIFEST_PARSED", LECTURE);
    expect(portOf(link).read()).toEqual(reading([720, 360]));
  });

  // The list counts the screen's real pixels, so a 1080p laptop set to 125% gets 1080p too.
  it("P5: a 1920 x 1080 screen, and the same screen at 125%, are offered 1080p, 720p and 360p", () => {
    const offered = [SCREEN_1080, SCALED_1080].map((screen) => {
      const { link, fire } = setup({ screen });
      fire("MANIFEST_PARSED", LECTURE);
      return portOf(link).read().heights;
    });
    expect(offered).toEqual([[1080, 720, 360], [1080, 720, 360]]);
  });

  it("P7 a: a phone held upright, 1170 x 2532 real pixels, is offered 1080p too", () => {
    const { link, fire } = setup({ screen: PHONE });
    fire("MANIFEST_PARSED", LECTURE);
    expect(portOf(link).read().heights).toEqual([1080, 720, 360]);
  });

  // P1: before the first play only the list of sizes is loaded, so the bar can show its button.
  it("tells the bar the sizes the moment the manifest is parsed, before any play", () => {
    const { link, steps, fire } = setup({ screen: LAPTOP_768 });
    const heard: QualityReading[] = [];
    portOf(link).watch((each) => heard.push(each));
    fire("MANIFEST_PARSED", LECTURE);
    expect([heard, loads(steps)]).toEqual([[reading([720, 360])], []]);
    expect(qualityFacts({ ...heard[0], compact: false })?.text).toBe("Auto");
  });

  // P4's notes: the list is checked again each time the menu opens. The cap on Auto follows the
  // same reading, so the menu and Auto never part: a bigger screen lifts it, a smaller one sets it.
  it("reads the screen again on request: a window moved to a bigger screen adds 1080p and lifts Auto's cap, a smaller one takes both back", () => {
    const { link, steps, video, fire } = setup({ screen: LAPTOP_768 });
    fire("MANIFEST_PARSED", LECTURE);
    moveTo(video, MONITOR_1440);
    const bigger = portOf(link).refresh();
    moveTo(video, LAPTOP_768);
    const smaller = portOf(link).refresh();
    expect([bigger.heights, smaller.heights]).toEqual([[1080, 720, 360], [720, 360]]);
    expect(qualitySteps(steps)).toEqual([["autoLevelCapping", LEVEL_720], ["autoLevelCapping", -1], ["autoLevelCapping", LEVEL_720]]);
  });

  it("offers no size, and so no button, for a video with only one size", () => {
    const offered = [LOWEST_LEVEL_ALONE, EDITOR_LEVELS].map((levels) => {
      const { link, fire } = setup({ screen: SCREEN_1080 });
      fire("MANIFEST_PARSED", parsedWith(levels));
      return portOf(link).read();
    });
    expect(offered.map(({ heights }) => heights)).toEqual([[360], []]);
    expect(offered.map((each) => qualityFacts({ ...each, compact: false }))).toEqual([null, null]);
  });
});

describe("what Auto plays now", () => {
  // P2 and P5: the label says what Auto plays now, from hls.js's level switches.
  it("follows hls.js's level switches, each heard by the bar", () => {
    const { link, fire } = setup({ screen: SCREEN_1080 });
    const heard: Array<number | null> = [];
    portOf(link).watch(({ playing }) => heard.push(playing));
    fire("MANIFEST_PARSED", LECTURE);
    fire("LEVEL_SWITCHED", { level: LEVEL_720 });
    fire("LEVEL_SWITCHED", { level: LEVEL_1080 });
    expect(heard).toEqual([null, 720, 1080]);
    expect(qualityFacts({ ...portOf(link).read(), compact: false })?.name).toBe("Quality: Auto (1080p)");
  });

  it("reads a level switch naming no sized level as nothing playing", () => {
    const { link, fire } = setup({ screen: SCREEN_1080 });
    fire("MANIFEST_PARSED", LECTURE);
    fire("LEVEL_SWITCHED", { level: LEVEL_720 });
    const after = [{ level: 3 }, { level: -1 }, { level: "1" }, {}, null].map((data) => {
      fire("LEVEL_SWITCHED", { level: LEVEL_720 });
      fire("LEVEL_SWITCHED", data);
      return portOf(link).read().playing;
    });
    expect(after).toEqual([null, null, null, null, null]);
  });
});

describe("a pick", () => {
  // nextLevel: the pick plays from the next fragment on without stopping the video (hls-quality.ts).
  it("goes to hls.js's nextLevel as the level of that height, and the bar hears it at once", () => {
    const { link, steps, video, fire } = setup({ screen: LAPTOP_768 });
    fire("MANIFEST_PARSED", LECTURE);
    video.fire("play");
    portOf(link).choose(360);
    expect(stepsOf(steps, "nextLevel")).toEqual([["nextLevel", LEVEL_360]]);
    expect(portOf(link).read()).toEqual(reading([720, 360], 360));
    expect(qualityFacts({ ...portOf(link).read(), compact: false })?.text).toBe("360p");
  });

  // hls.js starts from its manual level, so the first fragment comes in the size picked.
  it("made before the first play goes to hls.js before the first load", () => {
    const { link, steps, video, fire } = setup({ screen: LAPTOP_768 });
    fire("MANIFEST_PARSED", LECTURE);
    portOf(link).choose(720);
    video.fire("play");
    expect(steps.slice(-2)).toEqual([["nextLevel", LEVEL_720], ["startLoad", 0]]);
  });

  // The cap saves data; it is not an access control. A pick the menu offered on a bigger screen
  // still plays after the window has moved to a smaller one.
  it("of a size the screen no longer offers still plays it", () => {
    const { link, steps, video, fire } = setup({ screen: SCREEN_1080 });
    fire("MANIFEST_PARSED", LECTURE);
    moveTo(video, LAPTOP_768);
    portOf(link).choose(1080);
    expect([stepsOf(steps, "nextLevel"), portOf(link).read().choice]).toEqual([[["nextLevel", LEVEL_1080]], 1080]);
  });

  it("of a height the video isn't made in changes nothing", () => {
    const { link, steps, fire } = setup({ screen: SCREEN_1080 });
    fire("MANIFEST_PARSED", LECTURE);
    portOf(link).choose(480);
    expect([stepsOf(steps, "nextLevel"), portOf(link).read().choice]).toEqual([[], "auto"]);
  });

  it("sends the container no report", () => {
    const { link, reports, video, fire } = setup({ screen: SCREEN_1080 });
    fire("MANIFEST_PARSED", LECTURE);
    video.fire("play");
    fire("LEVEL_SWITCHED", { level: LEVEL_720 });
    portOf(link).choose(360);
    portOf(link).refresh();
    portOf(link).choose("auto");
    expect(reports).toEqual([{ kind: "ready" }, { kind: "play" }]);
  });
});

describe("Auto picked again", () => {
  // Auto takes up the cap afresh from the screen it is on now, then hls.js picks by the connection
  // within it from the next fragment on.
  it("on the same screen keeps the screen's cap and gives the choice back to hls.js", () => {
    const { link, steps, fire } = setup({ screen: LAPTOP_768 });
    fire("MANIFEST_PARSED", LECTURE);
    portOf(link).choose(360);
    portOf(link).choose("auto");
    expect(qualitySteps(steps)).toEqual([["autoLevelCapping", LEVEL_720], ["nextLevel", LEVEL_360], ["nextLevel", -1]]);
    expect(portOf(link).read().choice).toBe("auto");
  });

  it("after the window moved to a bigger screen lifts the cap first, then gives the choice back to hls.js", () => {
    const { link, steps, video, fire } = setup({ screen: LAPTOP_768 });
    fire("MANIFEST_PARSED", LECTURE);
    portOf(link).choose(360);
    moveTo(video, MONITOR_1440);
    portOf(link).choose("auto");
    expect(qualitySteps(steps).slice(-2)).toEqual([["autoLevelCapping", -1], ["nextLevel", -1]]);
  });

  // Q2: Auto never goes above what the screen can show, whatever the learner picked before.
  it("after a 1080p pick on a screen that has moved to a 1366 x 768 laptop caps Auto at 720p first", () => {
    const { link, steps, video, fire } = setup({ screen: MONITOR_1440 });
    fire("MANIFEST_PARSED", LECTURE);
    portOf(link).choose(1080);
    moveTo(video, LAPTOP_768);
    portOf(link).choose("auto");
    expect(qualitySteps(steps)).toEqual([["nextLevel", LEVEL_1080], ["autoLevelCapping", LEVEL_720], ["nextLevel", -1]]);
  });
});

// A renewal reloads hls.js: the old instance's cleanup, then a carry instance on the same element
// and link. The pick is put back as the speed is: once the manifest is parsed, before the load.
describe("a pick through the player's renewals", () => {
  it("is kept across a renewal: the next instance puts it back before it loads", () => {
    const video = new FakeVideo("resolve", LAPTOP_768);
    const link = quietLink();
    const first = startOn(video, link, "start");
    emitHls(first.fake, "MANIFEST_PARSED", LECTURE);
    video.fire("play");
    emitHls(first.fake, "LEVEL_SWITCHED", { level: LEVEL_720 });
    portOf(link).choose(360);
    Object.assign(video, { currentTime: 75, paused: false });
    first.cleanup?.();
    const renewed = startOn(video, link, "carry");
    expect(portOf(link).read()).toEqual(reading([720, 360], 360, 720));
    emitHls(renewed.fake, "MANIFEST_PARSED", LECTURE);
    expect(renewed.fake.steps.slice(-3)).toEqual([["autoLevelCapping", LEVEL_720], ["nextLevel", LEVEL_360], ["startLoad", 75]]);
    expect((link.carry as Carry).time).toBe(75);
  });

  // Q5: a size the learner picked goes back to Auto on each new video, as the tutor's replacement
  // brings: start mode, which never uses the old carry either.
  it("goes back to Auto on a new video, the moment its instance starts", () => {
    const video = new FakeVideo("resolve", LAPTOP_768);
    const link = quietLink();
    const first = startOn(video, link, "start");
    emitHls(first.fake, "MANIFEST_PARSED", LECTURE);
    video.fire("play");
    portOf(link).choose(360);
    first.cleanup?.();
    const next = startOn(video, link, "start");
    expect(portOf(link).read()).toBe(NO_QUALITY);
    emitHls(next.fake, "MANIFEST_PARSED", LECTURE);
    video.fire("play");
    expect([qualitySteps(next.fake.steps), loads(next.fake.steps)]).toEqual([[["autoLevelCapping", LEVEL_720]], [["startLoad", 0]]]);
    expect(portOf(link).read()).toEqual(reading([720, 360]));
  });

  // The cleanup unplugs the instance before it destroys hls.js, so no pick reaches a destroyed
  // hls.js; one made between instances waits for the next.
  it("made between instances waits for the next one, and never reaches the old hls.js", () => {
    const video = new FakeVideo("resolve", LAPTOP_768);
    const link = quietLink();
    const first = startOn(video, link, "start");
    emitHls(first.fake, "MANIFEST_PARSED", LECTURE);
    video.fire("play");
    first.cleanup?.();
    portOf(link).choose(360);
    const renewed = startOn(video, link, "carry");
    emitHls(renewed.fake, "MANIFEST_PARSED", LECTURE);
    expect([stepsOf(first.fake.steps, "nextLevel"), stepsOf(renewed.fake.steps, "nextLevel")]).toEqual([[], [["nextLevel", LEVEL_360]]]);
  });

  // The moment between the renewed instance plugging in and its MANIFEST_PARSED, as during a
  // renewal or after Try again: its hls.js has no levels yet, so the hub neither hands it the pick
  // nor reads the screen through it (quality-port.ts's live). The pick waits, the menu keeps its
  // sizes, and the instance puts the pick back once parsed, before it loads.
  it("made, with the menu opened, after the next instance plugs in but before its manifest is parsed, waits for the parse", () => {
    const video = new FakeVideo("resolve", LAPTOP_768);
    const link = quietLink();
    const first = startOn(video, link, "start");
    emitHls(first.fake, "MANIFEST_PARSED", LECTURE);
    video.fire("play");
    first.cleanup?.();
    const renewed = startOn(video, link, "carry");
    portOf(link).choose(360);
    portOf(link).refresh();
    expect(portOf(link).read()).toEqual(reading([720, 360], 360));
    expect(qualitySteps(renewed.fake.steps)).toEqual([]);
    emitHls(renewed.fake, "MANIFEST_PARSED", LECTURE);
    expect(renewed.fake.steps.slice(-3)).toEqual([["autoLevelCapping", LEVEL_720], ["nextLevel", LEVEL_360], ["startLoad", 0]]);
    expect(portOf(link).read()).toEqual(reading([720, 360], 360));
  });
});

describe("what the port tells the bar", () => {
  const TOKEN_PATH = "/api/media/play/eyJ2IjoxfQ.c2lnbmF0dXJl";
  // hls.js's Level objects as hls.js 1.7.4 lists them, with the fields that hold the playback
  // token's path and, once the level is loaded, its segments' URLs. The player reads only the size.
  const LEVELS_WITH_URLS = LECTURE_V1_LEVELS.map(({ width, height }) => ({
    width,
    height,
    bitrate: height * 4_000,
    name: `${height}p`,
    url: [`${TOKEN_PATH}/master_${height}p.m3u8`],
    uri: `${TOKEN_PATH}/master_${height}p.m3u8`,
    attrs: { RESOLUTION: `${width}x${height}`, URI: `master_${height}p.m3u8` },
    details: { url: `${TOKEN_PATH}/master_${height}p.m3u8`, fragments: [{ url: `https://delivery.example.test/hls/master_${height}p_00001.ts` }] },
  })) as readonly HlsLevel[];

  /** Every value in a reading or a fact, down to the leaves, with the key that holds it. */
  const leaves = (value: unknown, key = ""): ReadonlyArray<readonly [key: string, leaf: unknown]> =>
    typeof value === "object" && value !== null
      ? Object.entries(value).flatMap(([inner, nested]) => leaves(nested, inner))
      : [[key, value]];

  // The board's note for the menu: hls.js's Level objects are mapped to sizes inside the
  // controller, before anything reaches React state, props, a report, the DOM or a log.
  it("holds only plain numbers: no Level object, URL or level details reaches the port, what it tells the bar, the bar's facts or the reports", () => {
    const { link, reports, video, fire } = setup({ screen: SCREEN_1080 });
    const heard: QualityReading[] = [];
    portOf(link).watch((each) => heard.push(each));
    fire("MANIFEST_PARSED", parsedWith(LEVELS_WITH_URLS));
    video.fire("play");
    fire("LEVEL_SWITCHED", { level: LEVEL_720 });
    portOf(link).choose(360);
    const refreshed = portOf(link).refresh();
    const shown = [qualityFacts({ ...refreshed, compact: false }), qualityFacts({ ...refreshed, compact: true })];
    const everything = [...heard, refreshed, portOf(link).read(), ...shown, ...reports];
    expect(heard.map(({ heights }) => heights)).toEqual([[1080, 720, 360], [1080, 720, 360], [1080, 720, 360]]);
    const found = everything.flatMap((each) => leaves(each));
    expect(found.filter(([key]) => /^(url|uri|attrs|details|fragments|bitrate)$/.test(key))).toEqual([]);
    expect(found.filter(([, leaf]) => !["number", "string", "boolean"].includes(typeof leaf) && leaf !== null)).toEqual([]);
    expect(found.filter(([, leaf]) => typeof leaf === "string" && /\/|\.m3u8|\.ts\b|http/.test(leaf))).toEqual([]);
    expect(reports).toEqual<PlayerReport[]>([{ kind: "ready" }, { kind: "play" }]);
  });

  it("hands frozen readings, so the bar's state can't change the port's", () => {
    const { link, fire } = setup({ screen: SCREEN_1080 });
    fire("MANIFEST_PARSED", LECTURE);
    const held = portOf(link).read();
    expect([Object.isFrozen(held), Object.isFrozen(held.heights)]).toEqual([true, true]);
  });
});

describe("where there is no port", () => {
  // P7 b: Safari's own player picks the size, so the native controller plugs nothing in, and the
  // bar's port stays empty: no sizes, so no quality button.
  it("Safari's own HLS offers no sizes, so the bar has no quality button", () => {
    const video = new FakeNativeVideo({ answer: "maybe" });
    const link = quietLink();
    startNativeController({ media: video.element, playback: { src: PLAYLIST_SRC, resume: "start" }, link });
    expect(link.quality).toBeUndefined();
    expect(qualityFacts({ ...portOf(link).read(), compact: true })).toBeNull();
  });

  it("startHlsPlayer hands an iPhone below iOS 17.1 to Safari's own HLS, which leaves the link without a port", () => {
    const video = new FakeNativeVideo({ answer: "maybe" });
    const link = quietLink();
    const cleanup = startHlsPlayer(fakeHls({ supported: false }).Hls, video.element, { src: PLAYLIST_SRC, resume: "carry" }, link);
    cleanup?.();
    expect(link.quality).toBeUndefined();
  });

  // Nothing of an instance that never attached may stay on the link (hls-controller.test.ts).
  it("an hls.js that can't play here, or an attach that throws, leaves no port on the link", () => {
    const unsupported = setup({ supported: false, screen: SCREEN_1080 });
    const link = quietLink();
    const fake = fakeHls({ failOn: "attachMedia" });
    expect(() => startHlsController({ Hls: fake.Hls, media: new FakeVideo().element, playback: { src: PLAYLIST_SRC, resume: "start" }, link })).toThrow();
    expect([unsupported.link.quality, link.quality]).toEqual([undefined, undefined]);
  });
});
