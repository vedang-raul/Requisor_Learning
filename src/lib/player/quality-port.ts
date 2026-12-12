// The quality menu's port (the owner's approved mock of 11 Dec, player-controls.html, option B's
// step 2: P1, P2, P4, P5 and P7, with Q2 and Q5): what the learner's control bar reads and picks
// through, and what each hls.js instance plugs into while it plays. One hub lives on the player's
// link (PlayerLink.quality, hls-controller.ts), made the first time the controller or the bar asks
// for it. The link is the one object both have: hls-player.tsx's one effect hands the controller
// the link and nothing else, in a form player-boundary.test.ts holds, so the controller can hand
// nothing back but its cleanup, and the player hands the bar the very same link. The link outlives
// every hls.js instance, a renewal's and Try again's included, so the bar watches one hub for its
// life, its button doesn't blink out at each renewal, and a pick waits there for the next
// instance, which puts it back once its manifest is parsed, before it loads, as the speed is put
// back. A new video's instance, in start mode, takes the hub back to Auto (Q5); nothing is kept in
// storage. The hub holds plain numbers only: the sizes the screen is offered, by height, the
// choice, Auto or a height, and the height that plays now. hls.js's Level objects, which hold the
// rendition's URLs with the playback token's path, and once loaded the segment URLs, are mapped to
// heights and indexes inside each instance's source (hls-quality.ts), so none reaches the hub,
// React state, props, a report, the DOM or a log. Nothing here touches hls.js, the page or React,
// and nothing logs. It runs in the browser, Safari 15 included: no .at, findLast or Object.hasOwn.

/** The learner's choice: Auto, which hls.js makes by the connection within the screen's cap, or a size, by its height. */
export type QualityChoice = "auto" | number;

/** What the hub says, in plain numbers. Each reading is frozen, and stays the same object until something changes. */
export type QualityReading = {
  /** The sizes the screen is offered, by height, highest first: none until the manifest is parsed, nor where none can be named. */
  readonly heights: readonly number[];
  readonly choice: QualityChoice;
  /** The height hls.js plays now, from its level switches, or null before the first fragment plays. */
  readonly playing: number | null;
};

/** Hears each new reading. */
export type QualityListener = (reading: QualityReading) => void;

/** What the bar holds. */
export interface QualityPort {
  /** The reading now. */
  read(): QualityReading;
  /**
   * Reads the screen again through the instance that plays, so a window moved to another screen gets
   * the sizes it can show (P4's notes), and answers the reading then. Before the instance's manifest
   * is parsed, and between instances, it answers the reading held.
   */
  refresh(): QualityReading;
  /**
   * Picks Auto or a size. The instance that plays applies it, and a height its video isn't made in
   * changes nothing. Before its manifest is parsed, or between instances, a size the hub offers is
   * held for the instance to put back, and any other is refused. Picking what is already chosen does
   * nothing, so Auto picked again never makes hls.js switch for nothing.
   */
  choose(choice: QualityChoice): void;
  /** Hears each new reading until the returned cleanup runs: not the reading now, which read gives. */
  watch(listener: QualityListener): () => void;
}

/** What one hls.js instance lends the hub while it plays, in plain numbers (hlsQualitySource, hls-quality.ts). */
export type QualitySource = {
  /** Reads the screen, caps Auto at it, and answers the heights the screen is offered, highest first. */
  readonly fitScreen: () => readonly number[];
  /** Plays a height from the next fragment on, or gives the choice back to Auto within the screen's cap. False when the video has no level of that height. */
  readonly apply: (choice: QualityChoice) => boolean;
};

/** One instance's line to the hub, from its plug to its unplug. What it says after that, or once another instance has plugged in, is dropped. */
export type QualityPlug = {
  /** The manifest is parsed: the screen is offered its sizes, and a pick kept for this video goes back before the instance loads. */
  readonly parsed: () => void;
  /** hls.js plays a level of the height given now, or of none that can be named (null). */
  readonly switched: (height: number | null) => void;
  /** The instance stops: the hub holds its reading for the next instance. */
  readonly unplug: () => void;
};

/** The hub on the link: the bar's port, and where each hls.js instance plugs in. */
export interface QualityHub extends QualityPort {
  /**
   * An instance has attached. In start mode, a new video, the hub goes back to Auto, with no sizes
   * and nothing playing (Q5). In carry mode, a renewal or Try again's remount of the same video, it
   * holds what it says until the instance's manifest is parsed and its first fragment plays.
   */
  plug(source: QualitySource, resume: "start" | "carry"): QualityPlug;
}

