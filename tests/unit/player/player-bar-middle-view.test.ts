// The learner's control bar's middle look (board row FBQ-MID: the owner's approved mock of 11 Dec,
// od-mocks-fbqmid-1211, M1, approved with every default): P2's row without picture in picture (Q1),
// with Mute, the volume slider and the clock in the row, the quality button reading just "Auto", or
// the size picked, "720p", named "Quality: 720p" (Q3), its menu still saying what Auto plays and
// opening 26 px above its button, as on the wide bar, and the bar 64 px high, as the wide one. M1 a
// plays on Auto in a 1280 x 720 laptop window, a 1920 x 1080 screen at 150%, so 1080p is offered (P5's
// note); b has 720p picked; c has the quality menu open. Each bar is drawn from the real state through
// barFacts, told the look as the container reads it from the player's width (bar-width.ts), and
// playerBox draws it to markup, as a server would. The drawing and the focus rule agree on which
// controls each look takes away (lookDraws, controlsLeaving, noteLook).
import { barHeight, barRoom } from "@/components/lesson/player-bar/bar-room";
import { controlsLeaving, lookDraws, type BarLook, type LookControl } from "@/lib/player/bar-width";
import { offeredHeights } from "@/lib/player/hls-quality";
import { screenPixels } from "@/lib/player/playback-choices";
import {
  attr, barButtonsIn, barClassesIn, barControlsIn, classesOf, controlNamed, hasPhoneTimes, markupOf, menuClassesIn, menuItemsIn, played, quality, textOf,
} from "./fixtures/bar-drawing";
import { LECTURE_V1_LEVELS } from "./fixtures/lecture-renditions";

/** M1's laptop: a 1280 x 720 window on a 1920 x 1080 screen at 150%, whose real pixels lecture-v1's ladder is offered by. */
const M1_SIZES = offeredHeights(LECTURE_V1_LEVELS, screenPixels({ screen: { width: 1280, height: 720 }, devicePixelRatio: 1.5 }));
const ON_AUTO = quality(M1_SIZES, "auto", 720);
const OPEN_QUALITY = { type: "menu", menu: "quality" } as const;
const MIDDLE = { look: "middle" } as const;

describe("M1 a: the middle bar, playing on Auto", () => {
  const html = markupOf(played(ON_AUTO), MIDDLE);

  it("is offered 1080p, 720p and 360p on this laptop, as M1 c's menu lists them", () => {
    expect(M1_SIZES).toEqual([1080, 720, 360]);
  });

  it("draws P2's row without picture in picture: Mute and the volume slider stay, and the quality button reads just Auto", () => {
    expect(barControlsIn(html)).toEqual([
      "Video position", "Pause", "Back 10 seconds", "Forward 10 seconds", "Mute", "Volume", "Captions", "Speed: 1x", "Quality: Auto", "Full screen",
    ]);
    // The browser offers picture in picture here (the state's), so the middle look alone leaves it out.
    expect(markupOf(played(ON_AUTO), { look: "wide" })).toContain('aria-label="Picture in picture"');
    expect(html).not.toContain("Picture in picture");
  });

  it("keeps the clock in the row, after the volume, with no times under the seek bar", () => {
    expect(textOf(html)).toBe("10 10 3:12 / 41:05 1x Auto");
    expect(hasPhoneTimes(html)).toBe(false);
    expect(html.indexOf("3:12 / 41:05")).toBeGreaterThan(html.indexOf('aria-label="Volume"'));
    expect(html.indexOf("3:12 / 41:05")).toBeLessThan(html.indexOf('aria-label="Captions"'));
  });

  it("names the quality button Quality: Auto, closed, with the label button's look", () => {
    const button = controlNamed(html, "Quality: Auto");
    expect([textOf(button?.inner ?? ""), attr(button?.attrs ?? "", "aria-haspopup"), attr(button?.attrs ?? "", "aria-expanded")]).toEqual(["Auto", "menu", "false"]);
    expect(classesOf(button?.attrs ?? "")).toEqual(expect.arrayContaining(["h-9", "min-w-9", "px-2", "text-[13px]", "font-semibold"]));
    expect(classesOf(button?.attrs ?? "")).not.toContain("bg-white/[.16]");
  });

  it("is 64 px high, as the wide bar, in the room the frame keeps for it", () => {
    expect(barClassesIn(html)).toContain(barHeight("middle", false));
    expect([barHeight("middle", false), barRoom("middle", false)]).toEqual(["h-16", "pb-16"]);
    expect(barClassesIn(html).filter((cls) => cls.startsWith("h-"))).toEqual(["h-16"]);
  });

  it("is drawn on the bar's own black with white marks, no brand hex", () => {
    expect(barClassesIn(html)).toEqual(expect.arrayContaining(["bg-zinc-950", "text-white", "on-dark"]));
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
  });
});

describe("M1 b: a size picked", () => {
  it("shows on the button, 720p, named Quality: 720p, as on the wide bar", () => {
    const html = markupOf(played(quality(M1_SIZES, 720, 720)), MIDDLE);
    expect(textOf(controlNamed(html, "Quality: 720p")?.inner ?? "")).toBe("720p");
    expect(barButtonsIn(html).slice(-3)).toEqual(["Speed: 1x", "Quality: 720p", "Full screen"]);
    expect(markupOf(played(quality(M1_SIZES, 720, 720)), { look: "wide" })).toContain('aria-label="Quality: 720p"');
  });

  it("picking Auto again shows just Auto once more", () => {
    const html = markupOf(played(quality(M1_SIZES, 720, 720), ON_AUTO), MIDDLE);
    expect(textOf(controlNamed(html, "Quality: Auto")?.inner ?? "")).toBe("Auto");
    expect(html).not.toContain("Quality: 720p");
  });
});

