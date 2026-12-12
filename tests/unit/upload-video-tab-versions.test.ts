// The Upload video tab's box for a new version of the lesson's ready video (plan task E2e): U5's Edit video, E3 while
// the version is made, and E4's Done, Failed and Daily limit cards, in the approved frames' words (version-words.ts).
// Jest renders the tab to static markup in node; the handlers are read from the element tree the tab returns, through
// a component that calls it, so its hooks run. The helpers are upload-video-tab.test.ts's own, copied so this file
// stands alone. Fixed words are read from the words modules, never typed again.
import { join } from "node:path";
import { Scissors } from "lucide-react";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { mutated, nodesOf, ownerOf, parsePage } from "./fixtures/page-ast";
import { UploadVideoTab, type UploadVideoTabProps } from "@/components/tutor/upload-video-tab";
import { readLessonStatus } from "@/lib/uploads/lesson-status";
import { liveVideoFrame, type UploadTabFrame } from "@/lib/uploads/upload-tab-frame";
import { KEPT_FRAME, READY_FRAME, VIDEO_BUTTONS } from "@/lib/uploads/upload-words";
import {
  doneLine, makingLengthLine, makingLine, versionLimitLines, EDIT_WAITS_LINE, VERSION_BUTTONS, VERSION_FAILED, VERSION_MAKING,
} from "@/lib/uploads/version-words";
import { REMOVAL_WORDS } from "@/lib/uploads/video-removal";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const GIB = 1024 ** 3;
const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const NOW = T + 205_000;
const LIMITS = Object.freeze({ maxUploadBytes: 16 * GIB, maxDurationSeconds: 1800 });
const FILE = "week-3-supply-chains.mp4";
const ASSET = "2d3e4f50-6172-4c83-9d94-e5f607182930";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const BOX = { assetId: ASSET, fileName: FILE, durationMs: 602_000, canEdit: true };
const READY: UploadTabFrame = { kind: "ready", ...BOX, done: null };
/** E3, asked for two minutes before the render. */
const MAKING: UploadTabFrame = { kind: "versionMaking", ...BOX, keptMs: 577_000, startedAt: T + 85_000 };
const FAILED: UploadTabFrame = { kind: "versionFailed", ...BOX };
/** U5 while the whole take's full-length copy is made: Edit video waits (the TK design's T13). */
const WAITS: UploadTabFrame = { kind: "ready", ...BOX, done: null, editWaits: true };
/** The mock's note-primary (upload.html:132-133) in Tailwind, as the tab draws the line on what learners keep. */
const KEPT_NOTE = "mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-zinc-800";
/** A stand-in for the Captions area the wizard hands the box (plan task 5.1g). */
const SLOT = createElement("div", { "data-slot": "captions" }, "CAPTIONS");
const VIEWS = join(__dirname, "..", "..", "src", "components", "tutor", "upload-version-views.tsx");

