// The Upload video tab (plan task 3.2b2, decision 7): it draws the frame upload-tab-frame.ts picks,
// in the approved mock's words (U1, U2, U4, U5 and U6 a, b, c, f, i, j and j's variant), and hands a
// picked or dropped file to the wizard. Jest renders it to static markup in node; the handlers are
// read from the element tree the tab returns, through a component that calls it, so its hooks run.
// 3.2c adds the line saying what learners keep until the video is ready (U4) and that a ready video
// waits for a save to switch a text or code lesson (U5). 3.2d1 adds U2's Cancel upload, U6 d and e for a
// stopped upload, and the end cards (U6 h, U6 l and the composed cards C3 to C7), and draws the hidden
// picker in every frame but U6 i. 3.2d2 adds U4's Replace video and Remove, U5's Replace video, which asks
// U6 m before the picker opens, U6 g, U6 b after processing and U6 k, and U5b's line and Cancel in U4
// beside a ready live video.
import { join } from "node:path";
import { Trash2 } from "lucide-react";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { ancestorsOf, functionNamed, mutated, nodesOf, ownerOf, parsePage, written } from "./fixtures/page-ast";
import { firstFile, UploadVideoTab, VIDEO_ACCEPT, type UploadVideoTabProps } from "@/components/tutor/upload-video-tab";
import type { UploadEntry } from "@/lib/uploads/types";
import type { UploadTabFrame } from "@/lib/uploads/upload-tab-frame";
import {
  conflictLine, fileLine, limitsLine, progressLine, retryLine, startedLine, tooBigLines, tooLongAfterLines, tooLongLines,
  wrongFileLines, CHOOSE_FRAME, CONFLICT_CARD, COURSE_CHANGED_CARD, DRAFT_FAILED_CARD, ENDED_CARD, EXPIRED_CARD, FAILED_FRAME, GONE_CARD,
  KEPT_FRAME, NOT_ALLOWED_CARD, NOT_SAVED_FRAME, NOT_VIDEO_CARD, OPEN_UPLOADS_DRAFT_LINE, PROCESSING_FRAME, READY_FRAME, REJECTED_CARD,
  REPLACED_CARD, REPLACEMENT_FRAME, SIGNED_OUT_LINES, STOPPED_FRAME, UPLOADING_FRAME, VIDEO_BUTTONS,
} from "@/lib/uploads/upload-words";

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
const OPEN_UPLOADS = ["You already have 3 unfinished uploads: in Demand planning, Inventory basics and Course welcome.", "Let one finish, or cancel or discard one, then try again."];
/** The mock's note-primary (upload.html:132-133) in Tailwind, with the brand as the primary colour. */
const KEPT_NOTE = "mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-zinc-800";

function propsWith(over: Partial<UploadVideoTabProps> = {}): UploadVideoTabProps {
  return {
    frame: CHOOSE, limits: LIMITS, now: T + 205_000, draftMade: false, lessonPublished: false, keeps: null, captions: null, seconds: 2538,
    versionLimit: null, onTryVersionAgain: jest.fn(),
    onFile: jest.fn(), onRetry: jest.fn(), onReload: jest.fn(), onRetryUpload: jest.fn(), onCancelUpload: jest.fn(), onDismiss: jest.fn(),
    discarding: false, removing: null, onRemoveVideo: jest.fn(), onKeepVideo: jest.fn(), askReplace: jest.fn(async () => true),
    onReplaceFile: jest.fn(), onReplaceOther: jest.fn(), onKeepOther: jest.fn(), onTryAgain: jest.fn(), onRemove: jest.fn(), busy: false, ...over,
  };
}

/** A stand-in for the Captions area the wizard hands U5 (plan task 5.1g), so the tab's test doesn't draw the area itself. */
const SLOT = createElement("div", { "data-slot": "captions" }, "CAPTIONS");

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
const handlersIn = (tree: ReactElement): readonly string[] =>
  elementsOf(tree).flatMap((element) => Object.keys(propsOf(element)).filter((key) => /^on[A-Z]/.test(key)));
const inputsIn = (tree: ReactElement): readonly ReactElement[] => elementsOf(tree).filter((element) => element.type === "input");

