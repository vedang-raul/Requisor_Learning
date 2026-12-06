// The recorder holds the session while a take is recording or paused (plan task 3.4): the take
// lives only in the recorder tab's memory, so an hour with no input there, or in the lesson tab,
// must not sign the tutor out mid-take. VideoRecorder's phase changes only on clicks, which a node
// test can't make, so this checks the source, as teleprompter-voice-default.test.ts does. What a
// hold does is session-holds.test.ts's and inactivity-guard.test.ts's.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const RECORDER_FILE = join(__dirname, "..", "..", "src", "components", "tutor", "video-recorder.tsx");
const HOLD_IMPORT = 'import { useSessionHold } from "@/lib/session/session-holds";';
// Two spaces in: at the top of the component's body, so it runs on every render.
const HOLD_CALL = '\n  useSessionHold(phase === "recording" || phase === "paused");\n';

describe("the recorder's session hold", () => {
  it("VideoRecorder holds the session while recording or paused, through one session-holds hook", () => {
    const source = readFileSync(RECORDER_FILE, "utf8");
    expect(source.split("\n").filter((line) => line === HOLD_IMPORT)).toHaveLength(1);
    expect(source.split("useSessionHold(")).toHaveLength(2);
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
});