function propsWith(over: Partial<UploadVideoTabProps> = {}): UploadVideoTabProps {
  return {
    frame: READY, limits: LIMITS, now: NOW, draftMade: false, lessonPublished: false, keeps: null, captions: null, seconds: 2538,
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
const clickOn = (tree: ReactElement, name: string): void => (propsOf(buttonNamed(tree, name)).onClick as () => void)();
/** Whether each named button is off. */
const offIn = (tree: ReactElement, names: readonly string[]): readonly boolean[] => names.map((name) => propsOf(buttonNamed(tree, name)).disabled === true);
/** The names of the tree's buttons, in order. */
const buttonsIn = (tree: ReactElement): readonly string[] =>
  elementsOf(tree).filter((element) => typeof propsOf(element).onClick === "function").map((button) => textIn(button));
/** Each hook call in a file, as the function it sits in. */
const hooksIn = (source: ts.SourceFile): readonly string[] => nodesOf(source).filter(ts.isCallExpression)
  .filter((call) => /^(React\.)?use[A-Z]/.test(call.expression.getText(source))).map((call) => `in ${ownerOf(call, source)}`);

describe("the Upload video tab's box for a new version of its ready video", () => {
  it("E3 in the video box: the chip, both lengths, the step and what learners see, with Edit video and Replace video off", () => {
    const onEditVideo = jest.fn();
    const props = propsWith({ frame: MAKING, onEditVideo });
    const markup = markupOf(props);
    expect(textOf(markup)).toBe([
      "10:02", FILE, VERSION_MAKING.chip, makingLengthLine(602_000, 577_000), `In progress: ${VERSION_MAKING.step}`, makingLine(T + 85_000, NOW),
      VERSION_BUTTONS.edit, VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove, READY_FRAME.whenPublished,
    ].join(" "));
    expect(markup).toContain(`bg-primary/10 text-primary">${VERSION_MAKING.chip}<`);
    expect(markup).toContain('<span class="sr-only">In progress: </span>');
    expect(markup).toMatch(/role="status"[^>]*><ol/);
    expect(markup).not.toContain(`>${READY_FRAME.chip}<`);
    // Edit video and Replace video wait until the new version is done (editor.html:533, :548); Remove stays on, as
    // frame E3 draws it (editor.html:535), and asks the wizard, never Try again.
    const tree = treeOf(props);
    expect(offIn(tree, [VERSION_BUTTONS.edit, VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove])).toEqual([true, true, false]);
    clickOn(tree, VIDEO_BUTTONS.remove);
    expect([(props.onRemoveVideo as jest.Mock).mock.calls, (props.onTryVersionAgain as jest.Mock).mock.calls, onEditVideo.mock.calls]).toEqual([[[]], [], []]);
    // Until a read shows the new version, the length line is U5's; with no start known, the line says nothing of it.
    expect(textOf(markupOf(propsWith({ frame: { ...MAKING, keptMs: null } })))).toContain(`${FILE} ${VERSION_MAKING.chip} 10:02 In progress:`);
    const unstarted = textOf(markupOf(propsWith({ frame: { ...MAKING, startedAt: null } })));
    expect([unstarted.includes(makingLine(null, NOW)), unstarted.includes("Started")]).toEqual([true, false]);
    // A published lesson leaves the line out; a text or code lesson's ready video still ends the box with U5's note.
    expect(textOf(markupOf(propsWith({ frame: MAKING, lessonPublished: true })))).not.toContain(READY_FRAME.whenPublished);
    expect(markupOf(propsWith({ frame: MAKING, keeps: "ready" })).endsWith(`<p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p></div>`)).toBe(true);
    expect(inputsIn(tree)).toHaveLength(1);
  });

  it("a failed version draws Failed with Try again and leaves Edit video on", () => {
    const onEditVideo = jest.fn();
    const props = propsWith({ frame: FAILED, onEditVideo });
    const markup = markupOf(props);
    expect(textOf(markup)).toBe([
      "10:02", FILE, READY_FRAME.chip, "10:02", VERSION_FAILED.title, VERSION_FAILED.body, VERSION_FAILED.tryAgain, VERSION_BUTTONS.edit,
      VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove, READY_FRAME.whenPublished,
    ].join(" "));
    expect(markup).toMatch(/role="alert" class="[^"]*red/);
    const tree = treeOf(props);
    const tryAgain = propsOf(buttonNamed(tree, VERSION_FAILED.tryAgain));
    expect([tryAgain.variant ?? "primary", tryAgain.size]).toEqual(["primary", "sm"]);
    // Try again makes that version again: E4's own handler, never U6 g's.
    clickOn(tree, VERSION_FAILED.tryAgain);
    expect([(props.onTryVersionAgain as jest.Mock).mock.calls, (props.onTryAgain as jest.Mock).mock.calls]).toEqual([[[ASSET]], []]);
    clickOn(tree, VERSION_BUTTONS.edit);
    expect(onEditVideo.mock.calls).toEqual([[ASSET]]);
    // Remove asks the wizard, never Try again.
    clickOn(tree, VIDEO_BUTTONS.remove);
    expect([(props.onRemoveVideo as jest.Mock).mock.calls, (props.onTryVersionAgain as jest.Mock).mock.calls.length]).toEqual([[[]], 1]);
    const all = [VERSION_FAILED.tryAgain, VERSION_BUTTONS.edit, VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove];
    expect(offIn(tree, all)).toEqual([false, false, false, false]);
    // busy switches off all four; a Cancel's DELETE out leaves Try again on, as U6 g's.
    expect(offIn(treeOf(propsWith({ frame: FAILED, onEditVideo, busy: true })), all)).toEqual([true, true, true, true]);
    expect(offIn(treeOf(propsWith({ frame: FAILED, onEditVideo, discarding: true })), all)).toEqual([false, true, true, true]);
    expect(inputsIn(tree)).toHaveLength(1);
  });

  it("the Daily limit card takes the Failed card's place while a limit this tab met for the video stands", () => {
    const until = NOW + 3_600_000;
    const versionLimit = { assetId: ASSET, until };
    const props = propsWith({ frame: FAILED, versionLimit, onEditVideo: jest.fn() });
    const markup = markupOf(props);
    expect(markup).toMatch(/role="alert" class="[^"]*amber/);
    expect(markup).not.toMatch(/role="alert" class="[^"]*red/);
    expect(textOf(markup)).toBe([
      "10:02", FILE, READY_FRAME.chip, "10:02", ...versionLimitLines(until, NOW), VERSION_BUTTONS.edit, VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove,
      READY_FRAME.whenPublished,
    ].join(" "));
    const tree = treeOf(props);
    expect(buttonsIn(tree)).toEqual([VERSION_BUTTONS.edit, VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove]);
    expect(offIn(tree, [VERSION_BUTTONS.edit, VIDEO_BUTTONS.replace])).toEqual([false, false]);
    // A limit for another video, one whose time has come, and none: the Failed card, with Try again.
    for (const other of [{ assetId: OTHER_ASSET, until }, { assetId: ASSET, until: NOW }, null]) {
      const shown = markupOf(propsWith({ frame: FAILED, versionLimit: other }));
      expect([other, shown]).toEqual([other, markupOf(propsWith({ frame: FAILED }))]);
      expect([other, textOf(shown).includes(VERSION_FAILED.title), buttonsIn(treeOf(propsWith({ frame: FAILED, versionLimit: other })))[0]])
        .toEqual([other, true, VERSION_FAILED.tryAgain]);
    }
    // Never on the ready box or E3: only the Failed card's place takes it.
    for (const frame of [READY, MAKING]) {
      expect([frame.kind, markupOf(propsWith({ frame, versionLimit }))]).toEqual([frame.kind, markupOf(propsWith({ frame }))]);
    }
  });

  it("Done shows above the buttons as a status note, and only when the frame carries it", () => {
    const done: UploadTabFrame = { kind: "ready", ...BOX, durationMs: 577_000, done: { afterMs: 577_000, beforeMs: 602_000 } };
    const markup = markupOf(propsWith({ frame: done }));
    expect(textOf(markup)).toBe(["9:37", FILE, READY_FRAME.chip, "9:37", doneLine(577_000, 602_000), VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove, READY_FRAME.whenPublished].join(" "));
    expect(markup).toMatch(new RegExp(`role="status" class="[^"]*emerald[\\s\\S]*${doneLine(577_000, 602_000).replace(/[.]/g, "[.]")}`));
    expect(markup.indexOf(doneLine(577_000, 602_000))).toBeLessThan(markup.indexOf(VIDEO_BUTTONS.replace));
    // One line: the captions line waits for captions to follow an edit (plan task 5.3).
    expect(markup).not.toContain("Captions");
    expect(markupOf(propsWith({ frame: READY, keeps: null }))).not.toContain('role="status"');
  });

  it("Edit video shows only with a handler and for someone who may edit", () => {
    const onEditVideo = jest.fn();
    const tree = treeOf(propsWith({ frame: READY, onEditVideo }));
    const edit = buttonNamed(tree, VERSION_BUTTONS.edit);
    expect([propsOf(edit).variant, propsOf(edit).size, elementsOf(edit).some((element) => element.type === Scissors)]).toEqual(["outline", "sm", true]);
    expect(buttonsIn(tree)).toEqual([VERSION_BUTTONS.edit, VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove]);
    clickOn(tree, VERSION_BUTTONS.edit);
    expect(onEditVideo.mock.calls).toEqual([[ASSET]]);
    // With no handler there is no button, for someone who may edit too: today's wizard hands none (the editor is E2f's).
    expect(buttonsIn(treeOf(propsWith({ frame: READY })))).toEqual([VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove]);
    // Nor for someone who may not edit, in each of the three frames.
    for (const frame of [READY, MAKING, FAILED]) {
      const notTheirs = { ...frame, canEdit: false } as UploadTabFrame;
      expect([frame.kind, buttonsIn(treeOf(propsWith({ frame: notTheirs, onEditVideo }))).includes(VERSION_BUTTONS.edit)]).toEqual([frame.kind, false]);
    }
    // It waits as Replace video does.
    for (const over of [{ busy: true }, { discarding: true }]) {
      expect([over, offIn(treeOf(propsWith({ frame: READY, onEditVideo, ...over })), [VERSION_BUTTONS.edit])]).toEqual([over, [true]]);
    }
  });

  it("while the whole take is made ready for editing, Edit video is off with the owner's line under the buttons; Replace video and Remove stay on (T13)", () => {
    const onEditVideo = jest.fn();
    const props = propsWith({ frame: WAITS, onEditVideo });
    const markup = markupOf(props);
    // The owner's answer of 11 Dec (2a): U5's box with its Ready chip, Edit video off, and the line under the buttons.
    expect(textOf(markup)).toBe([
      "10:02", FILE, READY_FRAME.chip, "10:02", VERSION_BUTTONS.edit, VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove, EDIT_WAITS_LINE, READY_FRAME.whenPublished,
    ].join(" "));
    expect(markup).toContain(`emerald-700">${READY_FRAME.chip}<`);
    expect(markup).toContain(`</div><p class="mt-2 text-xs text-zinc-500">${EDIT_WAITS_LINE}</p>`);
    const tree = treeOf(props);
    expect(offIn(tree, [VERSION_BUTTONS.edit, VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove])).toEqual([true, false, false]);
    clickOn(tree, VIDEO_BUTTONS.remove);
    expect([(props.onRemoveVideo as jest.Mock).mock.calls, onEditVideo.mock.calls]).toEqual([[[]], []]);
    // Only while editWaits, and only where Edit video is drawn: none for U5 with its copy, nor with no Edit video.
    const lineIn = (over: Partial<UploadVideoTabProps>): boolean => markupOf(propsWith(over)).includes(EDIT_WAITS_LINE);
    expect([lineIn({ frame: READY, onEditVideo }), lineIn({ frame: WAITS }), lineIn({ frame: { ...WAITS, canEdit: false }, onEditVideo })])
      .toEqual([false, false, false]);
    // busy and a DELETE out switch Edit video off as before; the line stays while the copy is made.
    expect(offIn(treeOf(propsWith({ frame: READY, onEditVideo })), [VERSION_BUTTONS.edit])).toEqual([false]);
    expect(lineIn({ frame: WAITS, onEditVideo, busy: true })).toBe(true);
  });

  it("never shows the line for a file's video: the route answers false for it, and the browser keeps only true (T13)", () => {
    // The route's answer for a ready video (its liveBody), read by the uploads provider's reader, framed and drawn.
    const drawn = (source: "file" | "recording", editWaits: boolean): string => {
      const live = {
        status: "ready", source, fileName: FILE, durationMs: 602_000, assetId: ASSET, newVersion: null, edited: source === "recording", canEdit: true,
        editWaits, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null,
      };
      const read = readLessonStatus({ lesson: { title: "Week 3", courseTitle: "Supply chains" }, live, pending: null })?.live;
      if (read === undefined || read === null) throw new Error("the reader refused the route's answer");
      return markupOf(propsWith({ frame: liveVideoFrame(read, null, null), onEditVideo: jest.fn() }));
    };
    // A file's first version is its own full-length copy, so the route says false (lesson-status-route.test.ts): no line, Edit video on.
    expect(drawn("file", false).includes(EDIT_WAITS_LINE)).toBe(false);
    // A trimmed take while its copy is made: the line.
    expect(drawn("recording", true).includes(EDIT_WAITS_LINE)).toBe(true);
  });

  it("the new parts call no hook", () => {
    // Plain functions, as the tab's own parts are, so the tab's hooks stay the same on every render whatever the frame.
    expect(hooksIn(parsePage(VIEWS))).toEqual([]);
    expect(hooksIn(mutated(VIEWS, [["{makingLine(startedAt, now)}", "{useMemo(() => makingLine(startedAt, now), [startedAt, now])}"]]))).toEqual(["in versionProgress"]);
  });

  it("the Captions slot stays the box's last child in E3 and Failed, as in U5", () => {
    for (const frame of [MAKING, FAILED]) {
      expect([frame.kind, markupOf(propsWith({ frame, captions: SLOT })).endsWith('<div data-slot="captions">CAPTIONS</div></div>')]).toEqual([frame.kind, true]);
      const kept = markupOf(propsWith({ frame, keeps: "ready", captions: SLOT }));
      expect([frame.kind, kept.endsWith(`<p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p><div data-slot="captions">CAPTIONS</div></div>`)])
        .toEqual([frame.kind, true]);
    }
  });

  it("with Remove chosen, E3 and Failed give way to the card that stands in for U5, as U5 does", () => {
    const lines = [REMOVAL_WORDS.removed, REMOVAL_WORDS.untilThen];
    for (const frame of [MAKING, FAILED]) {
      // The card reads only the name and the length, which all three frames carry.
      expect([frame.kind, markupOf(propsWith({ frame, removing: lines }))]).toEqual([frame.kind, markupOf(propsWith({ frame: READY, removing: lines }))]);
      const rows = [{}, { busy: true }, { discarding: true }];
      expect(rows.map((over) => offIn(treeOf(propsWith({ frame, removing: lines, ...over })), [REMOVAL_WORDS.keep])[0])).toEqual([false, true, true]);
      expect([frame.kind, inputsIn(treeOf(propsWith({ frame, removing: lines }))).length]).toEqual([frame.kind, 1]);
    }
  });
});