describe("M1 c: the quality menu open, on Auto", () => {
  const html = markupOf(played(ON_AUTO, OPEN_QUALITY), MIDDLE);

  it("its button reads Auto, says its menu is open, and looks open", () => {
    const button = controlNamed(html, "Quality: Auto");
    expect([textOf(button?.inner ?? ""), attr(button?.attrs ?? "", "aria-expanded")]).toEqual(["Auto", "true"]);
    expect(classesOf(button?.attrs ?? "")).toContain("bg-white/[.16]");
  });

  it("still says what Auto plays: Auto (720p) ticked and checked, then 1080p, 720p and 360p, under the heading Quality", () => {
    expect(html).toMatch(/<div role="menu" aria-label="Quality" class="[^"]*"><p aria-hidden="true" class="[^"]*">Quality<\/p>/);
    expect(menuItemsIn(html).map(({ name, attrs }) => [name, attr(attrs, "aria-checked")])).toEqual([
      ["Auto (720p)", "true"], ["1080p", "false"], ["720p", "false"], ["360p", "false"],
    ]);
    expect(menuItemsIn(html).map(({ inner }) => inner.includes("<svg"))).toEqual([true, false, false, false]);
  });

  it("opens 26 px above its button, at its right, with the wide bar's rows, as on the wide bar", () => {
    expect(menuClassesIn(html)).toEqual(expect.arrayContaining(["absolute", "right-0", "bottom-[calc(100%+26px)]"]));
    expect(menuClassesIn(html)).not.toContain("bottom-full");
    expect(menuItemsIn(html).every(({ attrs }) => classesOf(attrs).includes("py-1.5") && !classesOf(attrs).includes("py-1"))).toBe(true);
  });
});

// M1's notes: unchanged, against the wide bar, are the speed and captions menus, the keys and the height.
describe("the middle bar's other menus", () => {
  /** The open menu, as drawn: its heading and items, and no div inside it, so it ends at the first close. */
  const menuIn = (html: string): string => /<div role="menu"[^>]*>[\s\S]*?<\/div>/.exec(html)?.[0] ?? "";

  it("opens the speed and captions menus as the wide bar does", () => {
    for (const menu of ["speed", "captions"] as const) {
      const [middle, wide] = (["middle", "wide"] as const).map((look) => markupOf(played(ON_AUTO, { type: "menu", menu }), { look }));
      expect(menuIn(middle)).not.toBe("");
      expect(menuIn(middle)).toBe(menuIn(wide));
      expect(menuClassesIn(middle)).toContain("bottom-[calc(100%+26px)]");
    }
  });
});

// "Also, unless you say otherwise": in full screen the look follows the screen's width, with 1.25 rem
// more for the bar's wider sides: a 360 x 640 phone held sideways gets the middle bar there (588 px from).
describe("the middle bar in full screen", () => {
  const html = markupOf(played(ON_AUTO), { look: "middle", fullScreen: true });

  it("is the same row over the picture, with Exit full screen, and no fixed height", () => {
    expect(barButtonsIn(html)).toEqual(["Pause", "Back 10 seconds", "Forward 10 seconds", "Mute", "Captions", "Speed: 1x", "Quality: Auto", "Exit full screen"]);
    expect(textOf(html)).toBe("10 10 3:12 / 41:05 1x Auto");
    expect(barClassesIn(html)).toEqual(expect.arrayContaining(["bottom-0", "px-5", "pt-11"]));
    expect(barClassesIn(html).filter((cls) => cls.startsWith("h-"))).toEqual([]);
  });
});

// D16: a look that takes a control away while it holds the keyboard's focus drops the focus to the
// page, and noteLook moves it to the video for exactly the controls controlsLeaving names. So each
// look must draw what lookDraws says, and a change of look take away no other control.
describe("the drawing and the focus rule agree", () => {
  const LOOKS: readonly BarLook[] = ["wide", "middle", "phone"];
  const NAMES: Readonly<Record<LookControl, string>> = { mute: "Mute", volume: "Volume", pictureInPicture: "Picture in picture" };
  const CONTROLS = Object.keys(NAMES) as LookControl[];
  /** Each focusable control a look draws, by what it is: the speed and quality buttons whatever they read. */
  const controlsOf = (look: BarLook): readonly string[] => barControlsIn(markupOf(played(ON_AUTO), { look })).map((name) => name.replace(/^(Speed|Quality): .*$/, "$1"));

  it("draws Mute, the volume and picture in picture where lookDraws says, and nowhere else", () => {
    const drawn = LOOKS.map((look) => CONTROLS.map((control) => controlsOf(look).includes(NAMES[control])));
    expect(drawn).toEqual(LOOKS.map((look) => CONTROLS.map((control) => lookDraws(look, control))));
  });

  it("takes away, at each change of look, exactly the controls controlsLeaving names, in the row's order", () => {
    const gone = LOOKS.flatMap((from) => LOOKS.map((to) => controlsOf(from).filter((name) => !controlsOf(to).includes(name))));
    expect(gone).toEqual(LOOKS.flatMap((from) => LOOKS.map((to) => controlsLeaving(from, to).map((control) => NAMES[control]))));
  });
});
