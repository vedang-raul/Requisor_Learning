// What a lesson save sends for its video, and what step 2's publish row says (plan task 3.2c; plan 3.2's
// "What the save sends for the video" and "The publish gate", decision 23; approved U4, U5 and U7). The
// wizard asks lessonVideoSave once per render and every line that needs the answer reads it, so the rules
// are tested here; tutor-lesson-video-wiring.test.ts pins the page's lines. Lessons are built as course
// reads give them and statuses as the uploads provider keeps them, all made up: nothing calls the network.
// Plan task 3.3a: with lecture video on, the Record tab saves as the Upload tab does. Plan task 3.2d4a: a save that
// removes the lesson's uploaded video sends removeVideo, and that video stops counting.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PictureLesson } from "@/lib/courses/lesson-list-video";
import { lessonVideoSave, transcriptToSave, LESSON_VIDEO_WORDS as W, type LessonVideoInput, type VideoTab } from "@/lib/courses/lesson-video";
import type { LessonStatus, LiveVideo, PendingUpload } from "@/lib/uploads/types";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

const ID = "intro-course-lesson-1";
/** The lesson's saved YouTube video. */
const SAVED_ID = "dQw4w9WgXcQ";
/** A link typed in the wizard since. */
const TYPED_ID = "M7lc1UVf-VE";
const FILE_URL = "/api/resources/0123456789abcdef0123456789abcdef";
const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const DASH = String.fromCharCode(0x2014);
const TABS: readonly VideoTab[] = ["youtube", "upload", "edit", "ai", "text", "code"];

type Entry = NonNullable<LessonVideoInput["entry"]>;
type Content = LessonVideoInput["content"];

/** A saved lesson, as a course read gives it. */
const saved = (changes: Partial<PictureLesson> = {}): PictureLesson => ({ id: ID, format: "video", youtubeId: PLACEHOLDER_VIDEO, ...changes });
const YOUTUBE = saved({ youtubeId: SAVED_ID });
/** A video lesson saved with no video: the automatic save's draft, or a lesson saved with no link. */
const PLACEHOLDER = saved();
const READING = saved({ format: "reading", youtubeId: "" });
const CODE = saved({ format: "code-tutorial", youtubeId: "" });
const READY_MEDIA = Object.freeze({ status: "ready", hasCaptions: false } as const);
/** A ready uploaded video, as a course read gives it: the placeholder id beside ready media. */
const UPLOADED = saved({ media: READY_MEDIA });

const live = (over: Partial<LiveVideo> = {}): LiveVideo => ({
  status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 2_538_000, assetId: "2d3e4f50-6172-4c83-9d94-e5f607182930", newVersion: null,
  edited: false, canEdit: true, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null, ...over,
});
const pending = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  assetId: "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607", status: "processing", renderStatus: "submitted", error: null, source: "file",
  fileName: "lecture.mp4", sizeBytes: 3000, uploadedBytes: 3000, createdAt: "2026-12-05T11:59:00.000Z", expired: false, mine: true, ...over,
});
const statusOf = (shown: LiveVideo | null, waiting: PendingUpload | null = null): LessonStatus =>
  ({ lesson: { title: "Week 1", courseTitle: "Intro" }, live: shown, pending: waiting });
/** The lesson after a read that answered 200, as the uploads provider keeps it. */
const answered = (status: LessonStatus): Entry => ({ status, sentAt: T, missing: false });
/** After a read that answered 404: the server has no such lesson, so no video either. */
const MISSING: Entry = { status: null, sentAt: T, missing: true };
/** Before any read answered. */
const UNREAD: Entry = { status: null, sentAt: null, missing: false };
const LIVE = answered(statusOf(live()));
const PROCESSING = answered(statusOf(null, pending()));
/** A replacement processing beside the ready live video. */
const REPLACING = answered(statusOf(live(), pending()));

const EMPTY: Content = { body: "", bodyFileUrl: undefined, starterCode: "", language: "python" };
const NOTES: Content = { ...EMPTY, body: "  Notes for learners  " };
const DOCUMENT: Content = { ...EMPTY, bodyFileUrl: FILE_URL };
const STARTER: Content = { ...EMPTY, starterCode: "  print(1)  ", language: "javascript" };

const input = (over: Partial<LessonVideoInput> = {}): LessonVideoInput => ({
  tab: "upload", uploadOn: true, allowUploads: true, saved: null, entry: null, answeredSince: 0, detectedId: null, onItsWay: false, remove: false,
  content: EMPTY, ...over,
});
const save = (over: Partial<LessonVideoInput> = {}) => lessonVideoSave(input(over));
/** A case as its failure names it. */
const named = (given: LessonVideoInput): string => JSON.stringify({ ...given, saved: given.saved?.format ?? given.saved });

const TODAY_REFUSAL = `Add a YouTube video, write a text lesson, or write a code tutorial (step 2) before publishing ${DASH} or save it as a draft.`;

