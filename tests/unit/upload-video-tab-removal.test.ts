// U5's Remove, and the card that stands in for U5 once Remove is chosen, until the save (plan task 3.2d4a; the
// approved 3.2d4 mock, frames 1 to 3). Jest renders the Upload video tab to static markup in node; the handlers are
// read from the element tree the tab returns, through a component that calls it, so its hooks run. The words are
// written out as the mock writes them, never read from the module that holds them. The helpers are
// upload-video-tab.test.ts's own, copied so this file stands alone.
import { Trash2, Undo2 } from "lucide-react";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UploadVideoTab, type UploadVideoTabProps } from "@/components/tutor/upload-video-tab";
import type { UploadEntry } from "@/lib/uploads/types";
import type { UploadTabFrame } from "@/lib/uploads/upload-tab-frame";
import { KEPT_FRAME } from "@/lib/uploads/upload-words";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const LIMITS = Object.freeze({ maxUploadBytes: 16 * GIB, maxDurationSeconds: 1800 });
const UPLOAD: UploadEntry = {
  assetId: "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607", lessonId: "intro-course-lesson-1", fileName: "week-3-supply-chains.mp4",
  sizeBytes: 1400 * MIB, source: "file", state: "sending", uploadedBytes: 644 * MIB, startBytes: 0, failure: null, done: [], startedAt: T,
  uploadedAt: null,
};
const CHOOSE: UploadTabFrame = { kind: "choose", waiting: false, openUploads: null };
/** U5 for the mock's file: 42 minutes 18 seconds. */
const READY: UploadTabFrame = {
  kind: "ready", assetId: UPLOAD.assetId, fileName: "week-3-supply-chains.mp4", durationMs: 2_538_000, canEdit: true, done: null,
};
/** The card's lines on a published lesson learners can watch, as the mock writes them (mock:495-497). */
const LINES = ["The video is removed when you save.", "Until then, learners still see it.", "To save, add another video or move the lesson to drafts."];

function propsWith(over: Partial<UploadVideoTabProps> = {}): UploadVideoTabProps {
  return {
    frame: CHOOSE, limits: LIMITS, now: T + 205_000, draftMade: false, lessonPublished: false, keeps: null, captions: null, seconds: 2538,
    versionLimit: null, onTryVersionAgain: jest.fn(),
    onFile: jest.fn(), onRetry: jest.fn(), onReload: jest.fn(), onRetryUpload: jest.fn(), onCancelUpload: jest.fn(), onDismiss: jest.fn(),
    discarding: false, removing: null, onRemoveVideo: jest.fn(), onKeepVideo: jest.fn(), askReplace: jest.fn(async () => true),
    onReplaceFile: jest.fn(), onReplaceOther: jest.fn(), onKeepOther: jest.fn(), onTryAgain: jest.fn(), onRemove: jest.fn(), busy: false, ...over,
  };
}

const markupOf = (props: UploadVideoTabProps): string => renderToStaticMarkup(createElement(UploadVideoTab, props));
/** The markup's text, tags left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

/** The element tree the tab returns, with its own handlers; the components inside it aren't expanded. */
function treeOf(props: UploadVideoTabProps): ReactElement {
  const tree: ReactElement[] = [];
  function Capture() {
    tree.push(UploadVideoTab(props) as ReactElement);
    return null;
  }
  renderToStaticMarkup(createElement(Capture));
  return tree[0];
}

/** Every element in the tree, the root included, in order. */
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  const { children } = node.props as { readonly children?: ReactNode };
  return [node, ...elementsOf(children)];
}

type Props = Readonly<Record<string, unknown>>;
const propsOf = (element: ReactElement): Props => element.props as Props;
/** The text an element holds directly or through its children. */
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const buttonNamed = (tree: ReactElement, name: string): ReactElement => {
  const found = elementsOf(tree).filter((element) => typeof propsOf(element).onClick === "function" && textIn(element).includes(name));
  if (found.length !== 1) throw new Error(`${found.length} buttons named ${name}`);
  return found[0];
};
const inputsIn = (tree: ReactElement): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === "input");

