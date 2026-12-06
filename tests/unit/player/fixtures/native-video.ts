// The stand-in for the lesson's video element on Safari's own HLS path (plan task 4.3), for
// native-controller.test.ts and start-hls-player.test.ts. Jest runs in node, with no DOM, so it
// extends hls-controller-fixtures.ts's FakeVideo with what the native controller uses: preload,
// crossOrigin, seeking and error, the src attribute, load(), canPlayType and the eight events it
// listens to. Setting src does to these fields what the browser's load algorithm does: it rewinds
// to 0, pauses, sets the speed back to the default and clears seeking and the error. So does
// load(). Removing src doesn't, as in a browser, where only a load() after it lets the old source
// go. A MediaError is its code alone, since node has no MediaError. Builders only: a helper that
// calls Jest's expect stays in a test file.
import { FakeVideo, MEDIA_EVENTS, type PlayResult } from "./hls-controller-fixtures";

/** The element events the native controller listens to. Typed, so tsc rejects a misspelt one. */
export type NativeEvent = "play" | "playing" | "pause" | "seeking" | "timeupdate" | "ended" | "error" | "loadedmetadata";
export const NATIVE_EVENTS: readonly NativeEvent[] = [...MEDIA_EVENTS, "timeupdate", "ended", "error", "loadedmetadata"];

/** One write the stand-in records: preload's new value, or the src attribute's. */
export type Written = readonly [field: "preload" | "src", value: string];

export type NativeVideoSettings = {
  readonly play?: PlayResult;
  /** What canPlayType answers, whatever the type: "" unless given. */
  readonly answer?: string;
  /** Whether setting src throws, as an element that won't take the source might. */
  readonly refuseSrc?: boolean;
};

/**
 * Stands in for the lesson's video element where Safari plays HLS itself. play() acts as
 * FakeVideo's does. It writes down each write to preload and src in order, each type canPlayType
 * is asked about, and the src attribute each load() ran with.
 */
export class FakeNativeVideo extends FakeVideo {
  crossOrigin: string | null = null;
  seeking = false;
  /** The element's MediaError, by its code: 1 aborted, 2 network, 3 decode, 4 source not supported. */
  error: { readonly code: number } | null = null;
  /** The types canPlayType was asked about, in order. */
  readonly asked: string[] = [];
  /** Each write to preload and to the src attribute, in order, so a test sees which came first. */
  readonly written: Written[] = [];
  /** The src attribute each load() ran with, in order: null where there was none. */
  readonly loadedWith: Array<string | null> = [];
  private preloadValue = "";
  private srcAttribute: string | null = null;
  private readonly answer: string;
  private readonly refuseSrc: boolean;

  constructor({ play = "resolve", answer = "", refuseSrc = false }: NativeVideoSettings = {}) {
    super(play);
    this.answer = answer;
    this.refuseSrc = refuseSrc;
  }

  get preload(): string {
    return this.preloadValue;
  }

  set preload(value: string) {
    this.written.push(["preload", value]);
    this.preloadValue = value;
  }

  canPlayType(type: string): string {
    this.asked.push(type);
    return this.answer;
  }

  /** src only: these tests set no other attribute, so a crossorigin or preload attribute throws. */
  setAttribute(name: string, value: string): void {
    if (name !== "src") throw new Error(`these tests set no attribute ${name}`);
    if (this.refuseSrc) throw new Error("the element refused the source");
    this.written.push(["src", value]);
    this.srcAttribute = value;
    this.reset();
  }

  removeAttribute(name: string): void {
    if (name !== "src") throw new Error(`these tests remove no attribute ${name}`);
    this.srcAttribute = null;
  }

  getAttribute(name: string): string | null {
    return name === "src" ? this.srcAttribute : null;
  }

  load(): void {
    this.loadedWith.push(this.srcAttribute);
    this.reset();
  }

  /** What the load algorithm does to the fields here, on top of FakeVideo's rewind, pause and speed. */
  reset(): void {
    super.reset();
    this.seeking = false;
    this.error = null;
  }

  /** Fires one of the eight element events at its listeners, as the browser does. */
  fire(type: NativeEvent): void {
    if (!NATIVE_EVENTS.includes(type)) throw new Error(`these tests fire no element event ${type}`);
    this.listeners.filter(([t]) => t === type).forEach(([, listener]) => listener());
  }
}
