// VideoEmbed's no-video placeholder (plan task 4.2.1; decision 24): learners and tutors see the same plain
// words, "Video coming soon" and "This lesson doesn't have a video yet.", and nothing else, so no advice
// on adding a video comes back in other words. renderToStaticMarkup writes ' as &#x27;. The real
// next/dynamic, lucide-react and LessonMarkdown all load in node; only useState has a stand-in, so
// the YouTube cover's error look can render (task 4.2.10a).
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VideoEmbed } from "@/components/lesson/video-embed";

// The YouTube cover's status starts at "loading" and leaves it only in an effect, which a server
// render never runs. This stand-in starts that state at mockPlayerStatus instead; every other state,
// and this one while mockPlayerStatus stays "loading", starts as React's own would.
let mockPlayerStatus = "loading";
jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return { ...actual, useState: (initial: unknown) => actual.useState(initial === "loading" ? mockPlayerStatus : initial) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const render = (youtubeId: string): string =>
  renderToStaticMarkup(createElement(VideoEmbed, { youtubeId, title: "Week 1: Welcome" }));

// Every word a viewer can read: tags dropped, the gaps between them collapsed to one space. The lucide
// icon is paths only, so it adds no words.
const visibleText = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const PLACEHOLDER_WORDS = "Video coming soon This lesson doesn&#x27;t have a video yet.";

describe("VideoEmbed without a video", () => {
  it("shows the plain words for the placeholder id", () => {
    expect(visibleText(render("REPLACE_ME"))).toBe(PLACEHOLDER_WORDS);
  });

  it("shows the same words for a value that is not a YouTube id", () => {
    // Not "not-a-video": any 11 characters from the id alphabet pass as a YouTube id (src/lib/utils.ts),
    // so that value would take the YouTube branch. The spaces keep this one from looking like an id.
    expect(visibleText(render("not a video"))).toBe(PLACEHOLDER_WORDS);
  });

  it("no longer tells anyone to paste a YouTube URL", () => {
    expect(render("REPLACE_ME")).not.toContain("paste a YouTube URL");
  });

  it("leaves a real YouTube id on the YouTube branch", () => {
    const html = render("dQw4w9WgXcQ");
    expect(html).toContain("Loading video…");
    expect(html).toContain("on YouTube");
    expect(html).not.toContain("Video coming soon");
  });
});

const GREY = /\btext-zinc-\d+\b/g;

/** The YouTube branch, its cover's status starting at the given look. */
function renderYouTube(status: "loading" | "error"): string {
  mockPlayerStatus = status;
  try {
    return render("dQw4w9WgXcQ");
  } finally {
    mockPlayerStatus = "loading";
  }
}

/** The cover over the YouTube frame and the markup around it. It holds no div, so the first </div> after it closes it. */
function coverOf(html: string): { readonly classes: readonly string[]; readonly inner: string; readonly around: string } {
  const found = /<div class="([^"]*\binset-0\b[^"]*)">([\s\S]*?)<\/div>/.exec(html);
  expect(found).not.toBeNull();
  const [whole, classes, inner] = found as RegExpExecArray;
  return { classes: classes.split(" "), inner, around: html.replace(whole, "") };
}

describe("VideoEmbed's YouTube cover", () => {
  // Task 4.2.10a. This placeholder is the zinc-950 cover over the YouTube frame while it loads or
  // fails, not the "Video coming soon" box, which sits on the light card. The high-contrast
  // preference darkens muted greys for white pages; inside the marker they stay light
  // (high-contrast-dark-surfaces.test.ts checks the rule). The error look holds the grey line, and
  // the cover's own text-white keeps the other words off the preference's black body colour.
  it("video-embed's placeholder carries the dark-surface marker", () => {
    const looks = (["loading", "error"] as const).map((status) => {
      const cover = coverOf(renderYouTube(status));
      return {
        status,
        marked: cover.classes.includes("on-dark"),
        white: cover.classes.includes("text-white"),
        greysInside: cover.inner.match(GREY) ?? [],
        // A grey on the cover itself or around it is out of the marker's reach.
        greysElsewhere: [...(cover.classes.join(" ").match(GREY) ?? []), ...(cover.around.match(GREY) ?? [])],
      };
    });
    expect(looks).toEqual([
      { status: "loading", marked: true, white: true, greysInside: [], greysElsewhere: [] },
      { status: "error", marked: true, white: true, greysInside: ["text-zinc-400"], greysElsewhere: [] },
    ]);
  });

  it("the no-video box on the light card carries no dark-surface marker", () => {
    expect(render("REPLACE_ME")).not.toContain("on-dark");
  });
});