/** Everything in the tree that takes a click. */
const clickable = (tree: ReactElement): readonly ReactElement[] => elementsOf(tree).filter((element) => typeof propsOf(element).onClick === "function");
/** A click as the browser hands it over, with its event. */
const click = (button: ReactElement): void => (propsOf(button).onClick as (event: unknown) => void)({ type: "click" });
const holds = (element: ReactElement, icon: unknown): boolean => elementsOf(element).some((inside) => inside.type === icon);
const classesOf = (element: ReactElement): readonly string[] => String(propsOf(element).className ?? "").split(" ");
/** The amber note: the elements read out as a status. */
const notesIn = (tree: ReactElement): readonly ReactElement[] => elementsOf(tree).filter((element) => propsOf(element).role === "status");
/** An element's own child elements, in order. */
function childrenOf(element: ReactElement): readonly ReactElement[] {
  const { children } = element.props as { readonly children?: ReactNode };
  const list: readonly ReactNode[] = Array.isArray(children) ? children : [children];
  return list.filter((child): child is ReactElement => isValidElement(child));
}
/** The ready video's file block, in U5 or on the card: the classes of its box, row, thumbnail (with its icon and badge), column, and name and length lines. */
function fileBlockOf(props: UploadVideoTabProps) {
  // The tree is the hidden picker, then the frame's box.
  const [, box] = childrenOf(treeOf(props));
  const [row] = childrenOf(box);
  const [thumb, column] = childrenOf(row);
  const [play, badge] = childrenOf(thumb);
  const lines = (text: string) => elementsOf(column).filter((element) => element.type === "p" && textIn(element) === text).map((line) => propsOf(line).className);
  return {
    box: propsOf(box).className, row: propsOf(row).className, thumb: propsOf(thumb).className, play: propsOf(play).className, badge: propsOf(badge).className,
    column: propsOf(column).className, nameLine: lines("week-3-supply-chains.mp4"), lengthLine: lines("42:18"),
  };
}

