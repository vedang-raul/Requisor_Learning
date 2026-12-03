// VideoEmbed's no-video placeholder (plan task 4.2.1; decision 24): learners and tutors see the same plain
// words, "Video coming soon" and "This lesson doesn't have a video yet.", and nothing else, so no advice
// on adding a video comes back in other words. renderToStaticMarkup writes ' as &#x27;. The real
// next/dynamic, lucide-react and LessonMarkdown all load in node, so nothing is mocked.
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VideoEmbed } from "@/components/lesson/video-embed";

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
