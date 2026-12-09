// The lesson's recording on the wizard's Record tab (plan task 3.3b): recordTabVideo draws the frame
// record-tab-frame.ts picks, in the launcher's place, in the approved recorder mock's words (R2's and R3's lesson
// boxes, recorder.html:481-492 and :626-647) and the named compositions C-R9, C-R10, C-R11 and C-R17, with the Upload
// video tab's own look. It is a plain function that calls no hooks, so the tests call it and read every handler from
// the tree it returns; the markup is read through a fragment. The Upload video tab is rendered beside it only to show
// that R3's box is drawn as its U4 is, the ready recording's thumbnail and chip as its U5's are, and the off button
// as its U6 i's is.
import { join } from "node:path";
import { Camera, Trash2 } from "lucide-react";
import * as React from "react";
import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { importedNames, nodesOf, parsePage } from "./fixtures/page-ast";
import { recordTabVideo, type RecordTabVideoProps } from "@/components/tutor/record-tab-video";
import { UploadVideoTab, type UploadVideoTabProps } from "@/components/tutor/upload-video-tab";
import { Button } from "@/components/ui/button";
import type { KeptContent } from "@/lib/courses/lesson-video";
import type { RecordTabFrame } from "@/lib/uploads/record-tab-frame";
import { recordingHead, RECORD_STALE_BODY, RECORDING_FRAME } from "@/lib/uploads/record-tab-words";
import { DOT } from "@/lib/uploads/take-words";
import type { UploadTabFrame } from "@/lib/uploads/upload-tab-frame";
import {
  COURSE_CHANGED_CARD, DRAFT_FAILED_CARD, KEPT_FRAME, PROCESSING_FRAME, READY_FRAME, REPLACEMENT_FRAME, UPLOADING_FRAME, VIDEO_BUTTONS,
} from "@/lib/uploads/upload-words";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const VIEW = join(__dirname, "..", "..", "src", "components", "tutor", "record-tab-video.tsx");
const RECORDER = "@/components/tutor/video-recorder";
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
// Built from a local time, so the head reads Nov 19 in any time zone, as the mock writes it.
const CREATED = new Date(2026, 10, 19, 12, 0).toISOString();
const HEAD = `Recording${DOT}Nov 19`;
const SIZE = "284 MB";
const HREF = "/app/tutor/record/?rid=k3x9w1mb2r&title=Pricing%20bread&lesson=intro-course-1733400000000";
/** The mock's note-primary in Tailwind, as the Upload tab draws the line on what learners keep. */
const KEPT_NOTE = "mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-zinc-800";

type Processing = Extract<RecordTabFrame, { readonly kind: "processing" }>;
/** R2's box: the take uploading from the recorder's tab, with 108 of its 284 MB held. */
const TAKE: RecordTabFrame = { kind: "take", createdAt: CREATED, sizeBytes: 284 * MIB, uploadedBytes: 108 * MIB };
/** R3's box: the recording processing, its owner's, with no live video beside it. */
const PROCESSING: Processing = { kind: "processing", step: "processing", assetId: ASSET, createdAt: CREATED, sizeBytes: 284 * MIB, canRemove: true, replacing: false };
const READY: RecordTabFrame = { kind: "ready", durationMs: 761_000 };
const FAILED_CARD: RecordTabFrame = { kind: "card", stale: false };
const [UPLOADED, CHECKED, PREPARING, WATCH] = PROCESSING_FRAME.steps;