const TAB = join(__dirname, "..", "..", "src", "components", "tutor", "upload-video-tab.tsx");
/** Each hook call in the tab's file, in order: before or after UploadVideoTab's first return, or the other function it sits in. */
function hooksOf(source: ts.SourceFile): readonly string[] {
  const tab = functionNamed(source, source, "UploadVideoTab");
  const statements: readonly ts.Statement[] = tab.body !== undefined && ts.isBlock(tab.body) ? tab.body.statements : [];
  const firstReturn = statements.findIndex((statement) => nodesOf(statement).some(ts.isReturnStatement));
  return nodesOf(source).filter(ts.isCallExpression).filter((call) => /^(React\.)?use[A-Z]/.test(call.expression.getText(source))).map((call) => {
    const at = statements.findIndex((statement) => ancestorsOf(call).includes(statement));
    if (at < 0) return `in ${ownerOf(call, source)}`;
    return `${firstReturn < 0 || at < firstReturn ? "before" : "after"} the first return: ${written(statements[at], source)}`;
  });
}
const INPUT_REF = "  const inputRef = useRef<HTMLInputElement>(null);\n";
type ProcessingFrame = Extract<UploadTabFrame, { readonly kind: "processing" }>;
/** U4 for this tab's upload, processing, with Remove for its owner and no live video beside it. */
const PROCESSING: ProcessingFrame = {
  kind: "processing", step: "processing", assetId: UPLOAD.assetId, fileName: UPLOAD.fileName, sizeBytes: UPLOAD.sizeBytes, startedAt: T, sent: true,
  canRemove: true, replacing: false,
};
const READY: UploadTabFrame = { kind: "ready", assetId: UPLOAD.assetId, fileName: UPLOAD.fileName, durationMs: 2_538_000, canEdit: true, done: null };
/** Puts a stand-in for the browser's input behind the tree's picker, and gives its click spy. */
function pickerOf(tree: ReactElement): jest.Mock {
  const click = jest.fn();
  (inputsIn(tree)[0] as unknown as { readonly ref: { current: unknown } }).ref.current = { click };
  return click;
}
/** Hands the tree's picker a file, as the browser does after a pick. */
const pickIn = (tree: ReactElement, file: File): void => (propsOf(inputsIn(tree)[0]).onChange as (event: unknown) => void)({ target: { files: [file], value: "C:\\fakepath\\x.mp4" } });
const clickOn = (tree: ReactElement, name: string): void => (propsOf(buttonNamed(tree, name)).onClick as () => void)();
/** Lets a resolved promise's callbacks run. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const PICK_NOTE = "  // Outside a browser there is no input behind the ref";
const PICK_REF = "  const pickRef = useRef<PickFor>(PLAIN_PICK);\n";

describe("the Upload video tab", () => {
  it("draws U1 with the server's caps", () => {
    const markup = markupOf(propsWith());
    expect(textOf(markup)).toBe([CHOOSE_FRAME.dropHere, CHOOSE_FRAME.or, CHOOSE_FRAME.choose, limitsLine(LIMITS), CHOOSE_FRAME.privacy].join(" "));
    expect(limitsLine(LIMITS)).toBe("MP4, MOV, WebM or MKV, up to 30 minutes and 16 GB.");
    // A hidden picker that takes the four containers, and a button that isn't waiting.
    expect(markup).toContain(`<input type="file" accept="${VIDEO_ACCEPT}" class="hidden"/>`);
    expect(VIDEO_ACCEPT).toBe(".mp4,.mov,.webm,.mkv,video/mp4,video/quicktime,video/webm,video/x-matroska");
    expect(markup).not.toMatch(/ disabled=""|animate-spin|role="alert"/);
    // While waiting, the button is off and spins.
    const waiting = markupOf(propsWith({ frame: { ...CHOOSE, waiting: true } }));
    expect(waiting).toMatch(/<button[^>]* disabled=""[^>]*><svg[^>]*animate-spin/);
    // U6 f above the drop zone, with its draft line only when the automatic save made the lesson.
    const tooMany = markupOf(propsWith({ frame: { ...CHOOSE, openUploads: OPEN_UPLOADS } }));
    expect(textOf(tooMany)).toBe([...OPEN_UPLOADS, CHOOSE_FRAME.dropHere, CHOOSE_FRAME.or, CHOOSE_FRAME.choose, limitsLine(LIMITS), CHOOSE_FRAME.privacy].join(" "));
    expect(tooMany).toMatch(/role="alert" class="[^"]*amber/);
    expect(textOf(markupOf(propsWith({ frame: { ...CHOOSE, openUploads: OPEN_UPLOADS }, draftMade: true })))).toContain(`${OPEN_UPLOADS[1]} ${OPEN_UPLOADS_DRAFT_LINE} ${CHOOSE_FRAME.dropHere}`);
  });

  it("hands a dropped or picked file to the wizard, and ignores drops while waiting", () => {
    const onFile = jest.fn();
    const tree = treeOf(propsWith({ onFile }));
    const zone = elementsOf(tree).find((element) => typeof propsOf(element).onDrop === "function") as ReactElement;
    const first = new File(["a"], "first.mp4", { type: "video/mp4" });
    const second = new File(["b"], "second.mp4", { type: "video/mp4" });
    const prevented = jest.fn();
    (propsOf(zone).onDragOver as (event: unknown) => void)({ preventDefault: prevented });
    (propsOf(zone).onDrop as (event: unknown) => void)({ preventDefault: prevented, dataTransfer: { files: [first, second] } });
    (propsOf(zone).onDrop as (event: unknown) => void)({ preventDefault: prevented, dataTransfer: { files: [] } });
    expect(onFile.mock.calls).toEqual([[first]]);
    expect(prevented).toHaveBeenCalledTimes(3);
    // The picker hands on its first file, then empties itself, so the same file can be picked again.
    const [input] = inputsIn(tree);
    const target = { files: [second], value: "C:\\fakepath\\second.mp4" };
    (propsOf(input).onChange as (event: unknown) => void)({ target });
    expect(onFile.mock.calls).toEqual([[first], [second]]);
    expect(target.value).toBe("");
    (propsOf(input).onChange as (event: unknown) => void)({ target: { files: [], value: "" } });
    expect(onFile).toHaveBeenCalledTimes(2);
    // The button opens the picker; with no browser input behind the ref, it does nothing.
    expect(() => (propsOf(buttonNamed(tree, CHOOSE_FRAME.choose)).onClick as () => void)()).not.toThrow();
    // With the browser's input behind the ref, it clicks that input.
    const click = jest.fn();
    (input as unknown as { readonly ref: { current: unknown } }).ref.current = { click };
    (propsOf(buttonNamed(tree, CHOOSE_FRAME.choose)).onClick as () => void)();
    expect(click).toHaveBeenCalledTimes(1);
    // While waiting, a drop still stops the browser opening the file, but picks nothing.
    const waitingFile = jest.fn();
    const waiting = treeOf(propsWith({ frame: { ...CHOOSE, waiting: true }, onFile: waitingFile }));
    const waitingZone = elementsOf(waiting).find((element) => typeof propsOf(element).onDrop === "function") as ReactElement;
    const stopped = jest.fn();
    (propsOf(waitingZone).onDrop as (event: unknown) => void)({ preventDefault: stopped, dataTransfer: { files: [first] } });
    expect([stopped.mock.calls.length, waitingFile.mock.calls.length]).toEqual([1, 0]);
  });

  it("U6 i turns choosing off", () => {
    const props = propsWith({ frame: { kind: "off" } });
    const markup = markupOf(props);
    expect(textOf(markup)).toBe(`${NOT_SAVED_FRAME.choose} ${NOT_SAVED_FRAME.hint}`);
    // Focusable, so a screen reader reaches the hint it points at; never the disabled attribute.
    const button = /<button[^>]*>/.exec(markup)?.[0] ?? "";
    expect(button).toContain('aria-disabled="true"');
    expect(button).not.toMatch(/ disabled[ =>]/);
    const describedBy = /aria-describedby="([^"]+)"/.exec(button)?.[1];
    expect(describedBy).toBeTruthy();
    expect(markup).toContain(`id="${describedBy}" class="mt-3 text-xs text-zinc-500">${NOT_SAVED_FRAME.hint}</p>`);
    // No handler, no picker and no drop words.
    const tree = treeOf(props);
    expect([handlersIn(tree), inputsIn(tree)]).toEqual([[], []]);
    expect(markup).not.toContain(CHOOSE_FRAME.dropHere);
  });

  it("U2 shows progress to screen readers", () => {
    const props = propsWith({ frame: { kind: "uploading", upload: UPLOAD } });
    const markup = markupOf(props);
    expect(markup).toContain('role="progressbar" aria-valuenow="46" aria-valuemin="0" aria-valuemax="100" aria-label="Upload progress"');
    const line = progressLine(UPLOAD, T + 205_000);
    expect(textOf(markup)).toBe([UPLOAD.fileName, UPLOADING_FRAME.chip, fileLine(UPLOAD.sizeBytes, 2538), line, UPLOADING_FRAME.cancel, UPLOADING_FRAME.keepOpen].join(" "));
    expect(line).toMatch(/^46% /);
    expect(markup).toMatch(/role="status" class="[^"]*amber[^"]*">Keep this tab open/);
    // The draft line only when the automatic save made the lesson, after the progress line and Cancel upload.
    expect(textOf(markupOf({ ...props, draftMade: true }))).toContain(`${line} ${UPLOADING_FRAME.cancel} ${UPLOADING_FRAME.draftMade} ${UPLOADING_FRAME.keepOpen}`);
    // A length the file didn't state is left out.
    expect(textOf(markupOf({ ...props, seconds: null }))).toContain(` ${fileLine(UPLOAD.sizeBytes, null)} ${line}`);
    // After a Retry, the time left counts only the bytes this run sent, from the entry's startBytes.
    const retried: UploadEntry = { ...UPLOAD, startBytes: 600 * MIB };
    const retriedLine = progressLine(retried, T + 205_000);
    expect(retriedLine).not.toBe(line);
    expect(textOf(markupOf(propsWith({ frame: { kind: "uploading", upload: retried } })))).toContain(`${retriedLine} ${UPLOADING_FRAME.cancel}`);
  });

  it("U4 lists the steps", () => {
    const processing = PROCESSING;
    const markup = markupOf(propsWith({ frame: processing }));
    const [uploaded, checked, preparing, ready] = PROCESSING_FRAME.steps;
    expect(textOf(markup)).toBe([
      "week-3-supply-chains.mp4", PROCESSING_FRAME.chip, fileLine(1400 * MIB, 2538),
      `Done: ${uploaded}`, `Done: ${checked}`, `In progress: ${preparing}`, `Not started: ${ready}`,
      startedLine(T, T + 205_000), PROCESSING_FRAME.takesAWhile, VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove,
    ].join(" "));
    expect(startedLine(T, T + 205_000)).toBe("Started 3 minutes ago.");
    expect(markup).toContain('<span class="sr-only">In progress: </span>');
    expect(markup).toMatch(/role="status"[^>]*><ol/);
    // The short "uploaded" state, and an upload this tab didn't send: no start, no length, no name or size it doesn't know.
    const elsewhere = markupOf(propsWith({ frame: { ...processing, step: "uploaded", fileName: null, sizeBytes: null, startedAt: null, sent: false, canRemove: false } }));
    expect(textOf(elsewhere)).toBe([
      PROCESSING_FRAME.chip, `Done: ${uploaded}`, `In progress: ${checked}`, `Not started: ${preparing}`, `Not started: ${ready}`, PROCESSING_FRAME.takesAWhile,
      VIDEO_BUTTONS.replace,
    ].join(" "));
    const unnamed = markupOf(propsWith({ frame: { ...processing, startedAt: null, sent: false } }));
    expect(textOf(unnamed)).toContain(`${PROCESSING_FRAME.chip} ${fileLine(1400 * MIB, null)} Done:`);
    // A Try again's render of a video this tab didn't send: started at the request, with no length, as the wizard's
    // length is the last file it chose, not this one.
    const retried = textOf(markupOf(propsWith({ frame: { ...processing, sent: false } })));
    expect(retried).toContain(`${PROCESSING_FRAME.chip} ${fileLine(1400 * MIB, null)} Done:`);
    expect(retried).toContain(`${startedLine(T, T + 205_000)} ${PROCESSING_FRAME.takesAWhile}`);
  });

  it("U5 says when learners can watch", () => {
    const ready = READY;
    const markup = markupOf(propsWith({ frame: ready }));
    // The badge on the thumbnail is for the eye; the length line reads it out.
    expect(textOf(markup)).toBe(["42:18", "week-3-supply-chains.mp4", READY_FRAME.chip, "42:18", VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove, READY_FRAME.whenPublished].join(" "));
    expect(markup).toMatch(/aria-hidden="true"><svg[^>]*lucide-play/);
    expect(markup).toMatch(/emerald[^"]*">Ready</);
    // A published lesson leaves the line out, and nothing unknown is drawn.
    expect(textOf(markupOf(propsWith({ frame: ready, lessonPublished: true })))).toBe(["42:18", "week-3-supply-chains.mp4", READY_FRAME.chip, "42:18", VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove].join(" "));
    expect(textOf(markupOf(propsWith({ frame: { kind: "ready", assetId: UPLOAD.assetId, fileName: null, durationMs: null, canEdit: true, done: null }, lessonPublished: true }))))
      .toBe(`${READY_FRAME.chip} ${VIDEO_BUTTONS.replace} ${VIDEO_BUTTONS.remove}`);
    // Edit video shows only with a handler (upload-video-tab-versions.test.ts); Preview comes with later work.
    expect(markup).not.toMatch(/1080p|Preview|Edit video/);
  });

  it("U4 says what learners keep, under the steps", () => {
    const processing = PROCESSING;
    const steps = textOf(markupOf(propsWith({ frame: processing })));
    // A YouTube lesson keeps its video, and a text or code lesson its text: a status line inside the video's
    // box, after the file and its steps, as U4's markup puts it. "ready" comes only beside a ready live video,
    // which a text or code lesson's next save switches to at once (composition a, 3.2d2).
    for (const [keeps, line] of [["youtube", KEPT_FRAME.youtube], ["text", KEPT_FRAME.text], ["ready", KEPT_FRAME.ready]] as const) {
      const markup = markupOf(propsWith({ frame: processing, keeps }));
      expect(textOf(markup)).toBe(`${steps} ${line}`);
      expect(markup.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${line}</p></div>`)).toBe(true);
    }
    // null says nothing.
    expect(textOf(markupOf(propsWith({ frame: processing, keeps: null })))).toBe(steps);
  });

  it("U5 asks for a save to switch a text or code lesson; U2 says neither", () => {
    const ready: UploadTabFrame = { kind: "ready", assetId: UPLOAD.assetId, fileName: "week-3-supply-chains.mp4", durationMs: 2_538_000, canEdit: true, done: null };
    // After the file block, published or not, so unpublished it comes after "Learners can watch it once the
    // lesson is published.", where U5's buttons will sit above it once 3.2d draws them.
    for (const lessonPublished of [false, true]) {
      const plain = textOf(markupOf(propsWith({ frame: ready, lessonPublished })));
      const markup = markupOf(propsWith({ frame: ready, lessonPublished, keeps: "ready" }));
      expect(textOf(markup)).toBe(`${plain} ${KEPT_FRAME.ready}`);
      expect(markup.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p></div>`)).toBe(true);
    }
    expect(textOf(markupOf(propsWith({ frame: ready, keeps: "ready" })))).toContain(`${READY_FRAME.whenPublished} ${KEPT_FRAME.ready}`);
    // U4's lines are for a video not ready yet, so U5 draws neither.
    const plainReady = textOf(markupOf(propsWith({ frame: ready })));
    for (const keeps of ["youtube", "text"] as const) expect(textOf(markupOf(propsWith({ frame: ready, keeps })))).toBe(plainReady);
    // U2 draws none, as the mock draws it.
    const uploading: UploadTabFrame = { kind: "uploading", upload: UPLOAD };
    const plainUploading = textOf(markupOf(propsWith({ frame: uploading })));
    for (const keeps of ["youtube", "text", "ready"] as const) expect(textOf(markupOf(propsWith({ frame: uploading, keeps })))).toBe(plainUploading);
  });

  it("U5 draws the captions slot last in its box, after the save line, and no other frame draws it", () => {
    // Last in U5's box, after the file block and its buttons (the captions mock's C1).
    const shown = markupOf(propsWith({ frame: READY, captions: SLOT }));
    expect(shown.endsWith("<div data-slot=\"captions\">CAPTIONS</div></div>")).toBe(true);
    expect(textOf(shown)).toBe(`${textOf(markupOf(propsWith({ frame: READY })))} CAPTIONS`);
    // Below the line asking for the save that switches a text or code lesson, which stays under the buttons (C1 c).
    const kept = markupOf(propsWith({ frame: READY, keeps: "ready", captions: SLOT }));
    expect(kept.endsWith(`<p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p><div data-slot="captions">CAPTIONS</div></div>`)).toBe(true);
    // Without the area, the box is as it was before the slot: the kept note is its last child.
    expect(markupOf(propsWith({ frame: READY, keeps: "ready", captions: null })).endsWith(`<p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p></div>`))
      .toBe(true);
    // Every other frame, U6 i included, draws as it does without the slot: the area shows only with a ready video (Q8).
    const asset = UPLOAD.assetId;
    const frames: readonly UploadTabFrame[] = [
      CHOOSE, { kind: "card", card: { kind: "refused", refusal: { kind: "not_video" } }, waiting: false }, { kind: "uploading", upload: UPLOAD },
      PROCESSING, { ...PROCESSING, replacing: true },
      { kind: "stopped", assetId: asset, fileName: UPLOAD.fileName, sizeBytes: UPLOAD.sizeBytes, why: "network", server: false, percent: 46 },
      { kind: "ended", assetId: asset, fileName: UPLOAD.fileName, end: "gone", waiting: false }, { kind: "failed", assetId: asset, fileName: null, sizeBytes: null },
      { kind: "tooLong", assetId: asset, fileName: null },
      {
        kind: "card", card: { kind: "conflict", other: { assetId: asset, createdAt: new Date(T).toISOString() }, chosen: { file: new File(["v"], "v.mp4"), seconds: null } },
        waiting: false,
      },
      { kind: "off" },
    ];
    expect(frames.map((frame) => [frame.kind, markupOf(propsWith({ frame, keeps: "ready", captions: SLOT })).includes("CAPTIONS")]))
      .toEqual(frames.map((frame) => [frame.kind, false]));
    // Nor does the card that stands in for U5 once Remove is chosen (3.2d4a): the area isn't this part's to draw there.
    expect(markupOf(propsWith({ frame: READY, removing: ["The video is removed when you save."], captions: SLOT }))).not.toContain("CAPTIONS");
  });

  it("the cards say what happened and what to do next", () => {
    const card = (shown: UploadTabFrame, over: Partial<UploadVideoTabProps> = {}) => {
      const props = propsWith({ frame: shown, ...over });
      return { markup: markupOf(props), tree: treeOf(props), props };
    };
    const choose = DRAFT_FAILED_CARD.chooseAnother;
    /** Choose another file, with the browser's input behind the picker's ref: [clicks on the picker, Try again calls]. */
    const chooseAnother = ({ tree, props }: ReturnType<typeof card>): readonly number[] => {
      const click = jest.fn();
      (inputsIn(tree)[0] as unknown as { readonly ref: { current: unknown } }).ref.current = { click };
      (propsOf(buttonNamed(tree, choose)).onClick as () => void)();
      return [click.mock.calls.length, (props.onRetry as jest.Mock).mock.calls.length];
    };
    // U6 a, b and c: red, with Choose another file, which opens the picker: a card has no drop zone, so
    // without it the tutor would be stuck on the card.
    const notVideo = card({ kind: "card", card: { kind: "refused", refusal: { kind: "not_video" } }, waiting: false });
    expect(textOf(notVideo.markup)).toBe([NOT_VIDEO_CARD.title, NOT_VIDEO_CARD.body, NOT_VIDEO_CARD.chooseAnother].join(" "));
    expect(notVideo.markup).toMatch(/role="alert" class="[^"]*red/);
    expect(inputsIn(notVideo.tree)).toHaveLength(1);
    expect(() => (propsOf(buttonNamed(notVideo.tree, choose)).onClick as () => void)()).not.toThrow();
    expect(chooseAnother(notVideo)).toEqual([1, 0]);
    const tooLong = card({ kind: "card", card: { kind: "refused", refusal: { kind: "too_long", seconds: 18_720 } }, waiting: false });
    expect(textOf(tooLong.markup)).toBe([...tooLongLines(18_720, LIMITS), choose].join(" "));
    expect(chooseAnother(tooLong)).toEqual([1, 0]);
    const tooBig = card({ kind: "card", card: { kind: "refused", refusal: { kind: "too_big", sizeBytes: 21 * GIB } }, waiting: false });
    expect(textOf(tooBig.markup)).toBe([...tooBigLines(21 * GIB, LIMITS), choose].join(" "));
    expect(chooseAnother(tooBig)).toEqual([1, 0]);
    // U6 j: red, with Try again first and Choose another file.
    const onRetry = jest.fn();
    const failed = card({ kind: "card", card: { kind: "draft_failed", stale: false, seconds: 2538 }, waiting: false }, { onRetry });
    expect(textOf(failed.markup)).toBe([DRAFT_FAILED_CARD.title, DRAFT_FAILED_CARD.body, DRAFT_FAILED_CARD.tryAgain, choose].join(" "));
    expect(failed.markup).toMatch(/role="alert" class="[^"]*red/);
    expect(chooseAnother(failed)).toEqual([1, 0]);
    (propsOf(buttonNamed(failed.tree, DRAFT_FAILED_CARD.tryAgain)).onClick as () => void)();
    expect(onRetry).toHaveBeenCalledTimes(1);
    // Its variant: amber, with only Reload course.
    const onReload = jest.fn();
    const stale = card({ kind: "card", card: { kind: "draft_failed", stale: true, seconds: null }, waiting: false }, { onReload });
    expect(textOf(stale.markup)).toBe([COURSE_CHANGED_CARD.title, COURSE_CHANGED_CARD.body, COURSE_CHANGED_CARD.reload].join(" "));
    expect(stale.markup).toMatch(/role="alert" class="[^"]*amber/);
    (propsOf(buttonNamed(stale.tree, COURSE_CHANGED_CARD.reload)).onClick as () => void)();
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(stale.props.onRetry).not.toHaveBeenCalled();
  });

  it("a card's picks wait while the page saves", () => {
    /** Each button the card draws, with whether it's off. */
    const buttons = (shown: UploadTabFrame) => elementsOf(treeOf(propsWith({ frame: shown })))
      .filter((element) => typeof propsOf(element).onClick === "function")
      .map((button) => [textIn(button), propsOf(button).disabled === true]);
    const choose = DRAFT_FAILED_CARD.chooseAnother;
    const notVideo = { kind: "refused", refusal: { kind: "not_video" } } as const;
    const failed = { kind: "draft_failed", stale: false, seconds: 2538 } as const;
    // Try again and Choose another file are off while the frame waits, so neither sends a draft beside
    // the page's own save; Reload course starts no save and stays on.
    expect(buttons({ kind: "card", card: notVideo, waiting: true })).toEqual([[choose, true]]);
    expect(buttons({ kind: "card", card: failed, waiting: true })).toEqual([[DRAFT_FAILED_CARD.tryAgain, true], [choose, true]]);
    expect(buttons({ kind: "card", card: { ...failed, stale: true }, waiting: true })).toEqual([[COURSE_CHANGED_CARD.reload, false]]);
    expect(buttons({ kind: "card", card: failed, waiting: false })).toEqual([[DRAFT_FAILED_CARD.tryAgain, false], [choose, false]]);
    // The browser's buttons carry it.
    const markup = markupOf(propsWith({ frame: { kind: "card", card: failed, waiting: true } }));
    expect(markup.match(/<button[^>]* disabled=""/g)).toHaveLength(2);
  });

  it("Cancel upload, U6 d, U6 e and the end cards", () => {
    const asset = UPLOAD.assetId;
    const click = (tree: ReactElement, name: string): void => (propsOf(buttonNamed(tree, name)).onClick as () => void)();
    // U2: Cancel upload, outline and small, beside the progress line, hands the upload to the wizard; off while a cancel is out.
    const onCancelUpload = jest.fn();
    const uploading = treeOf(propsWith({ frame: { kind: "uploading", upload: UPLOAD }, onCancelUpload }));
    expect(propsOf(buttonNamed(uploading, UPLOADING_FRAME.cancel))).toMatchObject({ variant: "outline", size: "sm", disabled: false });
    click(uploading, UPLOADING_FRAME.cancel);
    expect(onCancelUpload.mock.calls).toEqual([[asset]]);
    const cancelling = treeOf(propsWith({ frame: { kind: "uploading", upload: UPLOAD }, discarding: true }));
    expect(propsOf(buttonNamed(cancelling, UPLOADING_FRAME.cancel)).disabled).toBe(true);

    // U6 d: U2's box with an amber chip and an amber bar at what the server holds, then an amber alert with Retry and Cancel upload.
    const stopped: UploadTabFrame = { kind: "stopped", assetId: asset, fileName: UPLOAD.fileName, sizeBytes: UPLOAD.sizeBytes, why: "network", server: false, percent: 46 };
    const onRetryUpload = jest.fn();
    const onStoppedCancel = jest.fn();
    const network = propsWith({ frame: stopped, onRetryUpload, onCancelUpload: onStoppedCancel });
    const markup = markupOf(network);
    expect(textOf(markup)).toBe([
      UPLOAD.fileName, STOPPED_FRAME.chip, fileLine(UPLOAD.sizeBytes, 2538), STOPPED_FRAME.connection, retryLine(46), STOPPED_FRAME.retry, STOPPED_FRAME.cancel,
    ].join(" "));
    expect(markup).toContain('role="progressbar" aria-valuenow="46" aria-valuemin="0" aria-valuemax="100" aria-label="Upload progress"');
    // The mock's amber bar (progress amber), filled to what the server holds.
    expect(markup).toContain('<div class="h-full rounded-full bg-amber-400" style="width:46%"></div>');
    expect(markup).toMatch(/amber[^"]*">Stopped</);
    expect(markup).toMatch(/role="alert" class="[^"]*amber/);
    const tree = treeOf(network);
    click(tree, STOPPED_FRAME.retry);
    click(tree, STOPPED_FRAME.cancel);
    expect([onRetryUpload.mock.calls, onStoppedCancel.mock.calls]).toEqual([[[asset]], [[asset]]]);
    // Retry is the primary button, Cancel upload the ghost one, both small.
    expect([STOPPED_FRAME.retry, STOPPED_FRAME.cancel].map((name) => [propsOf(buttonNamed(tree, name)).variant ?? "primary", propsOf(buttonNamed(tree, name)).size]))
      .toEqual([["primary", "sm"], ["ghost", "sm"]]);
    // C1: a server stop's first line.
    expect(textOf(markupOf(propsWith({ frame: { ...stopped, server: true } })))).toContain(`${STOPPED_FRAME.chip} ${fileLine(UPLOAD.sizeBytes, 2538)} ${STOPPED_FRAME.server} ${retryLine(46)}`);
    // While a cancel is out, both are off.
    const busy = treeOf(propsWith({ frame: stopped, discarding: true }));
    expect([STOPPED_FRAME.retry, STOPPED_FRAME.cancel].map((name) => propsOf(buttonNamed(busy, name)).disabled)).toEqual([true, true]);
    // U6 e: the same box, with Retry only, as a DELETE would answer 401 (C2), and Y26's lines, which name no share.
    const signedOut = markupOf(propsWith({ frame: { ...stopped, why: "signed_out" } }));
    expect(textOf(signedOut)).toBe([UPLOAD.fileName, STOPPED_FRAME.chip, fileLine(UPLOAD.sizeBytes, 2538), ...SIGNED_OUT_LINES, STOPPED_FRAME.retry].join(" "));
    expect(signedOut).not.toContain(STOPPED_FRAME.cancel);
    expect(signedOut).toMatch(/role="alert" class="[^"]*amber/);

    // The end cards: OK drops the card, and Choose file or Choose another file opens the picker.
    const ended = (end: Extract<UploadTabFrame, { readonly kind: "ended" }>["end"], waiting = false): UploadTabFrame =>
      ({ kind: "ended", assetId: asset, fileName: UPLOAD.fileName, end, waiting });
    // OK and U6 h's Choose another file are small outline buttons, as the mock draws them; Choose file is a small
    // primary one, as U3's expired variant draws it.
    const cards: ReadonlyArray<readonly [end: Parameters<typeof ended>[0], tone: string, lines: readonly string[], button: string, variant: string]> = [
      ["replaced", "amber", [REPLACED_CARD.title], REPLACED_CARD.ok, "outline"],
      ["wrong_file", "red", wrongFileLines(UPLOAD.fileName), DRAFT_FAILED_CARD.chooseAnother, "outline"],
      ["rejected", "red", [REJECTED_CARD.title, REJECTED_CARD.body], REJECTED_CARD.choose, "primary"],
      ["expired", "amber", [EXPIRED_CARD.title, EXPIRED_CARD.body], EXPIRED_CARD.choose, "primary"],
      ["gone", "red", [GONE_CARD.title, GONE_CARD.body], GONE_CARD.choose, "primary"],
      ["not_allowed", "red", [NOT_ALLOWED_CARD.title, NOT_ALLOWED_CARD.body], NOT_ALLOWED_CARD.ok, "outline"],
      ["other", "red", [ENDED_CARD.title, ENDED_CARD.body], ENDED_CARD.choose, "primary"],
    ];
    for (const [end, tone, lines, button, variant] of cards) {
      const onDismiss = jest.fn();
      const props = propsWith({ frame: ended(end), onDismiss });
      const card = markupOf(props);
      expect([end, textOf(card), new RegExp(`role="alert" class="[^"]*${tone}`).test(card)]).toEqual([end, [...lines, button].join(" "), true]);
      const cardTree = treeOf(props);
      const drawn = propsOf(buttonNamed(cardTree, button));
      expect([end, drawn.variant ?? "primary", drawn.size]).toEqual([end, variant, "sm"]);
      const picker = jest.fn();
      (inputsIn(cardTree)[0] as unknown as { readonly ref: { current: unknown } }).ref.current = { click: picker };
      click(cardTree, button);
      const dismisses = button === REPLACED_CARD.ok;
      expect([end, onDismiss.mock.calls, picker.mock.calls.length]).toEqual([end, dismisses ? [[asset]] : [], dismisses ? 0 : 1]);
      // While the frame waits a pick is off; OK picks nothing, so it stays on.
      expect([end, propsOf(buttonNamed(treeOf(propsWith({ frame: ended(end, true) })), button)).disabled === true]).toEqual([end, !dismisses]);
    }

    // The hidden picker is in every frame but U6 i, so a button in any frame can open it, and its pick hands the file on.
    const conflict: UploadTabFrame = {
      kind: "card", card: { kind: "conflict", other: { assetId: asset, createdAt: new Date(T).toISOString() }, chosen: { file: new File(["v"], "v.mp4"), seconds: null } },
      waiting: false,
    };
    const frames: readonly UploadTabFrame[] = [
      CHOOSE, { kind: "card", card: { kind: "refused", refusal: { kind: "not_video" } }, waiting: false }, { kind: "uploading", upload: UPLOAD },
      PROCESSING, READY, stopped, ended("gone"), { kind: "failed", assetId: asset, fileName: null, sizeBytes: null }, { kind: "tooLong", assetId: asset, fileName: null },
      conflict,
    ];
    expect(frames.map((shown) => [shown.kind, inputsIn(treeOf(propsWith({ frame: shown }))).length])).toEqual(frames.map((shown) => [shown.kind, 1]));
    expect(inputsIn(treeOf(propsWith({ frame: { kind: "off" } })))).toHaveLength(0);
    const onFile = jest.fn();
    const [input] = inputsIn(treeOf(propsWith({ frame: ended("gone"), onFile })));
    const again = new File(["v"], "again.mp4", { type: "video/mp4" });
    (propsOf(input).onChange as (event: unknown) => void)({ target: { files: [again], value: "C:\\fakepath\\again.mp4" } });
    expect(onFile.mock.calls).toEqual([[again]]);
  });

  it("U4 and U5 buttons", () => {
    const asset = UPLOAD.assetId;
    const onRemove = jest.fn();
    const askReplace = jest.fn(async () => true);
    const tree = treeOf(propsWith({ frame: PROCESSING, onRemove, askReplace }));
    // U4: Replace video, outline and small, then Remove, ghost and small with the bin, inside the file block after the steps.
    const shape = (button: ReactElement) => [propsOf(button).variant, propsOf(button).size, elementsOf(button).some((element) => element.type === Trash2)];
    expect([shape(buttonNamed(tree, VIDEO_BUTTONS.replace)), shape(buttonNamed(tree, VIDEO_BUTTONS.remove))]).toEqual([["outline", "sm", false], ["ghost", "sm", true]]);
    const markup = markupOf(propsWith({ frame: PROCESSING }));
    expect(textOf(markup)).toMatch(new RegExp(`${PROCESSING_FRAME.takesAWhile} ${VIDEO_BUTTONS.replace} ${VIDEO_BUTTONS.remove}$`));
    expect(markup).toMatch(/<\/ol><p[^>]*>[^<]*<\/p><\/div><div class="mt-3 flex flex-wrap gap-2"><button/);
    // Remove drops the upload at once, with no question (U5's note: in U4 the video isn't live yet).
    clickOn(tree, VIDEO_BUTTONS.remove);
    expect([onRemove.mock.calls, askReplace.mock.calls.length]).toEqual([[[asset]], 0]);
    // C23: Remove shows only for the upload's owner, or the tab that sent it; Replace video for any manager.
    const notMine = treeOf(propsWith({ frame: { ...PROCESSING, canRemove: false } }));
    expect(elementsOf(notMine).filter((element) => typeof propsOf(element).onClick === "function").map((button) => textIn(button))).toEqual([VIDEO_BUTTONS.replace]);
    // Both wait while the tab is busy (a pick, a save or Try again) or a cancel is out.
    for (const over of [{ busy: true }, { discarding: true }]) {
      const waiting = treeOf(propsWith({ frame: PROCESSING, ...over }));
      expect([VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove].map((name) => propsOf(buttonNamed(waiting, name)).disabled)).toEqual([true, true]);
    }
    expect([VIDEO_BUTTONS.replace, VIDEO_BUTTONS.remove].map((name) => propsOf(buttonNamed(tree, name)).disabled)).toEqual([false, false]);
    // U5: Replace video after the file head, before "Learners can watch it once the lesson is published.", waiting as U4's does.
    const ready = markupOf(propsWith({ frame: READY }));
    expect(textOf(ready)).toContain(`42:18 ${VIDEO_BUTTONS.replace} ${VIDEO_BUTTONS.remove} ${READY_FRAME.whenPublished}`);
    expect(propsOf(buttonNamed(treeOf(propsWith({ frame: READY })), VIDEO_BUTTONS.replace))).toMatchObject({ variant: "outline", size: "sm", disabled: false });
    expect(propsOf(buttonNamed(treeOf(propsWith({ frame: READY, busy: true })), VIDEO_BUTTONS.replace)).disabled).toBe(true);
  });

  it("Replace asks before the picker", async () => {
    const asset = UPLOAD.assetId;
    const picked = new File(["v"], "week-3-supply-chains-v2.mp4", { type: "video/mp4" });
    /** Replace video, with U6 m answering as given: how often the picker opened, and what the pick handed on. */
    async function replaceWith(frame: UploadTabFrame, answer: boolean) {
      const askReplace = jest.fn(async () => answer);
      const onReplaceFile = jest.fn();
      const onFile = jest.fn();
      const tree = treeOf(propsWith({ frame, askReplace, onReplaceFile, onFile }));
      const click = pickerOf(tree);
      clickOn(tree, VIDEO_BUTTONS.replace);
      // The picker waits for the answer.
      const before = click.mock.calls.length;
      await flush();
      if (click.mock.calls.length > 0) pickIn(tree, picked);
      return { asked: askReplace.mock.calls.length, before, clicks: click.mock.calls.length, replaced: onReplaceFile.mock.calls, plain: onFile.mock.calls };
    }
    // "Keep the current video": the picker never opens.
    expect(await replaceWith(PROCESSING, false)).toEqual({ asked: 1, before: 0, clicks: 0, replaced: [], plain: [] });
    // "Replace": it opens once, and the file replaces the upload U4 shows, with U6 m asked already.
    expect(await replaceWith(PROCESSING, true)).toEqual({ asked: 1, before: 0, clicks: 1, replaced: [[picked, asset, true]], plain: [] });
    // U5 shows no pending upload, so the file replaces none; the live video is replaced once the new one is ready.
    expect(await replaceWith(READY, true)).toEqual({ asked: 1, before: 0, clicks: 1, replaced: [[picked, null, true]], plain: [] });
    // A plain pick button opens the picker for a plain pick, which the wizard words and replaces as before.
    const onFile = jest.fn();
    const onReplaceFile = jest.fn();
    const plain = treeOf(propsWith({ frame: CHOOSE, onFile, onReplaceFile }));
    const click = pickerOf(plain);
    clickOn(plain, CHOOSE_FRAME.choose);
    pickIn(plain, picked);
    expect([click.mock.calls.length, onFile.mock.calls, onReplaceFile.mock.calls]).toEqual([1, [[picked]], []]);
  });

  it("a plain pick button says so first, so a replacement never outlives a picker closed with no file", async () => {
    // The wizard keeps the tab mounted while its frame changes, and React keeps the tab's refs between renders, so the
    // two trees here share them: each useRef call hands back the ref made by the same call of the first render.
    const react = jest.requireActual<typeof React>("react");
    const refs: Array<{ current: unknown }> = [];
    let next = 0;
    const kept = jest.spyOn(react, "useRef").mockImplementation(((initial: unknown) => {
      refs[next] ??= { current: initial };
      next += 1;
      return refs[next - 1];
    }) as unknown as typeof React.useRef);
    try {
      // U5: Replace video, answered Replace, then the picker is closed with no file chosen.
      const ready = treeOf(propsWith({ frame: READY, askReplace: jest.fn(async () => true) }));
      const click = pickerOf(ready);
      clickOn(ready, VIDEO_BUTTONS.replace);
      await flush();
      // The live video goes, from elsewhere, so U1 shows, on the same refs: its pick is a plain one.
      next = 0;
      const onFile = jest.fn();
      const onReplaceFile = jest.fn();
      const choose = treeOf(propsWith({ frame: CHOOSE, onFile, onReplaceFile }));
      const picked = new File(["v"], "week-3-supply-chains-v2.mp4", { type: "video/mp4" });
      clickOn(choose, CHOOSE_FRAME.choose);
      pickIn(choose, picked);
      expect([refs.length, click.mock.calls.length, onFile.mock.calls, onReplaceFile.mock.calls]).toEqual([2, 2, [[picked]], []]);
    } finally {
      kept.mockRestore();
    }
  });

  it("U6 g, U6 b and U6 k", () => {
    const asset = UPLOAD.assetId;
    const picked = new File(["v"], "week-3-supply-chains.mov", { type: "video/quicktime" });
    // U6 g: the file's box with a red Failed chip and its size, then a red alert with Try again (primary) and Choose another file.
    const failed: UploadTabFrame = { kind: "failed", assetId: asset, fileName: UPLOAD.fileName, sizeBytes: UPLOAD.sizeBytes };
    const onTryAgain = jest.fn();
    const onReplaceFile = jest.fn();
    const markup = markupOf(propsWith({ frame: failed }));
    expect(textOf(markup)).toBe([
      UPLOAD.fileName, FAILED_FRAME.chip, fileLine(UPLOAD.sizeBytes, null), FAILED_FRAME.title, FAILED_FRAME.body, FAILED_FRAME.tryAgain, FAILED_FRAME.chooseAnother,
    ].join(" "));
    expect(markup).toMatch(/red[^"]*">Failed</);
    expect(markup).toMatch(/role="alert" class="[^"]*red/);
    const tree = treeOf(propsWith({ frame: failed, onTryAgain, onReplaceFile }));
    expect([FAILED_FRAME.tryAgain, FAILED_FRAME.chooseAnother].map((name) => [propsOf(buttonNamed(tree, name)).variant ?? "primary", propsOf(buttonNamed(tree, name)).size]))
      .toEqual([["primary", "sm"], ["outline", "sm"]]);
    clickOn(tree, FAILED_FRAME.tryAgain);
    expect(onTryAgain.mock.calls).toEqual([[asset]]);
    // Choose another file replaces the failed upload; U6 m asks only for a video learners would switch from (the wizard's call).
    const click = pickerOf(tree);
    clickOn(tree, FAILED_FRAME.chooseAnother);
    pickIn(tree, picked);
    expect([click.mock.calls.length, onReplaceFile.mock.calls]).toEqual([1, [[picked, asset, false]]]);
    const busy = treeOf(propsWith({ frame: failed, busy: true }));
    expect([FAILED_FRAME.tryAgain, FAILED_FRAME.chooseAnother].map((name) => propsOf(buttonNamed(busy, name)).disabled)).toEqual([true, true]);
    // U6 b after processing: C18, then U6 b's second line from the limits, red, with Choose another file replacing the upload.
    const tooLong: UploadTabFrame = { kind: "tooLong", assetId: asset, fileName: UPLOAD.fileName };
    const tooLongMarkup = markupOf(propsWith({ frame: tooLong }));
    expect(textOf(tooLongMarkup)).toBe([...tooLongAfterLines(LIMITS), DRAFT_FAILED_CARD.chooseAnother].join(" "));
    expect(tooLongMarkup).toMatch(/role="alert" class="[^"]*red/);
    const onTooLongFile = jest.fn();
    const tooLongTree = treeOf(propsWith({ frame: tooLong, onReplaceFile: onTooLongFile }));
    expect(propsOf(buttonNamed(tooLongTree, DRAFT_FAILED_CARD.chooseAnother))).toMatchObject({ variant: "outline", size: "sm", disabled: false });
    const tooLongClick = pickerOf(tooLongTree);
    clickOn(tooLongTree, DRAFT_FAILED_CARD.chooseAnother);
    pickIn(tooLongTree, picked);
    expect([tooLongClick.mock.calls.length, onTooLongFile.mock.calls]).toEqual([1, [[picked, asset, false]]]);
    expect(propsOf(buttonNamed(treeOf(propsWith({ frame: tooLong, busy: true })), DRAFT_FAILED_CARD.chooseAnother)).disabled).toBe(true);
    // U6 k: amber, Replace it with this file (primary) with the chosen file, then Keep the other one (outline), which drops it.
    const other = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
    const createdAt = new Date(T - 3 * 3_600_000).toISOString();
    const chosen = { file: picked, seconds: 2538 };
    const conflict = (waiting: boolean): UploadTabFrame => ({ kind: "card", card: { kind: "conflict", other: { assetId: other, createdAt }, chosen }, waiting });
    const onReplaceOther = jest.fn();
    const onKeepOther = jest.fn();
    const card = markupOf(propsWith({ frame: conflict(false) }));
    expect(textOf(card)).toBe([conflictLine(createdAt, T + 205_000), CONFLICT_CARD.replace, CONFLICT_CARD.keep].join(" "));
    expect(card).toMatch(/role="alert" class="[^"]*amber/);
    const cardTree = treeOf(propsWith({ frame: conflict(false), onReplaceOther, onKeepOther }));
    expect([CONFLICT_CARD.replace, CONFLICT_CARD.keep].map((name) => [propsOf(buttonNamed(cardTree, name)).variant ?? "primary", propsOf(buttonNamed(cardTree, name)).size]))
      .toEqual([["primary", "sm"], ["outline", "sm"]]);
    clickOn(cardTree, CONFLICT_CARD.replace);
    clickOn(cardTree, CONFLICT_CARD.keep);
    expect([onReplaceOther.mock.calls, onKeepOther.mock.calls.length]).toEqual([[[chosen, other]], 1]);
    expect(onReplaceOther.mock.calls[0][0]).toBe(chosen);
    // Its replace waits as U1's picks do; keeping the other one starts nothing, so it stays on.
    const waitingCard = treeOf(propsWith({ frame: conflict(true) }));
    expect([CONFLICT_CARD.replace, CONFLICT_CARD.keep].map((name) => propsOf(buttonNamed(waitingCard, name)).disabled === true)).toEqual([true, false]);
  });

  it("U4 beside a ready live video: a text or code lesson's save switches it; an uploaded-video lesson's learners switch, and Remove reads Cancel", () => {
    const asset = UPLOAD.assetId;
    const replacing: ProcessingFrame = { ...PROCESSING, replacing: true };
    // U4's text up to its buttons.
    const plain = textOf(markupOf(propsWith({ frame: PROCESSING })));
    const buttons = `${VIDEO_BUTTONS.replace} ${VIDEO_BUTTONS.remove}`;
    expect(plain.endsWith(buttons)).toBe(true);
    const head = plain.slice(0, -buttons.length).trim();
    // (a) A text or code lesson: its next save switches it to the live video at once, so U5's line shows under the steps.
    const text = markupOf(propsWith({ frame: replacing, keeps: "ready" }));
    expect(textOf(text)).toBe(`${head} ${VIDEO_BUTTONS.replace} ${VIDEO_BUTTONS.remove} ${KEPT_FRAME.ready}`);
    expect(text.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${KEPT_FRAME.ready}</p></div>`)).toBe(true);
    // (b) An uploaded-video lesson: U5b's line, and its Cancel for Remove, so Remove isn't read as removing the live video.
    const onRemove = jest.fn();
    const props = propsWith({ frame: replacing, keeps: null, onRemove });
    const video = markupOf(props);
    expect(textOf(video)).toBe(`${head} ${VIDEO_BUTTONS.replace} ${REPLACEMENT_FRAME.cancel} ${REPLACEMENT_FRAME.switches}`);
    // React writes the apostrophe as an entity.
    expect(video.endsWith(`</div></div><p role="status" class="${KEPT_NOTE}">${REPLACEMENT_FRAME.switches.replace("'", "&#x27;")}</p></div>`)).toBe(true);
    const tree = treeOf(props);
    const cancel = buttonNamed(tree, REPLACEMENT_FRAME.cancel);
    expect([propsOf(cancel).variant, propsOf(cancel).size, elementsOf(cancel).some((element) => element.type === Trash2)]).toEqual(["ghost", "sm", false]);
    clickOn(tree, REPLACEMENT_FRAME.cancel);
    expect(onRemove.mock.calls).toEqual([[asset]]);
    // Without a live video beside it, U4 is as before; and a YouTube or text lesson's own line wins, as its save keeps what learners see.
    expect(textOf(markupOf(propsWith({ frame: PROCESSING, keeps: null })))).toBe(`${head} ${VIDEO_BUTTONS.replace} ${VIDEO_BUTTONS.remove}`);
    for (const keeps of ["youtube", "text"] as const) {
      expect(textOf(markupOf(propsWith({ frame: replacing, keeps })))).toBe(`${head} ${VIDEO_BUTTONS.replace} ${VIDEO_BUTTONS.remove} ${KEPT_FRAME[keeps]}`);
    }
    // Remove still shows only for the upload's owner (C23), as Cancel too.
    expect(textOf(markupOf(propsWith({ frame: { ...PROCESSING, replacing: true, canRemove: false }, keeps: null })))).toBe(`${head} ${VIDEO_BUTTONS.replace} ${REPLACEMENT_FRAME.switches}`);
  });

  it("firstFile takes the first dropped file", () => {
    const first = new File(["a"], "first.mp4");
    expect(firstFile({ files: [first, new File(["b"], "second.mp4")] })).toBe(first);
    expect(firstFile({ files: [] })).toBeNull();
    expect(firstFile(null)).toBeNull();
  });

  it("calls its hooks on every render, before any frame returns", () => {
    // React needs the same hooks in the same order on every render, and the frame changes between
    // renders (U1 becomes U2 as an upload starts). Static markup draws each frame once and can't see
    // that, so this reads the file.
    const hooks = [
      "before the first return: const inputRef = useRef<HTMLInputElement>(null);",
      "before the first return: const pickRef = useRef<PickFor>(PLAIN_PICK);",
      "before the first return: const hintId = useId();",
    ];
    expect(hooksOf(parsePage(TAB))).toEqual(hooks);
    // Moved down beside pick, where it's used, the ref would be made for U1 and the cards only, and React
    // would stop the wizard when a pick's start turns U1 into U2.
    expect(hooksOf(mutated(TAB, [[INPUT_REF, ""], [PICK_NOTE, `${INPUT_REF}${PICK_NOTE}`]])))
      .toEqual([hooks[1], hooks[2], "after the first return: const inputRef = useRef<HTMLInputElement>(null);"]);
    // So would the picker's purpose, which every picker button sets before it opens the picker (3.2d2).
    expect(hooksOf(mutated(TAB, [[PICK_REF, ""], [PICK_NOTE, `${PICK_REF}${PICK_NOTE}`]])))
      .toEqual([hooks[0], hooks[2], "after the first return: const pickRef = useRef<PickFor>(PLAIN_PICK);"]);
    // A hook in one frame's part would run only while that frame shows.
    expect(hooksOf(mutated(TAB, [["  const percent = uploadedPercent(upload);", "  const [percent] = useState(uploadedPercent(upload));"]])))
      .toEqual(["in uploadingView", ...hooks]);
  });
});