/** Where the hub lives: the player's link. */
export type QualityLink = { quality?: QualityHub };

/** Whether a value names a size: a whole number of lines above 0, as hls.js reads RESOLUTION's height. */
export const isHeight = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

const isChoice = (value: unknown): value is QualityChoice => value === "auto" || isHeight(value);

/** No sizes, Auto, nothing playing: a new hub's reading, and a new video's. */
export const NO_QUALITY: QualityReading = Object.freeze({ heights: Object.freeze([]), choice: "auto", playing: null });

const ignore = (): void => undefined;

/** A line no hub hears: what an hls.js instance holds until it plugs in once attached. */
export const UNPLUGGED: QualityPlug = Object.freeze({ parsed: ignore, switched: ignore, unplug: ignore });

const sameHeights = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((height, index) => height === b[index]);

const sameReading = (a: QualityReading, b: QualityReading): boolean =>
  a.choice === b.choice && a.playing === b.playing && sameHeights(a.heights, b.heights);

/** A frozen reading of its own, whose heights are only sizes, so no source can put anything else in front of the bar. */
const frozen = ({ heights, choice, playing }: QualityReading): QualityReading =>
  Object.freeze({ heights: Object.freeze(heights.filter(isHeight)), choice, playing });

/** What the call answers, or the fallback when it throws: an instance's fault leaves the hub as it was. */
function attempt<T>(call: () => T, fallback: T): T {
  try {
    return call();
  } catch {
    return fallback;
  }
}

/** The instance plugged in, and whether its manifest is parsed, before which its source has no levels to read or apply. */
type Plugged = { readonly line: QualityPlug; readonly source: QualitySource; readonly parsed: boolean };

/** A hub with no instance plugged in, reading NO_QUALITY. */
export function makeQualityHub(): QualityHub {
  let reading = NO_QUALITY;
  let current: Plugged | null = null;
  const listeners = new Set<QualityListener>();

  const set = (next: QualityReading): void => {
    if (sameReading(next, reading)) return;
    reading = next;
    Array.from(listeners).forEach((listener) => {
      try {
        listener(next);
      } catch {
        // Dropped on purpose: a listener's fault is the bar's, and hls.js's event and the other listeners go on.
      }
    });
  };
  const change = (changes: Partial<QualityReading>): void => set(frozen({ ...reading, ...changes }));
  /** The source that can take a pick or read the screen now: the instance plugged in, once its manifest is parsed. */
  const live = (): QualitySource | null => (current !== null && current.parsed ? current.source : null);

  const plug = (source: QualitySource, resume: "start" | "carry"): QualityPlug => {
    const line: QualityPlug = {
      parsed: () => {
        if (current?.line !== line) return;
        current = { line, source, parsed: true };
        const heights = attempt(() => source.fitScreen(), reading.heights);
        const kept = reading.choice;
        change({ heights, choice: kept === "auto" || attempt(() => source.apply(kept), false) ? kept : "auto" });
      },
      switched: (height) => {
        if (current?.line === line) change({ playing: isHeight(height) ? height : null });
      },
      unplug: () => {
        if (current?.line === line) current = null;
      },
    };
    current = { line, source, parsed: false };
    if (resume === "start") set(NO_QUALITY);
    return line;
  };

  return {
    read: () => reading,
    refresh: () => {
      const source = live();
      if (source !== null) change({ heights: attempt(() => source.fitScreen(), reading.heights) });
      return reading;
    },
    choose: (choice) => {
      if (!isChoice(choice) || choice === reading.choice) return;
      const source = live();
      const taken = source === null ? choice === "auto" || reading.heights.includes(choice) : attempt(() => source.apply(choice), false);
      if (taken) change({ choice });
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    plug,
  };
}

/** The hub on the link, made there the first time the controller or the bar asks for it, and the same one for the link's life. */
export function qualityHubOf(link: QualityLink): QualityHub {
  if (link.quality === undefined) link.quality = makeQualityHub();
  return link.quality;
}

/** The hub on the link as the bar reaches it: its port alone. */
export const qualityPortOf = (link: QualityLink): QualityPort => qualityHubOf(link);