/**
 * What today's page saved, counted and said (page.tsx:1584, 1713, 1738, 1779, 1790-1804, 2006 and 2063,
 * before 3.2c), which lecture video off keeps: the tab alone picks the format, and nothing reads uploads.
 */
function today(tab: VideoTab, detectedId: string | null, content: Content) {
  const format = tab === "text" ? "reading" : tab === "code" ? "code-tutorial" : "video";
  // The page detects a link only for a video (page.tsx:1713).
  const detected = format === "video" ? detectedId : null;
  const body = content.body.trim();
  const starterCode = content.starterCode.trim();
  const contentOk = format === "video" ? Boolean(detected) : format === "code-tutorial" ? Boolean(body || starterCode) : Boolean(body || content.bodyFileUrl);
  return {
    choice: tab === "text" || tab === "code" ? tab : "link",
    lesson: {
      format,
      youtubeId: format === "video" ? detected ?? PLACEHOLDER_VIDEO : "",
      body: body ? body : undefined,
      bodyFileUrl: format === "reading" && !body ? content.bodyFileUrl : undefined,
      starterCode: format === "code-tutorial" && starterCode ? starterCode : undefined,
      language: format === "code-tutorial" ? content.language : undefined,
    },
    upload: null,
    contentOk,
    transcript: format === "video" ? "send" : "clear",
    row: { label: contentOk ? (format === "video" ? "YouTube video" : "Text lesson") : "Video or text content", waiting: false },
    refusal: TODAY_REFUSAL,
    keeps: null,
  };
}

