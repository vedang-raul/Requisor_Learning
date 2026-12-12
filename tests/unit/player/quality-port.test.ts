// The quality menu's port (the owner's approved mock of 11 Dec, player-controls.html, option B's
// step 2): one hub per player link, which the bar reads and picks through and each hls.js instance
// plugs into while it plays. It holds plain numbers only: the sizes the screen is offered by
// height, the learner's choice, Auto or a height, and the height that plays now. A pick stays until
// Auto is picked again, through the link renewals within a video, and goes back to Auto on each new
// video (Q5); the next instance puts a kept pick back once its manifest is parsed. Here each
// instance is a stand-in source; hls-quality-port.test.ts drives the real controller.
import {
  NO_QUALITY, UNPLUGGED, makeQualityHub, qualityHubOf, qualityPortOf, type QualityChoice, type QualityLink, type QualityReading,
  type QualitySource,
} from "@/lib/player/quality-port";

type FakeSource = {
  readonly source: QualitySource;
  /** Each choice the source applied, in order. */
  readonly applied: readonly QualityChoice[];
  /** How many times the screen was read. */
  readonly fits: () => number;
  /** What the screen offers from now on. */
  readonly offer: (heights: readonly number[]) => void;
};

/** An instance's stand-in: it offers the heights given, and applies Auto or any height its video has (all it offers unless given). */
function fakeSource(heights: readonly number[], videoHas: readonly number[] = heights): FakeSource {
  const applied: QualityChoice[] = [];
  let offered = heights;
  let fits = 0;
  const source: QualitySource = {
    fitScreen: () => {
      fits += 1;
      return offered;
    },
    apply: (choice) => {
      if (choice !== "auto" && !videoHas.includes(choice)) return false;
      applied.push(choice);
      return true;
    },
  };
  return { source, applied, fits: () => fits, offer: (next) => { offered = next; } };
}

/** A hub with a listener that writes down every reading it hears. */
function heardHub() {
  const hub = makeQualityHub();
  const heard: QualityReading[] = [];
  const stop = hub.watch((reading) => heard.push(reading));
  return { hub, heard, stop };
}

const reading = (heights: readonly number[], choice: QualityChoice = "auto", playing: number | null = null): QualityReading =>
  ({ heights, choice, playing });

describe("a new hub", () => {
  it("offers no sizes, has Auto chosen and nothing playing", () => {
    expect(makeQualityHub().read()).toEqual(reading([]));
    expect(makeQualityHub().read()).toBe(NO_QUALITY);
    expect([Object.isFrozen(NO_QUALITY), Object.isFrozen(NO_QUALITY.heights)]).toEqual([true, true]);
  });

  // The link is one object for the player's whole life, so the hub on it outlives each instance.
  it("is made on the link the first time the controller or the bar asks, and is the same one after", () => {
    const link: QualityLink = {};
    const hub = qualityHubOf(link);
    expect(link.quality).toBe(hub);
    expect([qualityHubOf(link), qualityPortOf(link)]).toEqual([hub, hub]);
    expect(qualityPortOf({}).read()).toBe(NO_QUALITY);
  });
});

