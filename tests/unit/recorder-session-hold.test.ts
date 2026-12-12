// The recorder holds the session while a take is recording or paused, and from Stop until the
// take is uploaded (plan tasks 3.4 and 3.4-L3, and 3.R's F1): the take lives only in the recorder
// tab's memory, so an hour with no input there, or in the lesson tab, must not sign the tutor out
// mid-take. Without the stopped take's hold, the lesson tab's hour would end the session about an
// hour after Stop, and that sign-out unmounts the recorder without asking, so the take would be
// gone. Each hold has a limit, counted from the last input: the long one while recording, an hour
// while paused or while a stopped take isn't uploaded (takeAtRisk, which needs lecture video on).
// The recorder's floating window is another window, whose presses the tab's own listeners never
// hear, so openPrompter hands the window it opens to the holds module to watch. VideoRecorder's
// phase changes only on clicks, node has no MediaRecorder to stop a take, and the floating window
// opens only from a click, which a node test can't make, so this checks the source, as
// teleprompter-voice-default.test.ts does. What a hold, its limit and a reported input do is
// session-holds.test.ts's, inactivity-limits.test.ts's and inactivity-guard.test.ts's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { functionNamed, parse } from "./fixtures/page-ast";

const RECORDER_FILE = join(__dirname, "..", "..", "src", "components", "tutor", "video-recorder.tsx");
const LIMITS_IMPORT = 'import { LONG_HOLD_MS, PAUSED_HOLD_MS } from "@/lib/session/inactivity";';
const HOLDS_IMPORT = 'import { useSessionHold, watchSessionInput } from "@/lib/session/session-holds";';
// Two spaces in: at the top of the component's body, so it runs on every render.
const HOLD_CALL = '\n  useSessionHold(phase === "recording" ? LONG_HOLD_MS : phase === "paused" || atRisk ? PAUSED_HOLD_MS : null);\n';
// Where VideoRecorder works out whether a stopped take isn't uploaded. The hold reads it, so
// the call comes after it: above it, atRisk would be read before it is set, which throws on
// every render.
const AT_RISK = "const atRisk = takeAtRisk(";
// Four spaces in and on a line of its own: a statement of openPrompter's own body. Commented out,
// behind a condition on its line or written inside another statement, it is not this text.
const WATCH_CALL = "\n    watchSessionInput(win);\n";

/** How many times the piece is written in the text. */
const timesIn = (text: string, piece: string): number => text.split(piece).length - 1;

describe("the recorder's session hold", () => {
  it("VideoRecorder holds the session while recording, paused, or holding a stopped take that isn't uploaded, each for its own limit, through one session-holds hook", () => {
    const source = readFileSync(RECORDER_FILE, "utf8");
    const lines = source.split("\n");
    expect(lines.filter((line) => line === LIMITS_IMPORT)).toHaveLength(1);
    expect(lines.filter((line) => line === HOLDS_IMPORT)).toHaveLength(1);
    expect(timesIn(source, "useSessionHold(")).toBe(1);
    expect(timesIn(source, AT_RISK)).toBe(1);
    const recorder = source.indexOf("export function VideoRecorder(");
    // Changed on purpose for 3.3-L10 (TK's T1): the far bound was RecordStudio's start, the next component in this
    // file. RecordStudio moved to record-studio.tsx, so the bound is VideoRecorder's own end, read from the parsed
    // file: a call past it runs in none of VideoRecorder's renders.
    const parsed = parse(RECORDER_FILE, source);
    const recorderEnd = functionNamed(parsed, parsed, "VideoRecorder").getEnd();
    expect(recorder).toBeGreaterThan(-1);
    expect(recorderEnd).toBeGreaterThan(recorder);
    const atRisk = source.indexOf(AT_RISK);
    const call = source.indexOf(HOLD_CALL);
    const where =
      call < 0 ? "missing"
        : call < recorder ? "before VideoRecorder"
          : call > recorderEnd ? "after VideoRecorder"
            : call < atRisk ? "in VideoRecorder, before atRisk"
              : "in VideoRecorder, after atRisk";
    expect(where).toBe("in VideoRecorder, after atRisk");
    // Straight after atRisk's statement, which ends at its first "});": only comment lines stand
    // between it and the call, so no return, condition or block comment before the call can switch
    // the hold off, and the hold stays above the leave warning's effect and VideoRecorder's return.
    const atRiskEnd = source.indexOf("});", atRisk) + "});".length;
    expect(atRiskEnd).toBeLessThan(call);
    const between = source.slice(atRiskEnd, call).split("\n").filter((line) => line !== "");
    expect(between.filter((line) => !line.startsWith("  // "))).toEqual([]);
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