describe("what a lesson save sends for its video", () => {
  it("with lecture video off, every tab saves, counts and words step 2 as today", () => {
    // Saved media and a ready status are both ignored, and so is a video on its way: with lecture video
    // off the wizard knows nothing of uploads.
    const cases = TABS.flatMap((tab) => [null, YOUTUBE, PLACEHOLDER, READING, CODE, UPLOADED].flatMap((lesson) =>
      [null, UNREAD, MISSING, LIVE, PROCESSING].flatMap((entry) => [null, TYPED_ID].flatMap((detectedId) =>
        [false, true].flatMap((onItsWay) => [EMPTY, NOTES, DOCUMENT, STARTER].map((content) =>
          input({ tab, uploadOn: false, saved: lesson, entry, detectedId, onItsWay, content })))))));
    expect(cases).toHaveLength(2880);
    for (const given of cases) expect([named(given), lessonVideoSave(given)]).toEqual([named(given), today(given.tab, given.detectedId, given.content)]);
  });

  it("the link tab sends the detected id or the placeholder, and never orders a removal", () => {
    // The detected id over the saved one, or the placeholder when no link reads.
    expect(save({ tab: "youtube", saved: YOUTUBE, detectedId: TYPED_ID })).toMatchObject({
      choice: "link", lesson: { format: "video", youtubeId: TYPED_ID }, upload: null, contentOk: true, row: { label: "YouTube video", waiting: false },
    });
    expect(save({ tab: "youtube", saved: YOUTUBE })).toMatchObject({ lesson: { format: "video", youtubeId: PLACEHOLDER_VIDEO }, contentOk: false });
    expect(save({ tab: "youtube" }).lesson).toMatchObject({ format: "video", youtubeId: PLACEHOLDER_VIDEO });
    // From a text lesson too, as today's switch to video: the body stays as the reading below the video, and
    // the document, starter code and language drop, which the course save allows only for their own formats.
    expect(save({ tab: "youtube", saved: READING, detectedId: TYPED_ID, content: { ...NOTES, bodyFileUrl: FILE_URL, starterCode: "print(1)" } }).lesson)
      .toEqual({ format: "video", youtubeId: TYPED_ID, body: "Notes for learners", bodyFileUrl: undefined, starterCode: undefined, language: undefined });
    // Over a ready upload, the id is stored, but course reads mask it, so learners keep the upload: the row
    // names the upload, and the save clears the transcript, which would describe a video nobody sees.
    expect(save({ tab: "youtube", saved: UPLOADED, entry: LIVE, detectedId: TYPED_ID })).toMatchObject({
      choice: "link", lesson: { format: "video", youtubeId: TYPED_ID }, upload: { source: "file" }, contentOk: true, transcript: "clear",
      row: { label: "Uploaded video", waiting: false },
    });
    // With no link at all, the ready upload still counts.
    expect(save({ tab: "youtube", saved: UPLOADED, entry: LIVE })).toMatchObject({ lesson: { youtubeId: PLACEHOLDER_VIDEO }, contentOk: true, row: { label: "Uploaded video" } });
    // 3.2c never sends removeVideo: only 3.2d's confirmed switch or Remove will.
    const fields = ["body", "bodyFileUrl", "format", "language", "starterCode", "youtubeId"];
    for (const given of [{ saved: UPLOADED, entry: LIVE }, { saved: YOUTUBE, entry: PROCESSING }, { saved: null, entry: null }]) {
      for (const tab of TABS) expect(Object.keys(save({ ...given, tab, detectedId: TYPED_ID }).lesson).sort()).toEqual(fields);
    }
  });

  it("the Upload tab keeps the lesson's saved video until its upload is live", () => {
    // Plan 3.2's four cases (1062), each saved from the Upload tab with a first video on its way. A published
    // reading lesson made from a document keeps its document.
    const published = { ...READING, published: true };
    expect(save({ saved: published, entry: PROCESSING, content: DOCUMENT })).toMatchObject({
      choice: "upload", upload: null, contentOk: true, transcript: "clear", row: { label: "Text lesson", waiting: false },
    });
    expect(save({ saved: published, entry: PROCESSING, content: DOCUMENT }).lesson)
      .toEqual({ format: "reading", youtubeId: "", body: undefined, bodyFileUrl: FILE_URL, starterCode: undefined, language: undefined });
    // A code tutorial keeps its starter code and language, with its text.
    expect(save({ saved: CODE, entry: PROCESSING, content: { ...STARTER, body: "# Loops" } }).lesson)
      .toEqual({ format: "code-tutorial", youtubeId: "", body: "# Loops", bodyFileUrl: undefined, starterCode: "print(1)", language: "javascript" });
    // An edit to the text is kept: the fields come from the wizard. A typed text replaces the document, as today.
    expect(save({ saved: READING, entry: PROCESSING, content: { ...NOTES, bodyFileUrl: FILE_URL } }).lesson)
      .toEqual({ format: "reading", youtubeId: "", body: "Notes for learners", bodyFileUrl: undefined, starterCode: undefined, language: undefined });
    // A YouTube lesson keeps its saved id, even after another link was typed and then left for the Upload tab.
    expect(save({ saved: YOUTUBE, entry: PROCESSING, detectedId: TYPED_ID, content: NOTES })).toMatchObject({
      lesson: { format: "video", youtubeId: SAVED_ID, body: "Notes for learners" }, upload: null, contentOk: true, transcript: "keep",
      row: { label: "YouTube video", waiting: false },
    });
    // An old video lesson saved with no format is a YouTube lesson too.
    expect(save({ saved: saved({ format: undefined, youtubeId: SAVED_ID }), entry: PROCESSING }).lesson).toMatchObject({ format: "video", youtubeId: SAVED_ID });
    // A lesson never saved, or saved with no video, has only the placeholder to keep.
    for (const lesson of [null, PLACEHOLDER, saved({ youtubeId: "" })]) {
      expect(save({ saved: lesson, entry: PROCESSING, detectedId: TYPED_ID })).toMatchObject({
        lesson: { format: "video", youtubeId: PLACEHOLDER_VIDEO }, upload: null, contentOk: false, transcript: "keep",
      });
    }
    // The same with no upload, before a read answers, after a 404, and while an upload waits for its parts.
    const waiting = [null, UNREAD, MISSING, answered(statusOf(null)), answered(statusOf(null, pending({ status: "uploading" })))];
    expect(waiting.map((entry) => save({ saved: YOUTUBE, entry, detectedId: TYPED_ID }).lesson.youtubeId)).toEqual(waiting.map(() => SAVED_ID));
    expect(waiting.map((entry) => save({ saved: CODE, entry, content: STARTER }).lesson.format)).toEqual(waiting.map(() => "code-tutorial"));
  });

  it("the Upload tab switches the lesson to video once its upload is live", () => {
    // A text lesson becomes a video lesson, its text the reading below the video (decision 9).
    expect(save({ saved: READING, entry: LIVE, content: { ...NOTES, bodyFileUrl: FILE_URL } })).toEqual({
      choice: "upload",
      lesson: { format: "video", youtubeId: PLACEHOLDER_VIDEO, body: "Notes for learners", bodyFileUrl: undefined, starterCode: undefined, language: undefined },
      upload: { source: "file" },
      contentOk: true,
      transcript: "clear",
      row: { label: "Uploaded video", waiting: false },
      refusal: W.refused,
      keeps: "ready",
    });
    // A code tutorial drops its starter code and language, as today's switch to video does.
    expect(save({ saved: CODE, entry: LIVE, content: STARTER }).lesson)
      .toEqual({ format: "video", youtubeId: PLACEHOLDER_VIDEO, body: undefined, bodyFileUrl: undefined, starterCode: undefined, language: undefined });
    // A YouTube lesson's learners already watch the upload, as course reads mask the id: the save says so.
    expect(save({ saved: YOUTUBE, entry: answered(statusOf(live({ source: "recording" }))), detectedId: TYPED_ID })).toMatchObject({
      lesson: { format: "video", youtubeId: PLACEHOLDER_VIDEO }, upload: { source: "recording" }, contentOk: true, row: { label: "Recorded video" },
    });
    // A replacement on its way doesn't stop it: the live video is still ready.
    expect(save({ saved: READING, entry: REPLACING, onItsWay: true })).toMatchObject({ lesson: { format: "video" }, upload: { source: "file" }, contentOk: true });
  });

  it("a status read decides whether the upload is ready; before one answers, the course read does", () => {
    // A read that answered with no live video beats the course read's media.
    expect(save({ saved: UPLOADED, entry: answered(statusOf(null)) })).toMatchObject({ upload: null, contentOk: false, row: { label: "Video or text content" } });
    // So does a read that answered 404: the server has no such lesson, so no video for it to play.
    expect(save({ saved: UPLOADED, entry: MISSING })).toMatchObject({ upload: null, contentOk: false });
    expect(save({ tab: "youtube", saved: UPLOADED, entry: MISSING })).toMatchObject({ upload: null, row: { label: "Video or text content" } });
    // A 404 wins over any status beside it: the store clears the status on a 404 (uploads-store.ts:86-87), but the rule doesn't lean on that.
    expect(save({ saved: PLACEHOLDER, entry: { ...LIVE, missing: true } })).toMatchObject({ upload: null, contentOk: false });
    // A live video counts only once it's ready: quarantined, deleting and the rest don't.
    const notReady = ["processing", "failed", "rejected", "quarantined", "deleting", "deleted"] as const;
    expect(notReady.map((status) => save({ saved: UPLOADED, entry: answered(statusOf(live({ status }))) }).upload)).toEqual(notReady.map(() => null));
    expect(save({ entry: LIVE, saved: PLACEHOLDER }).upload).toEqual({ source: "file" });
    expect(save({ entry: answered(statusOf(live({ source: "recording" }))), saved: PLACEHOLDER }).upload).toEqual({ source: "recording" });
    // Before a read answers, the course read decides, through 4.4's rule, with the source unknown.
    for (const entry of [null, UNREAD]) {
      expect(save({ saved: UPLOADED, entry })).toMatchObject({ upload: { source: null }, contentOk: true, row: { label: "Uploaded video" }, transcript: "clear" });
      expect(save({ saved: PLACEHOLDER, entry }).upload).toBeNull();
      // The course read gives a ready video to video lessons only.
      expect(save({ tab: "youtube", saved: saved({ ...READING, media: READY_MEDIA }), entry }).upload).toBeNull();
    }
    // With lecture video off, neither read counts.
    expect([LIVE, null].map((entry) => save({ uploadOn: false, saved: UPLOADED, entry }).upload)).toEqual([null, null]);
  });

  it("a read sent before the wizard opened or last saved doesn't decide; the course read does", () => {
    // The editor's copy after a Text save unlinked a live upload: a reading lesson that still holds the old media.
    const unlinked = saved({ ...READING, media: READY_MEDIA });
    // The read from before that save still says live and ready; trusted, the next save would make the lesson
    // a video with no video, and the gate would let it be published.
    const before = { entry: LIVE, answeredSince: T + 1 };
    expect(save({ ...before, saved: unlinked, content: NOTES })).toMatchObject({ lesson: { format: "reading" }, upload: null, row: { label: "Text lesson" }, keeps: "text" });
    expect(save({ ...before, tab: "youtube", saved: unlinked })).toMatchObject({ upload: null, contentOk: false, row: { label: "Video or text content" } });
    // A video lesson's own media still counts through the course read, with the source unknown.
    expect(save({ ...before, saved: UPLOADED }).upload).toEqual({ source: null });
    // A read sent at that time or after decides.
    expect(save({ entry: LIVE, answeredSince: T, saved: unlinked, content: NOTES })).toMatchObject({ upload: { source: "file" }, keeps: "ready" });
  });

  it("a first video on its way doesn't count; a replacement keeps the current video counting", () => {
    // The automatic save's draft, and a lesson never saved whose upload still sends: the row waits.
    for (const lesson of [PLACEHOLDER, null]) {
      expect(save({ saved: lesson, entry: lesson === null ? null : PROCESSING, onItsWay: true })).toMatchObject({
        contentOk: false, row: { label: "Video (still processing)", waiting: true }, refusal: W.stillProcessing,
      });
    }
    // A link-tab save with no link waits the same way.
    expect(save({ tab: "youtube", saved: PLACEHOLDER, entry: PROCESSING, onItsWay: true })).toMatchObject({ contentOk: false, row: { waiting: true } });
    // A replacement processing beside a ready video: the save keeps the video, so it still counts.
    expect(save({ saved: UPLOADED, entry: REPLACING, onItsWay: true })).toMatchObject({
      contentOk: true, upload: { source: "file" }, row: { label: "Uploaded video", waiting: false },
    });
    // A YouTube, text or code lesson's first video: its saves keep what it has, which still counts (U7's note).
    expect(save({ saved: YOUTUBE, entry: PROCESSING, onItsWay: true })).toMatchObject({ contentOk: true, row: { label: "YouTube video", waiting: false } });
    expect(save({ saved: READING, entry: PROCESSING, onItsWay: true, content: NOTES })).toMatchObject({ contentOk: true, row: { label: "Text lesson" } });
    expect(save({ saved: CODE, entry: PROCESSING, onItsWay: true, content: STARTER })).toMatchObject({ contentOk: true, row: { label: "Code tutorial" } });
  });

  it("step 2's row and the refusal use U7's words, and the row always agrees with the gate", () => {
    const met: readonly string[] = [W.youtube, W.text, W.code, W.uploaded, W.recorded];
    const entries = [null, answered(statusOf(null)), LIVE, answered(statusOf(live({ source: "recording" }))), PROCESSING, REPLACING];
    const cases = TABS.flatMap((tab) => [null, YOUTUBE, PLACEHOLDER, READING, CODE, UPLOADED].flatMap((lesson) => entries.flatMap((entry) =>
      [false, true].flatMap((onItsWay) => [false, true].flatMap((uploadOn) => [EMPTY, NOTES, STARTER].map((content) =>
        input({ tab, uploadOn, saved: lesson, entry, onItsWay, content })))))));
    const problems = cases.flatMap((given) => {
      const { lesson, upload, contentOk, row, refusal } = lessonVideoSave(given);
      const metLabel = lesson.format === "code-tutorial" ? W.code : lesson.format === "reading" ? W.text
        : upload === null ? W.youtube : upload.source === "recording" ? W.recorded : W.uploaded;
      const wanted = !given.uploadOn ? (contentOk ? (lesson.format === "video" ? W.youtube : W.text) : W.none)
        : contentOk ? metLabel : lesson.format === "video" && given.onItsWay ? W.processing : W.none;
      const waits = wanted === W.processing;
      const wantedRefusal = !given.uploadOn ? W.refusedOff : waits ? W.stillProcessing : W.refused;
      return [
        met.includes(row.label) === contentOk ? null : "the row disagrees with the gate",
        row.label === wanted ? null : `reads ${row.label}, not ${wanted}`,
        row.waiting === waits ? null : `waits ${String(row.waiting)}`,
        refusal === wantedRefusal ? null : `refuses with ${refusal}`,
      ].flatMap((problem) => (problem === null ? [] : [`${named(given)}: ${problem}`]));
    });
    expect(cases).toHaveLength(2592);
    expect(problems).toEqual([]);
    // 'Code tutorial' with lecture video on only: off, a code tutorial still reads "Text lesson", as today.
    expect([true, false].map((uploadOn) => save({ tab: "code", uploadOn, content: STARTER }).row.label)).toEqual(["Code tutorial", "Text lesson"]);
    // A Text or Code save with a first video on its way and nothing written is unmet, never waiting: that
    // save unlinks a video lesson's upload (lesson-media.ts:227), so "waiting" would be untrue.
    for (const tab of ["text", "code"] as const) {
      expect(save({ tab, saved: PLACEHOLDER, entry: PROCESSING, onItsWay: true })).toMatchObject({
        contentOk: false, row: { label: "Video or text content", waiting: false }, refusal: W.refused,
      });
    }
    // The processing refusal comes exactly when the row waits, and only with lecture video on.
    expect(save({ saved: PLACEHOLDER, entry: PROCESSING, onItsWay: true })).toMatchObject({ row: { label: "Video (still processing)", waiting: true }, refusal: W.stillProcessing });
    expect(save({ saved: PLACEHOLDER, entry: PROCESSING })).toMatchObject({ row: { label: "Video or text content", waiting: false }, refusal: W.refused });
    expect(save({ uploadOn: false, saved: PLACEHOLDER, entry: PROCESSING, onItsWay: true }))
      .toMatchObject({ row: { label: "Video or text content", waiting: false }, refusal: TODAY_REFUSAL });
  });

  it("the Record tab saves as the Upload tab with lecture video on and as the link tab with it off; AI video saves as the link tab", () => {
    const cases = [null, YOUTUBE, READING, UPLOADED].flatMap((lesson) => [null, LIVE, PROCESSING].flatMap((entry) => [null, TYPED_ID].flatMap((detectedId) =>
      [false, true].flatMap((onItsWay) => [false, true].map((uploadOn) => ({ saved: lesson, entry, detectedId, onItsWay, uploadOn }))))));
    for (const given of cases) {
      const link = save({ ...given, tab: "youtube" });
      const record = save({ ...given, tab: "edit" });
      expect(link.choice).toBe("link");
      // With lecture video on, Record makes the first recording (plan task 3.3a), so it saves as the Upload tab does:
      // the lesson keeps its saved video until the take is live. With it off, as the link tab, as before.
      const wanted = given.uploadOn ? save({ ...given, tab: "upload" }) : link;
      expect([named(input({ ...given, tab: "edit" })), record.choice, record]).toEqual([named(input({ ...given, tab: "edit" })), given.uploadOn ? "upload" : "link", wanted]);
      // AI video fills the link, so it saves as the link tab whatever lecture video says.
      expect([named(input({ ...given, tab: "ai" })), save({ ...given, tab: "ai" })]).toEqual([named(input({ ...given, tab: "ai" })), link]);
    }
    // With lecture video off, where it never shows, the Upload tab saves as the link tab too.
    expect(save({ tab: "upload", uploadOn: false }).choice).toBe("link");
    for (const given of cases.filter(({ uploadOn }) => !uploadOn)) expect(save({ ...given, tab: "upload" })).toEqual(save({ ...given, tab: "youtube" }));
  });

  it("in a course that can't take uploads yet (an unsaved AI draft), the Record tab saves as the link tab, as before 3.3a", () => {
    // With lecture video on its Record tab is off (plan task 3.3b), so its save stays a link save: a link and a transcript
    // typed in the link tab are saved from Record too. The Upload tab keeps 3.2c's rule there: it says uploads are off.
    const cases = [null, YOUTUBE, READING, UPLOADED].flatMap((lesson) => [null, LIVE, PROCESSING].flatMap((entry) => [null, TYPED_ID].flatMap((detectedId) =>
      [false, true].map((onItsWay) => ({ saved: lesson, entry, detectedId, onItsWay, uploadOn: true, allowUploads: false })))));
    for (const given of cases) {
      const record = save({ ...given, tab: "edit" });
      expect([named(input({ ...given, tab: "edit" })), record.choice, record])
        .toEqual([named(input({ ...given, tab: "edit" })), "link", save({ ...given, tab: "youtube" })]);
    }
    expect(save({ tab: "edit", allowUploads: false, saved: YOUTUBE, entry: PROCESSING, detectedId: TYPED_ID }).transcript).toBe("send");
    expect(save({ tab: "upload", allowUploads: false, saved: YOUTUBE, entry: PROCESSING, detectedId: TYPED_ID }).choice).toBe("upload");
  });

  it("the transcript is sent from the link tab, kept from the Upload tab before go-live, and cleared once an upload is ready", () => {
    // Sent from the link tab, with or without a link: its box shows before one is typed (page.tsx:2190-2205). AI video
    // fills that box with its script, so it sends it too.
    expect((["youtube", "ai"] as const).flatMap((tab) => [null, TYPED_ID].map((detectedId) => save({ tab, saved: YOUTUBE, detectedId }).transcript)))
      .toEqual(["send", "send", "send", "send"]);
    // Record has no transcript box: with lecture video on, before go-live, its save keeps the saved transcript, as the
    // Upload tab's does (3.3a); with it off, it sends the box's text, as before.
    expect([true, false].map((uploadOn) => save({ tab: "edit", uploadOn, saved: YOUTUBE, entry: PROCESSING, detectedId: TYPED_ID }).transcript))
      .toEqual(["keep", "send"]);
    // Kept from the Upload tab before go-live, which has no box: the save keeps the saved video, so its
    // transcript too, and a transcript typed for a link the tab dropped isn't saved.
    expect([null, YOUTUBE, PLACEHOLDER].map((lesson) => save({ saved: lesson, entry: PROCESSING, detectedId: TYPED_ID }).transcript)).toEqual(["keep", "keep", "keep"]);
    // Cleared once a ready upload is in the save, from either tab: learners watch the upload.
    expect([save({ saved: YOUTUBE, entry: LIVE }), save({ tab: "youtube", saved: YOUTUBE, entry: LIVE, detectedId: TYPED_ID }), save({ saved: READING, entry: LIVE })]
      .map(({ transcript }) => transcript)).toEqual(["clear", "clear", "clear"]);
    // And for text and code saves, as today, the Upload tab's included while it keeps a lesson's text.
    expect([save({ tab: "text" }), save({ tab: "code" }), save({ saved: READING, entry: PROCESSING }), save({ saved: CODE, entry: null })]
      .map(({ transcript }) => transcript)).toEqual(["clear", "clear", "clear", "clear"]);
    // With lecture video off, as today: a video save sends the box's text, a text or code save clears it.
    expect(TABS.map((tab) => save({ tab, uploadOn: false, saved: UPLOADED, entry: LIVE }).transcript)).toEqual(["send", "send", "send", "send", "clear", "clear"]);
    // What each rule saves: the box's text, the saved text, or nothing, trimmed.
    expect(transcriptToSave("send", "  0:00 Welcome back  ", "0:00 Last term")).toBe("0:00 Welcome back");
    expect(transcriptToSave("keep", "0:00 Typed for a dropped link", "  0:00 Last term  ")).toBe("0:00 Last term");
    expect(transcriptToSave("clear", "0:00 Welcome back", "0:00 Last term")).toBe("");
  });

  it("keeps says what learners keep until the video is ready", () => {
    const keeps = (lesson: PictureLesson | null, entry: Entry | null, uploadOn = true) => save({ saved: lesson, entry, uploadOn }).keeps;
    // U4: without a ready upload, a text or code lesson keeps its text, and a YouTube lesson its video,
    // whatever the read says short of a ready video.
    expect([READING, CODE, YOUTUBE, saved({ format: undefined, youtubeId: SAVED_ID })].map((lesson) => keeps(lesson, PROCESSING))).toEqual(["text", "text", "youtube", "youtube"]);
    expect([null, UNREAD, MISSING, answered(statusOf(null))].map((entry) => keeps(YOUTUBE, entry))).toEqual(["youtube", "youtube", "youtube", "youtube"]);
    // U5: with a ready upload, a text or code lesson waits for the save that switches it, beside a replacement too.
    expect([keeps(READING, LIVE), keeps(CODE, LIVE), keeps(READING, REPLACING)]).toEqual(["ready", "ready", "ready"]);
    // The course read gives a text or code lesson no upload, as 4.4's rule reads video lessons only, so
    // before a status read answers, a text lesson keeps its text even beside media no course read sends it.
    expect(keeps(saved({ ...READING, media: READY_MEDIA }), null)).toBe("text");
    // Nothing for a YouTube lesson beside a ready upload, from either read: its learners already watch it.
    expect([keeps(YOUTUBE, LIVE), keeps(UPLOADED, null), keeps(UPLOADED, UNREAD)]).toEqual([null, null, null]);
    // Nothing for a lesson with no video (REPLACE_ME, or none at all), for a new lesson, or with lecture video off.
    expect([keeps(PLACEHOLDER, PROCESSING), keeps(saved({ youtubeId: "" }), null), keeps(null, PROCESSING)]).toEqual([null, null, null]);
    expect([READING, YOUTUBE].map((lesson) => keeps(lesson, PROCESSING, false))).toEqual([null, null]);
    // It names what learners have now, whatever tab the wizard shows.
    expect(TABS.map((tab) => save({ tab, saved: READING, entry: PROCESSING }).keeps)).toEqual(TABS.map(() => "text"));
    // Beside a ready upload too, though only a video save carries the upload: a text or code save is its text.
    expect(TABS.map((tab) => {
      const { upload, keeps: kept } = save({ tab, saved: READING, entry: LIVE, content: NOTES });
      return [upload, kept];
    })).toEqual(TABS.map((tab) => [tab === "text" || tab === "code" ? null : { source: "file" }, "ready"]));
    expect(TABS.map((tab) => save({ tab, saved: YOUTUBE, entry: LIVE, content: NOTES }).keeps)).toEqual(TABS.map(() => null));
  });

  it("with lecture video off, a removal changes nothing", () => {
    // Remove shows only with lecture video on, so the wizard marks none with it off; the save ignores one all the same.
    for (const tab of TABS) {
      const given = { tab, uploadOn: false, saved: UPLOADED, entry: LIVE, detectedId: TYPED_ID };
      const removed = save({ ...given, remove: true });
      expect([tab, removed]).toEqual([tab, save({ ...given, remove: false })]);
      expect([tab, Object.hasOwn(removed.lesson, "removeVideo")]).toEqual([tab, false]);
    }
  });

  it("Remove on the Upload tab: the save sends removeVideo and the placeholder, never the saved YouTube id, and the video stops counting", () => {
    // A YouTube lesson whose upload went live, and an uploaded-video lesson: once the video is removed neither has one,
    // so the save sends no id the upload had replaced (plan 1060), step 2 is unmet (plan 1065), the transcript goes, and
    // no line says what learners keep.
    for (const lesson of [YOUTUBE, UPLOADED]) {
      const removed = save({ saved: lesson, entry: LIVE, remove: true });
      expect([lesson.youtubeId, removed]).toEqual([lesson.youtubeId, {
        choice: "upload",
        lesson: { format: "video", youtubeId: PLACEHOLDER_VIDEO, body: undefined, bodyFileUrl: undefined, starterCode: undefined, language: undefined, removeVideo: true },
        upload: null,
        contentOk: false,
        transcript: "clear",
        row: { label: W.none, waiting: false },
        refusal: W.refused,
        keeps: null,
      }]);
      expect(Object.keys(removed.lesson).sort()).toEqual(["body", "bodyFileUrl", "format", "language", "removeVideo", "starterCode", "youtubeId"]);
    }
    // Without Remove, the same save counts the upload.
    expect(save({ saved: YOUTUBE, entry: LIVE })).toMatchObject({ upload: { source: "file" }, contentOk: true, row: { label: W.uploaded, waiting: false } });
  });

  it("a text or code lesson keeps its text when its video is removed", () => {
    // Its ready video waited for the save that would switch the lesson to it (U5's line); removed instead, the lesson
    // saves as it is, from the Upload tab too.
    expect(save({ saved: READING, entry: LIVE, content: NOTES, remove: true })).toMatchObject({
      lesson: { format: "reading", youtubeId: "", body: "Notes for learners", removeVideo: true }, upload: null, contentOk: true,
      row: { label: W.text, waiting: false }, keeps: null,
    });
    expect(save({ saved: CODE, entry: LIVE, content: STARTER, remove: true })).toMatchObject({
      lesson: { format: "code-tutorial", youtubeId: "", starterCode: "print(1)", language: "javascript", removeVideo: true }, upload: null, contentOk: true,
      row: { label: W.code, waiting: false }, keeps: null,
    });
  });

  it("after a removal, each tab's save counts only its own content, and never waits for a video on its way", () => {
    // The link tab with a typed link: that link is the lesson's video now, so the box's transcript is sent again.
    const linked = { saved: UPLOADED, entry: LIVE, detectedId: TYPED_ID, remove: true };
    expect(save({ ...linked, tab: "youtube" })).toMatchObject({
      choice: "link", lesson: { format: "video", youtubeId: TYPED_ID, removeVideo: true }, upload: null, contentOk: true, transcript: "send",
      row: { label: W.youtube, waiting: false },
    });
    // With no link, step 2 is unmet and never waits: the video on its way goes with the save too (U7's unmet message).
    const unlinked = { saved: PLACEHOLDER, entry: PROCESSING, onItsWay: true, remove: true };
    expect(save({ ...unlinked, tab: "youtube" })).toMatchObject({ contentOk: false, row: { label: W.none, waiting: false }, refusal: W.refused });
    // AI video fills the link, so it saves as the link tab does.
    for (const given of [linked, unlinked]) expect(save({ ...given, tab: "ai" })).toEqual(save({ ...given, tab: "youtube" }));
    // Text and code saves send their own format, as today, with the order beside it.
    expect(save({ tab: "text", saved: UPLOADED, entry: LIVE, content: NOTES, remove: true })).toMatchObject({
      lesson: { format: "reading", youtubeId: "", body: "Notes for learners", removeVideo: true }, upload: null, contentOk: true, transcript: "clear",
    });
    expect(save({ tab: "code", saved: UPLOADED, entry: LIVE, content: STARTER, remove: true })).toMatchObject({
      lesson: { format: "code-tutorial", youtubeId: "", starterCode: "print(1)", removeVideo: true }, upload: null, contentOk: true, transcript: "clear",
    });
    // Record makes an upload save where the course takes uploads, so it sends the placeholder; where it doesn't, it
    // makes a link save, which sends the typed link.
    const recorded = { tab: "edit" as const, saved: YOUTUBE, entry: LIVE, detectedId: TYPED_ID, remove: true };
    expect(save(recorded)).toMatchObject({ choice: "upload", lesson: { format: "video", youtubeId: PLACEHOLDER_VIDEO, removeVideo: true }, upload: null, contentOk: false });
    expect(save({ ...recorded, allowUploads: false })).toMatchObject({
      choice: "link", lesson: { format: "video", youtubeId: TYPED_ID, removeVideo: true }, upload: null, contentOk: true,
    });
  });

  it("removeVideo is sent only by a save that removes the video", () => {
    const cases = TABS.flatMap((tab) => [null, YOUTUBE, READING, UPLOADED].flatMap((lesson) =>
      [UNREAD, LIVE, PROCESSING].map((entry) => input({ tab, saved: lesson, entry }))));
    expect(cases).toHaveLength(72);
    // The key is absent, not false or undefined: the course save reads it as an order for that save.
    expect(cases.filter((given) => Object.hasOwn(lessonVideoSave(given).lesson, "removeVideo")).map(named)).toEqual([]);
  });

  it("a lesson saved with removeVideo no longer counts the course read's ready video", () => {
    // The form's copy after a save that removed the video, when its quiz or rubric save then failed and the form stayed
    // open: it keeps the course read's media, beside the order that save carried. The read from before the save still
    // says live and ready; counted, a lesson with no video could be published.
    const removed = { ...UPLOADED, removeVideo: true };
    expect(save({ saved: removed, entry: LIVE, answeredSince: T + 1 })).toMatchObject({ upload: null, contentOk: false, row: { label: W.none, waiting: false } });
    // Without the order, that copy's media counts, as before.
    expect(save({ saved: UPLOADED, entry: LIVE, answeredSince: T + 1 }).upload).toEqual({ source: null });
    // A read sent since the save decides, as for any lesson: a video that went live after it counts again.
    expect(save({ saved: removed, entry: LIVE, answeredSince: T })).toMatchObject({ upload: { source: "file" }, contentOk: true });
  });

  it("the words are U7's and today's, frozen, in an ASCII file", () => {
    expect(W).toEqual({
      youtube: "YouTube video",
      text: "Text lesson",
      code: "Code tutorial",
      uploaded: "Uploaded video",
      recorded: "Recorded video",
      processing: "Video (still processing)",
      none: "Video or text content",
      waiting: "waiting",
      view: "View",
      refusedOff: TODAY_REFUSAL,
      refused: `Upload a video, add a YouTube video, write a text lesson, or write a code tutorial (step 2) before publishing ${DASH} or save it as a draft.`,
      stillProcessing: "The video is still processing. Save your changes as a draft now, and publish the lesson once the video is ready.",
    });
    expect(Object.isFrozen(W)).toBe(true);
    // The em dash is the one character past ASCII, at run time; the source writes it as an escape.
    const beyond = (line: string): readonly number[] => [...line].map((character) => character.codePointAt(0) ?? 0).filter((code) => code > 127);
    expect([W.refused, W.refusedOff].map(beyond)).toEqual([[0x2014], [0x2014]]);
    const bytes = readFileSync(join(__dirname, "..", "..", "src", "lib", "courses", "lesson-video.ts"));
    expect([...bytes].filter((byte) => byte > 127 || byte === 13)).toEqual([]);
    expect(bytes.toString("latin1").split("\\u2014")).toHaveLength(3);
  });
});