describe("removing a lesson's uploaded video on the Upload video tab", () => {
  it("U5 offers Remove after Replace video, and it waits as Replace video does", () => {
    expect(textOf(markupOf(propsWith({ frame: READY }))))
      .toBe("42:18 week-3-supply-chains.mp4 Ready 42:18 Replace video Remove Learners can watch it once the lesson is published.");
    const onRemoveVideo = jest.fn();
    const onRemove = jest.fn();
    const askReplace = jest.fn(async () => true);
    const tree = treeOf(propsWith({ frame: READY, onRemoveVideo, onRemove, askReplace }));
    // Ghost and small with the bin, as U4's Remove is (mock:374).
    const remove = buttonNamed(tree, "Remove");
    expect([propsOf(remove).variant, propsOf(remove).size, holds(remove, Trash2), propsOf(remove).disabled]).toEqual(["ghost", "sm", true, false]);
    // It asks the wizard, and names nothing: it is not U4's Remove, whose DELETE drops an upload at once, nor Replace
    // video, which asks U6 m.
    click(remove);
    expect([onRemoveVideo.mock.calls, onRemove.mock.calls, askReplace.mock.calls]).toEqual([[[]], [], []]);
    // Off while the tab is busy (a pick, a save or Try again) or a cancel is out, as Replace video is.
    for (const over of [{ busy: true }, { discarding: true }]) {
      const waiting = treeOf(propsWith({ frame: READY, ...over }));
      expect([over, ...["Replace video", "Remove"].map((name) => propsOf(buttonNamed(waiting, name)).disabled)]).toEqual([over, true, true]);
    }
  });

  it("after Remove, the card stands in for U5 with Keep the video as its only button", () => {
    const onKeepVideo = jest.fn();
    const onRemoveVideo = jest.fn();
    const onRemove = jest.fn();
    const props = propsWith({ frame: READY, removing: LINES, onKeepVideo, onRemoveVideo, onRemove });
    const markup = markupOf(props);
    expect(textOf(markup)).toBe("42:18 week-3-supply-chains.mp4 42:18 The video is removed when you save. Until then, learners still see it. "
      + "To save, add another video or move the lesson to drafts. Keep the video");
    // The note is read out as a status, in amber, with the bin (mock:493-494).
    expect(markup).toMatch(/role="status" class="[^"]*amber/);
    const tree = treeOf(props);
    expect(notesIn(tree).map((note) => holds(note, Trash2))).toEqual([true]);
    // The thumbnail is dimmed (mock:314), and still for the eye only: the length line reads it out.
    const dimmed = elementsOf(tree).filter((element) => classesOf(element).includes("opacity-45"));
    expect(dimmed.map((thumb) => propsOf(thumb)["aria-hidden"])).toEqual(["true"]);
    // U5's chip, Replace video and Remove, and its line for an unpublished lesson are gone (mock:489, mock:534).
    expect(markup).not.toMatch(/Ready|Replace video|Learners can watch it/);
    // So is the line on what learners keep, even for a text or code lesson whose ready video waited for a save.
    const kept = textOf(markupOf({ ...props, keeps: "ready" }));
    expect(Object.values(KEPT_FRAME).filter((line) => kept.includes(line))).toEqual([]);
    expect(kept).toBe(textOf(markup));
    // Its one button is Keep the video, outline and small with the undo arrow (mock:498), and it undoes Remove.
    const buttons = clickable(tree);
    expect(buttons.map((button) => [textIn(button), propsOf(button).variant, propsOf(button).size, holds(button, Undo2)])).toEqual([["Keep the video", "outline", "sm", true]]);
    click(buttonNamed(tree, "Keep the video"));
    expect([onKeepVideo.mock.calls, onRemoveVideo.mock.calls, onRemove.mock.calls]).toEqual([[[]], [], []]);
  });

  it("Keep the video waits while the page saves, as U5's buttons do", () => {
    /** Whether the card's Keep the video is off. */
    const keepOff = (over: Partial<UploadVideoTabProps>): unknown =>
      propsOf(buttonNamed(treeOf(propsWith({ frame: READY, removing: LINES, ...over })), "Keep the video")).disabled;
    // The tab is busy while the page saves, and a save that has left carries the removal whatever the tab does next:
    // an undo then would draw U5 again while the server removes the video. Off while a cancel is out too, as Replace
    // video and Remove are.
    const rows: ReadonlyArray<Partial<UploadVideoTabProps>> = [{}, { busy: true }, { discarding: true }];
    expect(rows.map((over) => [over, keepOff(over)])).toEqual([[{}, false], [{ busy: true }, true], [{ discarding: true }, true]]);
  });

  it("the card's file block is U5's own, with the thumbnail dimmed", () => {
    const shown = fileBlockOf(propsWith({ frame: READY }));
    // U5's own two lines are there to compare with: an empty list would equal an empty list.
    expect([shown.nameLine.length, shown.lengthLine.length]).toEqual([1, 1]);
    // The card writes U5's classes out again, since taking them from the tab would make the two files import each other:
    // restyle U5 or the card alone, and this fails.
    expect(fileBlockOf(propsWith({ frame: READY, removing: LINES }))).toEqual({ ...shown, thumb: `${String(shown.thumb)} opacity-45` });
  });

  it("the card draws each line it is handed, the first in bold", () => {
    /** The note's lines as drawn: each one's text, and whether it is bold. */
    const noteLines = (removing: readonly string[]) => notesIn(treeOf(propsWith({ frame: READY, removing })))
      .flatMap((note) => elementsOf(note).filter((element) => element.type === "p"))
      .map((line) => [textIn(line), classesOf(line).includes("font-semibold")]);
    // A draft's card (mock:525-527): the first sentence alone, then Keep the video.
    expect(noteLines(LINES.slice(0, 1))).toEqual([[LINES[0], true]]);
    expect(textOf(markupOf(propsWith({ frame: READY, removing: LINES.slice(0, 1) })))).toBe("42:18 week-3-supply-chains.mp4 42:18 The video is removed when you save. Keep the video");
    // Two lines, and three, in the order handed over; only the first is bold (mock:495-497).
    expect(noteLines([LINES[0], LINES[2]])).toEqual([[LINES[0], true], [LINES[2], false]]);
    expect(noteLines(LINES)).toEqual([[LINES[0], true], [LINES[1], false], [LINES[2], false]]);
    // A video whose read gave no file name and no length: the note alone.
    const bare: UploadTabFrame = { kind: "ready", assetId: UPLOAD.assetId, fileName: null, durationMs: null, canEdit: true, done: null };
    expect(textOf(markupOf(propsWith({ frame: bare, removing: LINES.slice(0, 1) })))).toBe("The video is removed when you save. Keep the video");
  });

  it("the card shows for U5 alone, and the hidden picker stays under it", () => {
    const processing: UploadTabFrame = {
      kind: "processing", step: "processing", assetId: UPLOAD.assetId, fileName: UPLOAD.fileName, sizeBytes: UPLOAD.sizeBytes, startedAt: T, sent: true,
      canRemove: true, replacing: false,
    };
    const stopped: UploadTabFrame = {
      kind: "stopped", assetId: UPLOAD.assetId, fileName: UPLOAD.fileName, sizeBytes: UPLOAD.sizeBytes, why: "network", server: false, percent: 46,
    };
    // A frame that isn't U5 draws as it does without the lines: the wizard hands them only while Remove stands, and
    // the tab doesn't lean on that.
    const frames: readonly UploadTabFrame[] = [{ kind: "uploading", upload: UPLOAD }, processing, stopped, CHOOSE];
    expect(frames.map((frame) => [frame.kind, markupOf(propsWith({ frame, removing: LINES })) === markupOf(propsWith({ frame }))]))
      .toEqual(frames.map((frame) => [frame.kind, true]));
    // Under the card the picker is still there, hidden, as in every frame but U6 i.
    expect(inputsIn(treeOf(propsWith({ frame: READY, removing: LINES }))).map((input) => [propsOf(input).type, propsOf(input).className])).toEqual([["file", "hidden"]]);
  });
});