describe("an instance plugged into the hub", () => {
  it("offers the sizes once its manifest is parsed, then follows what plays, each change heard as a new, frozen reading", () => {
    const { hub, heard } = heardHub();
    const plug = hub.plug(fakeSource([720, 360]).source, "start");
    plug.parsed();
    plug.switched(720);
    plug.switched(360);
    expect(heard).toEqual([reading([720, 360]), reading([720, 360], "auto", 720), reading([720, 360], "auto", 360)]);
    expect(hub.read()).toBe(heard[2]);
    expect(heard.every((each) => Object.isFrozen(each) && Object.isFrozen(each.heights))).toBe(true);
  });

  it("is heard only when something changes", () => {
    const { hub, heard } = heardHub();
    const plug = hub.plug(fakeSource([720, 360]).source, "start");
    plug.parsed();
    plug.parsed();
    plug.switched(720);
    plug.switched(720);
    expect(heard).toHaveLength(2);
  });

  // A pick plays from the next fragment on (hls-quality.ts), and the button shows it at once.
  it("applies a pick through the instance, and is heard at once", () => {
    const { hub, heard } = heardHub();
    const fake = fakeSource([720, 360]);
    hub.plug(fake.source, "start").parsed();
    hub.choose(360);
    hub.choose("auto");
    expect(fake.applied).toEqual([360, "auto"]);
    expect(heard.slice(1).map(({ choice }) => choice)).toEqual([360, "auto"]);
  });

  // Auto picked again while Auto plays would make hls.js switch for nothing.
  it("does nothing for the choice already made", () => {
    const fake = fakeSource([720, 360]);
    const { hub, heard } = heardHub();
    hub.plug(fake.source, "start").parsed();
    hub.choose("auto");
    hub.choose(720);
    hub.choose(720);
    expect(fake.applied).toEqual([720]);
    expect(heard).toHaveLength(2);
  });

  it("keeps the choice when the instance can't play the height picked", () => {
    const fake = fakeSource([720, 360], [360]);
    const { hub } = heardHub();
    hub.plug(fake.source, "start").parsed();
    hub.choose(720);
    expect([fake.applied, hub.read().choice]).toEqual([[], "auto"]);
  });

  // Changed on purpose for the verify of the board's fix: fakeSource's apply refused every one of these
  // itself, so the pin held without the hub's own guard (isChoice). This source takes any value it is
  // handed, as a faulty instance might, so the guard alone stands between a stray value and hls.js.
  it.each<unknown>([0, -360, 720.5, Number.NaN, Number.POSITIVE_INFINITY, "720", null, undefined])("refuses %p as a choice", (choice) => {
    const handed: unknown[] = [];
    const takesAnything: QualitySource = {
      fitScreen: () => [720, 360],
      apply: (picked) => {
        handed.push(picked);
        return true;
      },
    };
    const { hub, heard } = heardHub();
    hub.plug(takesAnything, "start").parsed();
    hub.choose(choice as QualityChoice);
    expect([handed, heard]).toEqual([[], [reading([720, 360])]]);
  });

  // P4's notes: the list is checked again each time the menu opens, so a window moved to a bigger
  // screen adds 1080p.
  it("reads the screen again on request, and answers the new reading", () => {
    const fake = fakeSource([720, 360]);
    const { hub, heard } = heardHub();
    hub.plug(fake.source, "start").parsed();
    fake.offer([1080, 720, 360]);
    expect(hub.refresh()).toEqual(reading([1080, 720, 360]));
    expect([fake.fits(), heard.length]).toEqual([2, 2]);
  });
});

// A renewal reloads hls.js: React runs the old instance's cleanup, which unplugs it, then the new
// instance plugs in, in carry mode.
describe("across instances", () => {
  it("keeps a pick, the sizes and what played through a renewal, and the next instance puts the pick back once its manifest is parsed", () => {
    const { hub, heard } = heardHub();
    const first = fakeSource([720, 360]);
    const firstPlug = hub.plug(first.source, "start");
    firstPlug.parsed();
    firstPlug.switched(720);
    hub.choose(360);
    firstPlug.unplug();
    const second = fakeSource([720, 360]);
    const secondPlug = hub.plug(second.source, "carry");
    expect(hub.read()).toEqual(reading([720, 360], 360, 720));
    secondPlug.parsed();
    expect([second.applied, hub.read()]).toEqual([[360], reading([720, 360], 360, 720)]);
    expect(heard).toHaveLength(3);
  });

  // Q5: a size the learner picked goes back to Auto on each new video.
  it("goes back to Auto, with no sizes and nothing playing, the moment a new video's instance plugs in", () => {
    const { hub, heard } = heardHub();
    const first = hub.plug(fakeSource([720, 360]).source, "start");
    first.parsed();
    first.switched(720);
    hub.choose(360);
    first.unplug();
    const next = fakeSource([1080, 720, 360]);
    const nextPlug = hub.plug(next.source, "start");
    expect(heard.at(-1)).toBe(NO_QUALITY);
    nextPlug.parsed();
    expect([next.applied, hub.read()]).toEqual([[], reading([1080, 720, 360])]);
  });

  it("goes back to Auto when the next instance's video has no level of the height kept", () => {
    const { hub } = heardHub();
    const first = hub.plug(fakeSource([720, 360]).source, "start");
    first.parsed();
    hub.choose(720);
    first.unplug();
    const next = fakeSource([720, 360], [360]);
    hub.plug(next.source, "carry").parsed();
    expect([next.applied, hub.read().choice]).toEqual([[], "auto"]);
  });

  // Between instances, as while a renewal's session is asked for, or behind an error's look.
  it("between instances keeps a pick of a size it offered for the next instance, and refuses any other", () => {
    const { hub } = heardHub();
    const first = hub.plug(fakeSource([720, 360]).source, "start");
    first.parsed();
    first.unplug();
    hub.choose(1080);
    expect(hub.read().choice).toBe("auto");
    hub.choose(360);
    expect(hub.read().choice).toBe(360);
    const next = fakeSource([720, 360]);
    hub.plug(next.source, "carry").parsed();
    expect(next.applied).toEqual([360]);
  });

  // A renewed instance plugs in before its manifest is parsed, and until then its hls.js has no
  // levels to take a pick or to read the screen against: the hub holds the pick for it, answers what
  // it holds, and hands the pick over once the instance is parsed.
  it("after the next instance plugs in but before its manifest is parsed, holds a pick for it and reads no screen through it", () => {
    const { hub } = heardHub();
    const first = hub.plug(fakeSource([720, 360]).source, "start");
    first.parsed();
    first.unplug();
    const next = fakeSource([720, 360]);
    const nextPlug = hub.plug(next.source, "carry");
    hub.choose(360);
    expect(hub.refresh()).toEqual(reading([720, 360], 360));
    expect([next.applied, next.fits()]).toEqual([[], 0]);
    nextPlug.parsed();
    expect([next.applied, next.fits(), hub.read()]).toEqual([[360], 1, reading([720, 360], 360)]);
  });

  it("between instances answers a request to read the screen with what it holds", () => {
    const fake = fakeSource([720, 360]);
    const { hub } = heardHub();
    const plug = hub.plug(fake.source, "start");
    plug.parsed();
    plug.unplug();
    fake.offer([1080, 720, 360]);
    expect(hub.refresh()).toEqual(reading([720, 360]));
    expect(fake.fits()).toBe(1);
  });

  // React runs a replaced instance's cleanup before the next starts, but hls.js may still be
  // finishing an event; whatever an unplugged instance says is dropped.
  it("drops what an unplugged or replaced instance says, and an unplug that isn't the instance plugged in", () => {
    const { hub, heard } = heardHub();
    const old = hub.plug(fakeSource([720, 360]).source, "start");
    old.parsed();
    old.unplug();
    old.unplug();
    old.parsed();
    old.switched(360);
    const replaced = hub.plug(fakeSource([1080, 720, 360]).source, "carry");
    const current = hub.plug(fakeSource([720, 360]).source, "carry");
    replaced.parsed();
    replaced.switched(1080);
    replaced.unplug();
    current.switched(720);
    expect(heard).toEqual([reading([720, 360]), reading([720, 360], "auto", 720)]);
  });
});

