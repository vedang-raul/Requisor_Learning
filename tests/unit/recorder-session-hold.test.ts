// The recorder holds the session while a take is recording or paused (plan tasks 3.4 and 3.4-L3):
// the take lives only in the recorder tab's memory, so an hour with no input there, or in the
// lesson tab, must not sign the tutor out mid-take. Each hold has a limit, counted from the last
// input: the long one while recording, an hour while paused. The recorder's floating window is
// another window, whose presses the tab's own listeners never hear, so openPrompter hands the
// window it opens to the holds module to watch. VideoRecorder's phase changes only on clicks, and
// the floating window opens only from one, which a node test can't make, so this checks the
// source, as teleprompter-voice-default.test.ts does. What a hold, its limit and a reported input
// do is session-holds.test.ts's, inactivity-limits.test.ts's and inactivity-guard.test.ts's.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const RECORDER_FILE = join(__dirname, "..", "..", "src", "components", "tutor", "video-recorder.tsx");
const LIMITS_IMPORT = 'import { LONG_HOLD_MS, PAUSED_HOLD_MS } from "@/lib/session/inactivity";';
const HOLDS_IMPORT = 'import { useSessionHold, watchSessionInput } from "@/lib/session/session-holds";';
// Two spaces in: at the top of the component's body, so it runs on every render.
const HOLD_CALL = '\n  useSessionHold(phase === "recording" ? LONG_HOLD_MS : phase === "paused" ? PAUSED_HOLD_MS : null);\n';
// Four spaces in and on a line of its own: a statement of openPrompter's own body. Commented out,
// behind a condition on its line or written inside another statement, it is not this text.
const WATCH_CALL = "\n    watchSessionInput(win);\n";

/** How many times the piece is written in the text. */
const timesIn = (text: string, piece: string): number => text.split(piece).length - 1;

describe("the recorder's session hold", () => {
  it("VideoRecorder holds the session while recording or paused, each for its own limit, through one session-holds hook", () => {
    const source = readFileSync(RECORDER_FILE, "utf8");
    const lines = source.split("\n");
    expect(lines.filter((line) => line === LIMITS_IMPORT)).toHaveLength(1);
    expect(lines.filter((line) => line === HOLDS_IMPORT)).toHaveLength(1);
    expect(timesIn(source, "useSessionHold(")).toBe(1);
    const recorder = source.indexOf("export function VideoRecorder(");
    const studio = source.indexOf("export function RecordStudio(");
    expect(recorder).toBeGreaterThan(-1);
    expect(studio).toBeGreaterThan(recorder);
    const call = source.indexOf(HOLD_CALL);
    const where =
      call < 0 ? "missing"
        : call < recorder ? "before VideoRecorder"
          : call > studio ? "in RecordStudio or after it"
            : "in VideoRecorder";
    expect(where).toBe("in VideoRecorder");
  });

  // Each anchor is written once in the file, so its place is the place. The watch comes after the
  // pagehide listener, where the window is known to be open, and before the window is rendered
  // into.
  it("the floating window's presses count as input: openPrompter watches the window it opens, once", () => {
    const source = readFileSync(RECORDER_FILE, "utf8");
    const anchors = ["async function openPrompter() {", 'win.addEventListener("pagehide"', WATCH_CALL, "setPrompter(win);", "function closePrompter() {"];
    expect(anchors.map((anchor) => timesIn(source, anchor))).toEqual([1, 1, 1, 1, 1]);
    // The import names it without a bracket, so this one call is the only one.
    expect(timesIn(source, "watchSessionInput(")).toBe(1);
    const places = anchors.map((anchor) => source.indexOf(anchor));
    expect(places).toEqual([...places].sort((a, b) => a - b));
    // Straight after the pagehide listener: only comment lines stand between that line and the
    // call, so no return, condition or block comment on a line before it can switch it off.
    const [, pagehide, watch] = places;
    const between = source.slice(source.indexOf("\n", pagehide), watch).split("\n").filter((line) => line !== "");
    expect(between.filter((line) => !line.startsWith("    // "))).toEqual([]);
  });
});