function propsWith(over: Partial<RecordTabVideoProps> = {}): RecordTabVideoProps {
  return {
    frame: TAKE, link: { href: HREF, onOpen: jest.fn() }, draftMade: false, lessonPublished: false, keeps: null, busy: false, discarding: false,
    onRemove: jest.fn(), onRetryDraft: jest.fn(), onReload: jest.fn(), ...over,
  };
}
/** The Upload video tab's props for the same video, with all of its handlers. */
function uploadPropsWith(frame: UploadTabFrame, keeps: KeptContent | null): UploadVideoTabProps {
  return {
    frame, limits: { maxUploadBytes: 16 * GIB, maxDurationSeconds: 1800 }, now: Date.parse(CREATED) + 205_000, draftMade: false, lessonPublished: false, keeps,
    captions: null, seconds: null, onFile: jest.fn(), onRetry: jest.fn(), onReload: jest.fn(), onRetryUpload: jest.fn(), onCancelUpload: jest.fn(), onDismiss: jest.fn(),
    versionLimit: null, onTryVersionAgain: jest.fn(),
    discarding: false, removing: null, onRemoveVideo: jest.fn(), onKeepVideo: jest.fn(), askReplace: jest.fn(async () => true),
    onReplaceFile: jest.fn(), onReplaceOther: jest.fn(), onKeepOther: jest.fn(), onTryAgain: jest.fn(), onRemove: jest.fn(), busy: false,
  };
}

/** The element tree the function returns, with its own handlers; the components inside it aren't expanded. */
const treeOf = (props: RecordTabVideoProps): ReactElement => recordTabVideo(props) as ReactElement;
const markupOf = (props: RecordTabVideoProps): string => renderToStaticMarkup(createElement(Fragment, null, recordTabVideo(props)));
const uploadMarkupOf = (props: UploadVideoTabProps): string => renderToStaticMarkup(createElement(UploadVideoTab, props));
/** The markup's text, tags left out, so lines split across elements read as they show. */
const textOf = (markup: string): string => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
/** The steps list as drawn, or nothing when there is none. */
const stepsIn = (markup: string): string => /<ol[\s\S]*?<\/ol>/.exec(markup)?.[0] ?? "";
/** The class names of the markup's first button, sorted: its look, in whatever order the names are written. */
const lookOf = (markup: string): readonly string[] => (/<button[^>]*class="([^"]*)"/.exec(markup)?.[1] ?? "").split(" ").sort();
/** A video's box with its first control read as one mark and the Upload tab's hidden picker left out: what the two tabs should draw alike. */
const boxIn = (markup: string): string => markup.replace(/^<input[^>]*>/, "")
  .replace(new RegExp(`<a [^>]*>${RECORDING_FRAME.recordAgain}</a>|<button[^>]*>${VIDEO_BUTTONS.replace}</button>`), "[again]");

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
const ofType = (tree: ReactElement, type: unknown): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === type);
/** The one Button reading this text. */
function buttonNamed(tree: ReactElement, name: string): ReactElement {
  const found = ofType(tree, Button).filter((button) => textIn(button) === name);
  if (found.length !== 1) throw new Error(`${found.length} buttons named ${name}`);
  return found[0];
}
const click = (button: ReactElement): void => (propsOf(button).onClick as () => void)();
/** The handlers the tree's elements hold, by prop name. */
const handlersIn = (tree: ReactElement): readonly string[] =>
  elementsOf(tree).flatMap((element) => Object.entries(propsOf(element)).filter(([key, value]) => /^on[A-Z]/.test(key) && typeof value === "function").map(([key]) => key));
/** The tree's links: where each goes, how it opens and what it reads. */
const linksIn = (tree: ReactElement) => ofType(tree, "a").map((anchor) => {
  const { href, target, rel, onClick } = propsOf(anchor);
  return { href, target, rel, onClick, text: textIn(anchor) };
});
/** The tree's progress bars, as a screen reader gets them. */
const barsIn = (tree: ReactElement) => elementsOf(tree).filter((element) => propsOf(element).role === "progressbar").map((bar) => {
  const { "aria-label": label, "aria-valuenow": now, "aria-valuemin": min, "aria-valuemax": max } = propsOf(bar);
  return { label, now, min, max };
});
const rolesIn = (tree: ReactElement, role: string): readonly ReactElement[] => elementsOf(tree).filter((element) => propsOf(element).role === role);
const hasBin = (button: ReactElement): boolean => elementsOf(button).some((element) => element.type === Trash2);