// An hls.js instance holds it until it plugs in once attached, so an event before then, which
// hls.js never sends, would reach no hub.
describe("UNPLUGGED", () => {
  it("is a line no hub hears, that changes nothing and can't be changed", () => {
    const { hub, heard } = heardHub();
    UNPLUGGED.parsed();
    UNPLUGGED.switched(720);
    UNPLUGGED.unplug();
    expect([heard, hub.read(), Object.isFrozen(UNPLUGGED)]).toEqual([[], NO_QUALITY, true]);
  });
});

describe("watching the hub", () => {
  it("stops hearing once the cleanup runs", () => {
    const { hub, heard, stop } = heardHub();
    stop();
    hub.plug(fakeSource([720, 360]).source, "start").parsed();
    expect(heard).toEqual([]);
  });

  // A listener's fault is the bar's, and must not stop hls.js's event or the other listeners.
  it("goes on to the other listeners, and to its caller, when a listener throws", () => {
    const hub = makeQualityHub();
    hub.watch(() => {
      throw new Error("the bar broke");
    });
    const heard: QualityReading[] = [];
    hub.watch((each) => heard.push(each));
    const plug = hub.plug(fakeSource([720, 360]).source, "start");
    expect(() => plug.parsed()).not.toThrow();
    expect(heard).toEqual([reading([720, 360])]);
  });
});

describe("an instance that fails", () => {
  const throwing = (part: keyof QualitySource): QualitySource => ({
    ...fakeSource([720, 360]).source,
    [part]: () => {
      throw new Error(`${part} failed`);
    },
  });

  it("keeps the choice it had when applying a pick throws", () => {
    const { hub } = heardHub();
    const plug = hub.plug(throwing("apply"), "start");
    plug.parsed();
    expect(() => hub.choose(720)).not.toThrow();
    expect(hub.read()).toEqual(reading([720, 360]));
  });

  it("keeps the sizes it held when reading the screen throws, and still puts a kept pick back", () => {
    const { hub } = heardHub();
    const first = hub.plug(fakeSource([720, 360]).source, "start");
    first.parsed();
    hub.choose(360);
    first.unplug();
    const next = hub.plug(throwing("fitScreen"), "carry");
    expect(() => next.parsed()).not.toThrow();
    expect(() => hub.refresh()).not.toThrow();
    expect(hub.read()).toEqual(reading([720, 360], 360));
  });

  it("goes back to Auto when putting a kept pick back throws", () => {
    const { hub } = heardHub();
    const first = hub.plug(fakeSource([720, 360]).source, "start");
    first.parsed();
    hub.choose(360);
    first.unplug();
    hub.plug(throwing("apply"), "carry").parsed();
    expect(hub.read().choice).toBe("auto");
  });
});
