// The teleprompter's voice follow starts as the recorder page says (plan task 3.6): off under the
// us-only residency rule, on otherwise, and the tutor can switch it with Voice either way. Jest runs
// in node with no DOM, so this renders the real components to HTML as a server would, where effects
// never run; a stubbed window stands in for a browser that can listen. Nothing can be clicked
// either, so the tests check that Voice is offered and enabled; what a click does is left to the
// browser check (task 3.R).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// Changed on purpose for 3.3-L10 (TK's T1): Teleprompter left video-recorder.tsx for recorder-teleprompter.tsx, with no
// re-export.
import { Teleprompter } from "@/components/tutor/recorder-teleprompter";
import { VideoRecorder } from "@/components/tutor/video-recorder";

// The teleprompter uses none of these, and loading them would put about 1,100 untested lines into
// the coverage report.
jest.mock("@/components/tutor/video-edit-studio", () => ({ VideoEditStudio: () => null }));
jest.mock("@/components/tutor/video-editor", () => ({ VideoEditor: () => null }));
jest.mock("@/components/ui/confirm-dialog", () => ({ askConfirm: jest.fn() }));
// The recorder imports the uploads provider, whose module imports the app's store. No test here renders the
// provider, so the store's untested lines stay out of the report too.
jest.mock("@/lib/store", () => ({ useStore: () => ({ state: { user: null }, hydrated: false }) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const RECORDER_FILE = join(__dirname, "..", "..", "src", "components", "tutor", "video-recorder.tsx");
const TELEPROMPTER_FILE = join(__dirname, "..", "..", "src", "components", "tutor", "recorder-teleprompter.tsx");
const SCRIPT = "# Welcome\nToday we look at how a bakery prices its bread.";
const noop = (): void => undefined;

const realWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
/** A browser that can listen: the recorder finds this constructor on window. */
function stubListeningBrowser(): void {
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: { webkitSpeechRecognition: class {} } });
}
afterEach(() => {
  if (realWindow) Object.defineProperty(globalThis, "window", realWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

/** The compact teleprompter over the preview, ready to record, as the server renders it. */
function teleprompter(voiceFollowByDefault: boolean): string {
  const props: Parameters<typeof Teleprompter>[0] = {
    win: {} as Window, script: SCRIPT, phase: "ready", seconds: 0, compact: true, voiceFollowByDefault,
    onStart: noop, onTogglePause: noop, onStop: noop,
  };
  return renderToStaticMarkup(createElement(Teleprompter, props));
}

/** The opening tag of the button named by its aria-label or its text, or undefined. */
function buttonTag(markup: string, name: string): string | undefined {
  const found = (markup.match(/<button\b[^>]*>.*?<\/button>/g) ?? [])
    .find((button) => button.includes(` aria-label="${name}"`) || button.endsWith(`>${name}</button>`));
  return found?.slice(0, found.indexOf(">") + 1);
}

/** Whether Slower and Faster are disabled, or "missing" for one that isn't shown. */
const speedButtons = (markup: string): readonly (boolean | "missing")[] =>
  ["Slower", "Faster"].map((name) => {
    const tag = buttonTag(markup, name);
    return tag === undefined ? "missing" : tag.includes(' disabled=""');
  });

describe("the teleprompter's voice follow", () => {
  it("starts with voice follow off when the page says so, and still offers Voice", () => {
    stubListeningBrowser();
    const markup = teleprompter(false);
    const voice = buttonTag(markup, "Voice");
    expect(voice).toContain('aria-pressed="false"');
    // Off by default, not removed: the tutor can still turn it on. This also finds aria-disabled.
    expect(voice).not.toContain("disabled");
    expect(speedButtons(markup)).toEqual([false, false]);
    // And no new note. The compact bar has no status line, so a status here could only be a note.
    expect(markup).not.toContain('role="status"');
  });

  it("starts with voice follow on when the page allows it, as before", () => {
    stubListeningBrowser();
    const markup = teleprompter(true);
    const voice = buttonTag(markup, "Voice");
    expect(voice).toContain('aria-pressed="true"');
    expect(voice).not.toContain("disabled");
    expect(speedButtons(markup)).toEqual([true, true]);
  });

  it("offers no Voice button where the browser can't listen, with either default", () => {
    const shown = [false, true].map((voiceFollowByDefault) => {
      const markup = teleprompter(voiceFollowByDefault);
      return { voiceFollowByDefault, voice: buttonTag(markup, "Voice"), speed: speedButtons(markup) };
    });
    expect(shown).toEqual([
      { voiceFollowByDefault: false, voice: undefined, speed: [false, false] },
      { voiceFollowByDefault: true, voice: undefined, speed: [false, false] },
    ]);
  });
});

describe("VideoRecorder", () => {
  // The two teleprompters render only once the camera is on, which needs getUserMedia and
  // MediaRecorder, so node can't reach them: the tsc check and the source check below stand in.
  it("the recorder's first screen takes the default and shows no teleprompter yet", () => {
    stubListeningBrowser();
    const props: Parameters<typeof VideoRecorder>[0] = { lessonTitle: "Pricing bread", sessionId: "", lessonId: "", voiceFollowByDefault: false };
    const markup = renderToStaticMarkup(createElement(VideoRecorder, props));
    expect(markup).toContain("Record your lesson");
    expect(buttonTag(markup, "Voice")).toBeUndefined();
  });

  // Types only: Jest compiles each file without type checks, so nothing here can fail under Jest.
  // npx tsc --noEmit -p . is the check, and fails with TS2578 if either prop turns optional.
  it("needs the default from every caller", () => {
    // @ts-expect-error voiceFollowByDefault is required: the page decides, so no teleprompter guesses
    const prompter: Parameters<typeof Teleprompter>[0] = { win: {} as Window, script: SCRIPT, phase: "ready", seconds: 0, onStart: noop, onTogglePause: noop, onStop: noop };
    // @ts-expect-error voiceFollowByDefault is required: the recorder passes the page's default on
    const recorder: Parameters<typeof VideoRecorder>[0] = { lessonTitle: "", sessionId: "", lessonId: "" };
    expect([prompter, recorder]).toHaveLength(2);
  });

  it("passes the page's default to both teleprompters, and never reads the setting itself", () => {
    const source = readFileSync(RECORDER_FILE, "utf8");
    const elements = source.match(/<Teleprompter\b[\s\S]*?\/>/g) ?? [];
    expect(elements).toHaveLength(2);
    expect(elements.filter((element) => !element.includes("voiceFollowByDefault={voiceFollowByDefault}"))).toEqual([]);
    // Extended on purpose for 3.3-L10 (TK's T1): the teleprompter itself moved to recorder-teleprompter.tsx, so neither
    // file may read the setting. The two elements above are still VideoRecorder's, in video-recorder.tsx.
    for (const text of [source, readFileSync(TELEPROMPTER_FILE, "utf8")]) {
      expect(text).not.toMatch(/residency/i);
      expect(text).not.toContain("MEDIA_");
    }
  });
});