describe("the lesson's recording on the Record tab", () => {
  it("R2's box: Recording and its day, uploading from the recorder tab, with the server's progress and no button", () => {
    const props = propsWith();
    const tree = treeOf(props);
    const markup = markupOf(props);
    // recorder.html:485-488, in that order. The take's length isn't drawn: the status read carries none (C-R9).
    expect(textOf(markup)).toBe([HEAD, RECORDING_FRAME.fromRecorder, SIZE, RECORDING_FRAME.carryOn].join(" "));
    expect(recordingHead(CREATED)).toBe(HEAD);
    // The box itself is read out as a status (:481), and nothing inside it is one of its own.
    expect([tree.type, propsOf(tree).role]).toEqual(["div", "status"]);
    expect(rolesIn(tree, "status")).toEqual([tree]);
    // The bar stands at what the server holds, 108 of 284 MB, under U2's label.
    expect(barsIn(tree)).toEqual([{ label: UPLOADING_FRAME.progressLabel, now: 38, min: 0, max: 100 }]);
    expect(markup).toContain('role="progressbar" aria-valuenow="38" aria-valuemin="0" aria-valuemax="100" aria-label="Upload progress"');
    expect(markup).toContain('style="width:38%"');
    expect(barsIn(treeOf(propsWith({ frame: { kind: "take", createdAt: CREATED, sizeBytes: 284 * MIB, uploadedBytes: 0 } }))).map((bar) => bar.now)).toEqual([0]);
    // The draft line only when the automatic save made the lesson (:489), after the carry-on line.
    expect(textOf(markupOf(propsWith({ draftMade: true })))).toBe([HEAD, RECORDING_FRAME.fromRecorder, SIZE, RECORDING_FRAME.carryOn, UPLOADING_FRAME.draftMade].join(" "));
    // Until the read has a size there is no share to draw: no bar and no size line.
    const unsized = propsWith({ frame: { kind: "take", createdAt: CREATED, sizeBytes: null, uploadedBytes: 0 } });
    expect(textOf(markupOf(unsized))).toBe([HEAD, RECORDING_FRAME.fromRecorder, RECORDING_FRAME.carryOn].join(" "));
    expect(barsIn(treeOf(unsized))).toEqual([]);
    // The upload runs in the recorder's tab, which has its buttons and its keep-open note: nothing here acts.
    expect([handlersIn(tree), ofType(tree, "a"), ofType(tree, "button"), ofType(tree, Button)]).toEqual([[], [], [], []]);
    expect(markup).not.toMatch(/<button|<a |Keep this tab open|Cancel upload| of 284 MB/);
  });

  it("R3's box: the steps with no start, Record again as the recorder's link, Remove for the owner", () => {
    const props = propsWith({ frame: PROCESSING });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // recorder.html:630-643: the head, the chip, the size, the four steps, the line under them, then the two buttons.
    expect(textOf(markup)).toBe([
      HEAD, PROCESSING_FRAME.chip, SIZE, `Done: ${UPLOADED}`, `Done: ${CHECKED}`, `In progress: ${PREPARING}`, `Not started: ${WATCH}`,
      PROCESSING_FRAME.takesAWhile, RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove,
    ].join(" "));
    expect(markup).toMatch(/role="status"[^>]*><ol/);
    // The short "uploaded" state, while the file is still being checked; and a size the read doesn't have is left out.
    const atUploaded = textOf(markupOf(propsWith({ frame: { ...PROCESSING, step: "uploaded", sizeBytes: null } })));
    expect(atUploaded).toBe([
      HEAD, PROCESSING_FRAME.chip, `Done: ${UPLOADED}`, `In progress: ${CHECKED}`, `Not started: ${PREPARING}`, `Not started: ${WATCH}`,
      PROCESSING_FRAME.takesAWhile, RECORDING_FRAME.recordAgain, VIDEO_BUTTONS.remove,
    ].join(" "));
    // C-R9: no "Started just now." and no length, as the status read carries neither.
    expect(markup).not.toMatch(/Started|12:41/);
    // Record again is the recorder's own link, opened as the launcher opens it, so the next take replaces the video from
    // the recorder's tab: a link, never a button, which would open no tab. Drawn as a small outline button with no icon (:642).
    expect(linksIn(tree)).toEqual([{ href: HREF, target: "_blank", rel: "opener", onClick: props.link.onOpen, text: RECORDING_FRAME.recordAgain }]);
    const [again] = ofType(tree, "a");
    expect(elementsOf(again)).toEqual([again]);
    // Its look is the Button's own small outline, name for name, as Replace video has on the Upload tab, so a change to
    // the Button's look can't leave the link behind. A link is never disabled, so the Button's disabled: names are the
    // only ones it leaves out.
    const outline = lookOf(renderToStaticMarkup(createElement(Button, { size: "sm", variant: "outline" }))).filter((name) => !name.startsWith("disabled:"));
    expect(String(propsOf(again).className).split(" ").sort()).toEqual(outline);
    expect(ofType(tree, Button).map((button) => textIn(button))).toEqual([VIDEO_BUTTONS.remove]);
    // A lesson tab that hands no opener on leaves the link without a click of its own.
    expect(linksIn(treeOf(propsWith({ frame: PROCESSING, link: { href: HREF, onOpen: undefined } }))).map((link) => [link.href, link.onClick])).toEqual([[HREF, undefined]]);
    // Remove: ghost and small with the bin, after Record again; it drops the upload at once.
    const remove = buttonNamed(tree, VIDEO_BUTTONS.remove);
    expect([propsOf(remove).variant, propsOf(remove).size, hasBin(remove), propsOf(remove).disabled]).toEqual(["ghost", "sm", true, false]);
    click(remove);
    expect([(props.onRemove as jest.Mock).mock.calls, (props.onRetryDraft as jest.Mock).mock.calls, (props.onReload as jest.Mock).mock.calls]).toEqual([[[ASSET]], [], []]);
    // C23: only for the upload's owner, as the DELETE answers anyone else's as missing; Record again is for any manager.
    const notMine = treeOf(propsWith({ frame: { ...PROCESSING, canRemove: false } }));
    expect([ofType(notMine, Button), linksIn(notMine).map((link) => link.text), handlersIn(notMine)]).toEqual([[], [RECORDING_FRAME.recordAgain], ["onClick"]]);
    // Remove waits while the tab is busy (a pick, a save or Try again) or a Remove is out.
    for (const over of [{ busy: true }, { discarding: true }]) {
      expect(propsOf(buttonNamed(treeOf(propsWith({ frame: PROCESSING, ...over })), VIDEO_BUTTONS.remove)).disabled).toBe(true);
    }
  });

  it("R3's box beside a ready live video reads as U4 does", () => {
    const replacing: Processing = { ...PROCESSING, replacing: true };
    // R3's text as far as Record again, and whole.
    const plain = textOf(markupOf(propsWith({ frame: PROCESSING })));
    expect(plain.endsWith(` ${RECORDING_FRAME.recordAgain} ${VIDEO_BUTTONS.remove}`)).toBe(true);
    const toAgain = plain.slice(0, -VIDEO_BUTTONS.remove.length).trim();
    // An uploaded-video lesson beside its ready live video (3.2d2's decision 10): learners switch when the new one is ready,
    // and Remove reads Cancel with no bin, so it isn't read as removing the live video.
    const switching = propsWith({ frame: replacing, keeps: null });
    const switchingMarkup = markupOf(switching);
    expect(textOf(switchingMarkup)).toBe(`${toAgain} ${REPLACEMENT_FRAME.cancel} ${REPLACEMENT_FRAME.switches}`);
    // The line is the box's last, read out as a status; React writes the apostrophe as an entity.
    expect(switchingMarkup.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${REPLACEMENT_FRAME.switches.replace("'", "&#x27;")}</p></div>`)).toBe(true);
    const cancel = buttonNamed(treeOf(switching), REPLACEMENT_FRAME.cancel);
    expect([propsOf(cancel).variant, propsOf(cancel).size, hasBin(cancel)]).toEqual(["ghost", "sm", false]);
    click(cancel);
    expect((switching.onRemove as jest.Mock).mock.calls).toEqual([[ASSET]]);
    // Not its owner's: no Cancel, yet the line still shows.
    expect(textOf(markupOf(propsWith({ frame: { ...replacing, canRemove: false }, keeps: null })))).toBe(`${toAgain} ${REPLACEMENT_FRAME.switches}`);
    // A YouTube lesson's or a text or code lesson's own line wins, beside a live video or not, with Remove as it is.
    for (const keeps of ["youtube", "text", "ready"] as const) {
      for (const frame of [PROCESSING, replacing]) {
        const markup = markupOf(propsWith({ frame, keeps }));
        expect([keeps, frame.replacing, textOf(markup)]).toEqual([keeps, frame.replacing, `${plain} ${KEPT_FRAME[keeps]}`]);
        expect(markup.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${KEPT_FRAME[keeps]}</p></div>`)).toBe(true);
      }
    }
    // With no live video beside it and nothing kept, no line.
    expect(textOf(markupOf(propsWith({ frame: PROCESSING, keeps: null })))).toBe(plain);
    // R3's note 655: "in the same states as an uploaded file (U4 and U5), except that Replace video reads Record again".
    // So for every step, kept line, live video and owner, the box reads as the Upload tab's U4 for an upload this tab
    // didn't send, with the head where the file's name is, and its steps list is the same markup.
    const rows = (["uploaded", "processing"] as const).flatMap((step) => ([null, "youtube", "text", "ready"] as const).flatMap((keeps) =>
      [false, true].flatMap((beside) => [true, false].map((canRemove) => {
        const record = markupOf(propsWith({ frame: { ...PROCESSING, step, canRemove, replacing: beside }, keeps }));
        const upload = uploadMarkupOf(uploadPropsWith({
          kind: "processing", step, assetId: ASSET, fileName: HEAD, sizeBytes: 284 * MIB, startedAt: null, sent: false, canRemove, replacing: beside,
        }, keeps));
        return {
          name: `${step}, keeps ${keeps}, ${beside ? "beside a live video" : "alone"}, ${canRemove ? "mine" : "not mine"}`,
          record: textOf(record), upload: textOf(upload).replace(VIDEO_BUTTONS.replace, RECORDING_FRAME.recordAgain),
          recordSteps: stepsIn(record), uploadSteps: stepsIn(upload), recordBox: boxIn(record), uploadBox: boxIn(upload),
        };
      }))));
    expect(rows).toHaveLength(32);
    expect(rows.filter((row) => row.record !== row.upload).map((row) => [row.name, row.record, row.upload])).toEqual([]);
    expect(rows.filter((row) => row.recordSteps === "" || row.recordSteps !== row.uploadSteps).map((row) => row.name)).toEqual([]);
    // And the rest of the box is the same markup, but for that one control, so neither tab's look drifts from the other's.
    expect(rows.filter((row) => !row.recordBox.includes("[again]") || row.recordBox !== row.uploadBox).map((row) => row.name)).toEqual([]);
  });

  it("U5 for a recording: Recording, Ready, its length and Record again in Replace video's place", () => {
    const props = propsWith({ frame: READY });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // C-R10: headed "Recording", with no date. The badge on the thumbnail is for the eye; the length line reads it out.
    const shown = ["12:41", RECORDING_FRAME.head, READY_FRAME.chip, "12:41", RECORDING_FRAME.recordAgain];
    expect(textOf(markup)).toBe([...shown, READY_FRAME.whenPublished].join(" "));
    expect(markup).toMatch(/aria-hidden="true"><svg[^>]*lucide-play/);
    expect(markup).toMatch(/emerald[^"]*">Ready</);
    // The thumbnail with its badge and the Ready chip are the Upload tab's own for a ready video (U5), mark for mark.
    const u5 = uploadMarkupOf(uploadPropsWith({ kind: "ready", assetId: ASSET, fileName: RECORDING_FRAME.head, durationMs: 761_000, canEdit: true, done: null }, null));
    const thumbIn = (drawn: string): string => /<div class="[^"]*" aria-hidden="true">[\s\S]*?<\/div>/.exec(drawn)?.[0] ?? "";
    const chipIn = (drawn: string): string => /<span class="[^"]*">Ready<\/span>/.exec(drawn)?.[0] ?? "";
    expect([thumbIn(markup), chipIn(markup)]).toEqual([thumbIn(u5), chipIn(u5)]);
    expect([thumbIn(markup).includes("12:41"), chipIn(markup) !== ""]).toEqual([true, true]);
    // Record again alone, the recorder's own link, where the Upload tab has Replace video.
    expect(linksIn(tree)).toEqual([{ href: HREF, target: "_blank", rel: "opener", onClick: props.link.onOpen, text: RECORDING_FRAME.recordAgain }]);
    expect([ofType(tree, Button), handlersIn(tree)]).toEqual([[], ["onClick"]]);
    // A published lesson leaves the line out, and a length the read doesn't have isn't drawn.
    expect(textOf(markupOf(propsWith({ frame: READY, lessonPublished: true })))).toBe(shown.join(" "));
    const unknown = markupOf(propsWith({ frame: { kind: "ready", durationMs: null }, lessonPublished: true }));
    expect(textOf(unknown)).toBe([RECORDING_FRAME.head, READY_FRAME.chip, RECORDING_FRAME.recordAgain].join(" "));
    expect(unknown).not.toContain("absolute bottom-1");
    // A text or code lesson's ready recording waits for the save that switches it (U5's line); U4's lines aren't U5's.
    const plain = textOf(markup);
    const waiting = markupOf(propsWith({ frame: READY, keeps: "ready" }));
    expect(textOf(waiting)).toBe(`${plain} ${KEPT_FRAME.ready}`);
    expect(waiting.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p></div>`)).toBe(true);
    for (const keeps of ["youtube", "text"] as const) expect(textOf(markupOf(propsWith({ frame: READY, keeps })))).toBe(plain);
    // No date or file name, and none of Replace video, Remove, Preview or Edit video.
    expect(markup).not.toMatch(/Nov 19|webm|Replace video|Remove|Preview|Edit video/);
  });

  it("the AI draft's off state", () => {
    const props = propsWith({ frame: { kind: "off" } });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // C-R17: the button's words and the mock's line (recorder.html:423), and nothing else: no intro and no YouTube steps.
    expect(textOf(markup)).toBe(`${RECORDING_FRAME.open} ${RECORDING_FRAME.off}`);
    // Off, yet focusable, so a screen reader reaches the line it points at: aria-disabled, never the disabled attribute.
    const buttons = ofType(tree, Button);
    expect(buttons.map((button) => [textIn(button), propsOf(button)["aria-disabled"], propsOf(button).disabled, propsOf(button).onClick]))
      .toEqual([[RECORDING_FRAME.open, "true", undefined, undefined]]);
    // The launcher's camera, so it still reads as the recorder's button.
    expect(elementsOf(buttons[0]).filter((element) => element.type === Camera)).toHaveLength(1);
    const described = propsOf(buttons[0])["aria-describedby"];
    expect(typeof described === "string" && described !== "").toBe(true);
    expect(elementsOf(tree).filter((element) => propsOf(element).id === described).map((line) => [line.type, textIn(line)])).toEqual([["p", RECORDING_FRAME.off]]);
    const tag = /<button[^>]*>/.exec(markup)?.[0] ?? "";
    expect(tag).toContain('aria-disabled="true"');
    expect(tag).toContain(`aria-describedby="${String(described)}"`);
    expect(tag).not.toMatch(/ disabled[ =>]/);
    // It looks off as U6 i's button does, name for name, less the top margin that button's own column gives it: here the
    // button is the card's first child, which the card's padding already sets down, as it does the launcher's intro.
    const u6i = lookOf(uploadMarkupOf(uploadPropsWith({ kind: "off" }, null)));
    expect(u6i).toContain("mt-4");
    expect(lookOf(markup)).toEqual(u6i.filter((name) => name !== "mt-4"));
    // Nothing opens the recorder: no link, and nothing that acts.
    expect([ofType(tree, "a"), handlersIn(tree)]).toEqual([[], []]);
    expect(markup).not.toContain("<a ");
  });

  it("the draft-failed card and its stale variant", () => {
    const props = propsWith({ frame: FAILED_CARD });
    const tree = treeOf(props);
    const markup = markupOf(props);
    // U6 j's words in a red alert, with Try again alone (C-R11): there is no file to choose again.
    expect(textOf(markup)).toBe([DRAFT_FAILED_CARD.title, DRAFT_FAILED_CARD.body, DRAFT_FAILED_CARD.tryAgain].join(" "));
    expect(markup).toMatch(/^<div role="alert" class="[^"]*red/);
    expect(markup).not.toContain(DRAFT_FAILED_CARD.chooseAnother);
    // Try again saves the draft again. The card holds no link, so it can open no second recorder tab: the one that
    // opened keeps reading, and finds the lesson once it is saved.
    const tryAgain = buttonNamed(tree, DRAFT_FAILED_CARD.tryAgain);
    expect([propsOf(tryAgain).size, propsOf(tryAgain).disabled]).toEqual(["sm", false]);
    click(tryAgain);
    expect([(props.onRetryDraft as jest.Mock).mock.calls, (props.onReload as jest.Mock).mock.calls, (props.link.onOpen as jest.Mock).mock.calls]).toEqual([[[]], [], []]);
    expect([ofType(tree, "a"), handlersIn(tree)]).toEqual([[], ["onClick"]]);
    // It waits while the save is out.
    expect(propsOf(buttonNamed(treeOf(propsWith({ frame: FAILED_CARD, busy: true })), DRAFT_FAILED_CARD.tryAgain)).disabled).toBe(true);
    // The course changed in another tab: a retry would be refused again, so only Reload course is offered, in amber, with
    // C-R11's next step. It starts nothing, so it stays on while the tab is busy.
    const stale = propsWith({ frame: { kind: "card", stale: true }, busy: true });
    const staleTree = treeOf(stale);
    const staleMarkup = markupOf(stale);
    expect(textOf(staleMarkup)).toBe([COURSE_CHANGED_CARD.title, RECORD_STALE_BODY, COURSE_CHANGED_CARD.reload].join(" "));
    expect(staleMarkup).toMatch(/^<div role="alert" class="[^"]*amber/);
    expect(staleMarkup).not.toMatch(/Try again|Choose another file|choose the file again/);
    const reload = buttonNamed(staleTree, COURSE_CHANGED_CARD.reload);
    expect([propsOf(reload).size, propsOf(reload).disabled]).toEqual(["sm", undefined]);
    click(reload);
    expect([(stale.onReload as jest.Mock).mock.calls, (stale.onRetryDraft as jest.Mock).mock.calls]).toEqual([[[]], []]);
    expect([ofType(staleTree, "a"), handlersIn(staleTree)]).toEqual([[], ["onClick"]]);
  });

  it("the launcher frame draws nothing, and the module calls no hook and names the recorder only as a type", () => {
    // RecordStudio draws its own launcher when it gets null: an element that rendered nothing wouldn't be one.
    expect(recordTabVideo(propsWith({ frame: { kind: "launcher" } }))).toBeNull();
    const source = parsePage(VIEW);
    // RecordStudio calls it after an early return, so a hook in here would run on some renders only.
    const calls = nodesOf(source).filter(ts.isCallExpression).map((call) => call.expression.getText(source));
    expect(calls.filter((name) => /^(React\.)?use[A-Z]/.test(name))).toEqual([]);
    expect(calls).toContain("processingSteps");
    // The recorder's link comes in as a type alone: a value import would load the recorder, and the store behind it,
    // with every page that draws this tab's box.
    const naming = source.statements.filter(ts.isImportDeclaration)
      .filter(({ moduleSpecifier }) => ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === RECORDER);
    expect(naming.map((declaration) => declaration.getText(source))).toEqual([`import type { RecorderLink } from "${RECORDER}";`]);
    expect(importedNames(source, RECORDER)).toEqual([]);
  });
});
