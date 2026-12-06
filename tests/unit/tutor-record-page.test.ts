// The recorder page (plan task 3.6). Its server part reads the residency rule on each request, after
// connection(), and hands the teleprompter's voice default to its client part, which reads the
// lesson's title and session id from the address as before, and the lesson's id (plan task 3.3a). A
// stand-in VideoRecorder records what it is given, so the recorder itself never loads here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { connection } from "next/server";
import RecordPage from "@/app/app/tutor/record/page";
import { VideoRecorder } from "@/components/tutor/video-recorder";

jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), connection: jest.fn() }));

let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({ useSearchParams: () => mockSearch }));

jest.mock("@/components/tutor/video-recorder", () => ({ VideoRecorder: jest.fn(() => null) }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const PAGE_FOLDER = join(__dirname, "..", "..", "src", "app", "app", "tutor", "record");
const SETTINGS = ["MEDIA_PIPELINE", "MEDIA_RESIDENCY"] as const;
const mockedConnection = jest.mocked(connection);
const standIn = jest.mocked(VideoRecorder);

const textOf = (name: string): string => readFileSync(join(PAGE_FOLDER, name), "utf8");

let saved: readonly (readonly [string, string | undefined])[] = [];
beforeEach(() => {
  saved = SETTINGS.map((name) => [name, process.env[name]] as const);
  for (const name of SETTINGS) delete process.env[name];
  mockSearch = new URLSearchParams();
  mockedConnection.mockReset();
  mockedConnection.mockResolvedValue(undefined);
  standIn.mockClear();
});
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** What the page gave the recorder for one request, rendered as the server renders it. */
async function propsForOneRequest(): Promise<Parameters<typeof VideoRecorder>[0]> {
  standIn.mockClear();
  renderToStaticMarkup(await RecordPage());
  expect(standIn).toHaveBeenCalledTimes(1);
  return standIn.mock.calls[0][0];
}

describe("the recorder page", () => {
  it("passes title and rid on as lessonTitle and sessionId, and empty text when they are absent", async () => {
    mockSearch = new URLSearchParams({ rid: "rec-123", title: "Pricing bread" });
    expect(await propsForOneRequest()).toMatchObject({ lessonTitle: "Pricing bread", sessionId: "rec-123" });
    mockSearch = new URLSearchParams();
    expect(await propsForOneRequest()).toMatchObject({ lessonTitle: "", sessionId: "" });
  });

  it("passes lesson on as lessonId, and empty text when it is absent", async () => {
    // The lesson tab's link names the wizard's lesson, for the take to upload into (plan task 3.3a, decision 4).
    mockSearch = new URLSearchParams({ rid: "rec-123", title: "Pricing bread", lesson: "intro-course-1733400000000" });
    expect(await propsForOneRequest()).toMatchObject({ lessonTitle: "Pricing bread", sessionId: "rec-123", lessonId: "intro-course-1733400000000" });
    // A link with none, such as one from an unsaved AI-draft course, gives "": the recorder then says at once that a take
    // can't be added. Never null, and never another parameter's value.
    mockSearch = new URLSearchParams({ rid: "rec-123", title: "Pricing bread", lessonId: "intro-course-1733400000000" });
    expect((await propsForOneRequest()).lessonId).toBe("");
  });

  it("reads the residency after connection(), so each request sees its own setting", async () => {
    // The pipeline comes on only once connection() has resolved, a microtask in, so a page that
    // reads the setting first, doesn't wait for connection() or never calls it sees it off.
    mockedConnection.mockImplementation(async () => {
      await Promise.resolve();
      process.env.MEDIA_PIPELINE = "on";
    });
    const props = await propsForOneRequest();
    expect(mockedConnection).toHaveBeenCalledTimes(1);
    expect(props.voiceFollowByDefault).toBe(false);
  });

  it("starts voice follow on with the pipeline off", async () => {
    process.env.MEDIA_RESIDENCY = "us-only";
    expect((await propsForOneRequest()).voiceFollowByDefault).toBe(true);
  });

  it("starts voice follow on when MEDIA_RESIDENCY is off", async () => {
    process.env.MEDIA_PIPELINE = "on";
    process.env.MEDIA_RESIDENCY = "off";
    expect((await propsForOneRequest()).voiceFollowByDefault).toBe(true);
  });

  // In the browser a setting's name reads as empty text, so a client page would always start voice
  // follow on. The directive leaves no trace in what a module exports, so this reads the files.
  it("is a server component, and its client part doesn't read the setting", () => {
    // No "use client" line anywhere in the page, its first line included.
    expect(textOf("page.tsx")).not.toMatch(/^\s*["']use client["']/m);
    const recorder = textOf("recorder.tsx");
    expect(recorder.split(/\r?\n/, 1)[0]).toBe('"use client";');
    expect(recorder).not.toMatch(/residency/i);
    expect(recorder).not.toContain("MEDIA_");
  });
});
