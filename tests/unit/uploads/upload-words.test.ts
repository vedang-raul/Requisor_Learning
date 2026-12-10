// The Upload video tab's words (plan task 3.2b1, decision 10), from the approved upload mock: U1's
// limits line, U2's file and progress lines, U6 b's, c's and f's lines, and the frames' fixed lines.
// Sizes use binary units labelled MB and GB, as the recorder writes them; a refused size rounds up
// and a cap rounds down, and so do lengths, so a refused file never reads as within the cap. The
// frames show only plurals; the singular forms ("1 hour", "1 minute", "about 1 minute left") are
// derived wording, listed in 3.2b2's compositions. 3.2b2 adds U4's started line, U6 m's question, and
// the words for a start the server refused with no card of its own, chosen by its status (3.2b2's
// override 5), which the product owner may veto. 3.2c adds U4's and U5's lines for what learners keep.
// 3.2d1 adds U2's Cancel upload, U6 d, e, h and l, and the composed cards and lines C1 to C9 for how this
// tab's upload ended, which the product owner may veto; and U2's time left counts only this run's bytes.
// 3.2d2 adds U6 g, U6 k with its clock (C16, C17), U6 b after processing (C18), Try again's red lines
// (C10 to C15), U4's and U5's buttons, and U5b's line and Cancel for U4 beside a ready live video.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RenderOutcome } from "@/lib/media/render-request";
import type { CreateRefusal } from "@/lib/uploads/types";
import {
  capLengthText, capSizeText, clockText, conflictLine, dayText, fileLine, limitsLine, openUploadsLines, progressLine, refusedSizeText, retryLine,
  sizeText, startedLine, startRefusalLine, tooBigLines, tooLongAfterLines, tooLongLines, tryAgainLine, uploadedPercent,
  videoLengthText, wrongFileLines, CHOOSE_FRAME, CONFLICT_CARD, COURSE_CHANGED_CARD, DISCARD_REFUSED, DRAFT_FAILED_CARD, ENDED_CARD, EXPIRED_CARD,
  FAILED_FRAME, GONE_CARD, KEPT_FRAME, NOT_ALLOWED_CARD, NOT_VIDEO_CARD, NOT_SAVED_FRAME, OPEN_UPLOADS_DRAFT_LINE, PROCESSING_FRAME, READY_FRAME,
  REJECTED_CARD, REPLACE_QUESTION, REPLACED_CARD, REPLACEMENT_FRAME, SIGNED_OUT_LINES, START_REFUSED, STOPPED_FRAME, TRY_AGAIN_REFUSED,
  UPLOADING_FRAME, VIDEO_BUTTONS,
} from "@/lib/uploads/upload-words";
import type { LectureVideoLimits } from "@/lib/uploads/video-file";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const DOT = String.fromCharCode(0xb7);
const ELLIPSIS = String.fromCharCode(0x2026);
const CURLY_QUOTES: readonly string[] = [0x2018, 0x2019, 0x201c, 0x201d].map((code) => String.fromCharCode(code));
/** The production defaults, as U1 shows them. */
const LIMITS: LectureVideoLimits = Object.freeze({ maxUploadBytes: 16 * GIB, maxDurationSeconds: 14_400 });
/** The dev account: 30 minutes. */
const DEV: LectureVideoLimits = Object.freeze({ ...LIMITS, maxDurationSeconds: 1800 });
const STARTED = 1_764_900_000_000;

describe("the Upload video tab's words", () => {
  it("writes sizes the way the app does", () => {
    expect(sizeText(0)).toBe("0 MB");
    // Whole MB, at least 1 for a file with anything in it.
    expect(sizeText(1)).toBe("1 MB");
    expect(sizeText(1.4 * MIB)).toBe("1 MB");
    expect(sizeText(1.5 * MIB)).toBe("2 MB");
    expect(sizeText(644 * MIB)).toBe("644 MB");
    expect(sizeText(1023.4 * MIB)).toBe("1023 MB");
    // GB, with one decimal, once the rounded MB reach 1024, and no trailing ".0".
    expect(sizeText(1023.6 * MIB)).toBe("1 GB");
    expect(sizeText(1024 * MIB)).toBe("1 GB");
    expect(sizeText(1400 * MIB)).toBe("1.4 GB");
    expect(sizeText(16 * GIB)).toBe("16 GB");
    // A refused size rounds up, so a file over the cap never reads as the cap.
    expect(refusedSizeText(16 * GIB + 1)).toBe("16.1 GB");
    expect(refusedSizeText(21 * GIB)).toBe("21 GB");
    expect(refusedSizeText(5 * MIB + 1)).toBe("6 MB");
    expect(refusedSizeText(1023.5 * MIB)).toBe("1 GB");
    // A cap rounds down, so it never reads as more than the server allows.
    expect(capSizeText(16 * GIB)).toBe("16 GB");
    expect(capSizeText(16 * GIB - 1)).toBe("15.9 GB");
    expect(capSizeText(1.99 * GIB)).toBe("1.9 GB");
    expect(capSizeText(5 * MIB)).toBe("5 MB");
    expect(capSizeText(1023.9 * MIB)).toBe("1023 MB");
  });

  it("writes lengths in hours and minutes", () => {
    // A video's length rounds up to the minute; a zero part is left out.
    expect(videoLengthText(18_720)).toBe("5 hours 12 minutes");
    expect(videoLengthText(18_661)).toBe("5 hours 12 minutes");
    expect(videoLengthText(14_400)).toBe("4 hours");
    expect(videoLengthText(1800)).toBe("30 minutes");
    expect(videoLengthText(14_400.6)).toBe("4 hours 1 minute");
    expect(videoLengthText(3600)).toBe("1 hour");
    expect(videoLengthText(59)).toBe("1 minute");
    // A cap rounds down, to at least a minute.
    expect(capLengthText(14_400)).toBe("4 hours");
    expect(capLengthText(1800)).toBe("30 minutes");
    expect(capLengthText(5399)).toBe("1 hour 29 minutes");
    expect(capLengthText(7260)).toBe("2 hours 1 minute");
    expect(capLengthText(1)).toBe("1 minute");
  });

  it("writes U1's limits line and U6 b's and c's lines", () => {
    expect(limitsLine(LIMITS)).toBe("MP4, MOV, WebM or MKV, up to 4 hours and 16 GB.");
    expect(limitsLine(DEV)).toBe("MP4, MOV, WebM or MKV, up to 30 minutes and 16 GB.");
    expect(tooLongLines(18_720, LIMITS)).toEqual([
      "This video is 5 hours 12 minutes long.",
      "Videos can be up to 4 hours. Trim it in your editing app, or split it into two lessons.",
    ]);
    expect(tooLongLines(1800.6, DEV)).toEqual([
      "This video is 31 minutes long.",
      "Videos can be up to 30 minutes. Trim it in your editing app, or split it into two lessons.",
    ]);
    expect(tooBigLines(21 * GIB, LIMITS)).toEqual([
      "This file is 21 GB.",
      "Files can be up to 16 GB. Export it again at a lower quality, or split it into two lessons.",
    ]);
    expect(tooBigLines(16 * GIB + 1, LIMITS)[0]).toBe("This file is 16.1 GB.");
  });

  it("writes U2's file line and progress line", () => {
    const size = 1400 * MIB;
    expect(fileLine(size, 2538)).toBe(`1.4 GB ${DOT} 42:18`);
    expect(fileLine(size, 2538.9)).toBe(`1.4 GB ${DOT} 42:18`);
    expect(fileLine(size, 18_720)).toBe(`1.4 GB ${DOT} 5:12:00`);
    // What isn't known is left out.
    expect(fileLine(size, null)).toBe("1.4 GB");
    expect(fileLine(size, Number.NaN)).toBe("1.4 GB");
    expect(fileLine(null, 2538)).toBe("42:18");
    expect(fileLine(null, null)).toBe("");

    // U2's worked example: 644 MB of 1.4 GB sent in 205 seconds leaves about 4 minutes (4.01).
    const upload = { sizeBytes: size, uploadedBytes: 644 * MIB, startedAt: STARTED };
    expect(progressLine(upload, STARTED + 205_000)).toBe(`46% ${DOT} 644 MB of 1.4 GB ${DOT} about 4 minutes left`);
    // The percent is floored: 46.8% reads 46%.
    expect(progressLine({ ...upload, uploadedBytes: 655.2 * MIB }, STARTED + 205_000)).toMatch(/^46% /);
    // And floored exactly: 29 MB of 100 MB reads 29%, though 0.29 * 100 is 28.999999999999996 in
    // floating point. Every whole percent reads as itself.
    expect(progressLine({ sizeBytes: 100 * MIB, uploadedBytes: 29 * MIB, startedAt: STARTED }, STARTED)).toBe(`29% ${DOT} 29 MB of 100 MB`);
    const wholePercents = Array.from({ length: 99 }, (_, index) => index + 1);
    const readLow = wholePercents.filter((percent) => !progressLine({ sizeBytes: 100 * MIB, uploadedBytes: percent * MIB, startedAt: STARTED }, STARTED).startsWith(`${percent}% `));
    expect(readLow).toEqual([]);
    // The time left shows only once 5 seconds have passed, and only with bytes sent.
    expect(progressLine(upload, STARTED + 4999)).toBe(`46% ${DOT} 644 MB of 1.4 GB`);
    expect(progressLine(upload, STARTED + 5000)).toMatch(/ about \d+ minutes? left$/);
    expect(progressLine({ ...upload, uploadedBytes: 0 }, STARTED + 60_000)).toBe(`0% ${DOT} 0 MB of 1.4 GB`);
    // To the nearest minute, and at least one.
    expect(progressLine({ sizeBytes: 300 * MIB, uploadedBytes: 100 * MIB, startedAt: STARTED }, STARTED + 45_000)).toBe(`33% ${DOT} 100 MB of 300 MB ${DOT} about 2 minutes left`);
    expect(progressLine({ sizeBytes: 300 * MIB, uploadedBytes: 290 * MIB, startedAt: STARTED }, STARTED + 60_000)).toBe(`96% ${DOT} 290 MB of 300 MB ${DOT} about 1 minute left`);
    // Once every byte is sent, it promises no time left: the complete call may still be running.
    expect(progressLine({ sizeBytes: 300 * MIB, uploadedBytes: 300 * MIB, startedAt: STARTED }, STARTED + 60_000)).toBe(`100% ${DOT} 300 MB of 300 MB`);
  });

  it("names the lessons holding the open uploads (U6 f)", () => {
    const lessons = [
      { title: "Demand planning", courseTitle: "Supply chains" },
      { title: "Inventory basics", courseTitle: "Supply chains" },
      { title: "Course welcome", courseTitle: "Operations" },
    ];
    const next = "Let one finish, or cancel or discard one, then try again.";
    expect(openUploadsLines(lessons)).toEqual(["You already have 3 unfinished uploads: in Demand planning, Inventory basics and Course welcome.", next]);
    expect(openUploadsLines([...lessons, { title: "Week 4", courseTitle: "Operations" }])).toEqual([
      "You already have 4 unfinished uploads: in Demand planning, Inventory basics, Course welcome and Week 4.", next,
    ]);
    // The route never names fewer than 3 (it refuses only at its limit), but a shorter list still joins right.
    expect(openUploadsLines(lessons.slice(0, 1))?.[0]).toMatch(/: in Demand planning\.$/);
    expect(openUploadsLines(lessons.slice(0, 2))?.[0]).toMatch(/: in Demand planning and Inventory basics\.$/);
    // Anything that isn't a non-empty list of lessons with titles gives no lines.
    for (const unread of [undefined, null, "Demand planning", {}, [], [null], [{}], [{ title: 3 }], [lessons[0], "Week 4"]]) {
      expect(openUploadsLines(unread)).toBeNull();
    }
  });

  it("keeps the frames' fixed lines as the mock words them", () => {
    expect(CHOOSE_FRAME).toEqual({
      tab: "Upload video",
      intro: "Paste a YouTube link, upload a video, record one here, generate one with AI, write a text lesson, or write a live Python tutorial. You only need one.",
      dropHere: "Drag a video file here",
      or: "or",
      choose: "Choose a video file",
      privacy: "Only people who can open this lesson can watch it. It isn't posted on YouTube or anywhere public.",
    });
    expect(UPLOADING_FRAME).toEqual({
      chip: "Uploading",
      progressLabel: "Upload progress",
      cancel: "Cancel upload",
      draftMade: "This lesson was saved as a draft, so the video can be added to it.",
      keepOpen: "Keep this tab open until the upload finishes. You can carry on with the other steps while it runs.",
    });
    expect(PROCESSING_FRAME).toEqual({
      chip: "Processing",
      steps: ["Uploaded", "File checked", `Preparing it for learners${ELLIPSIS}`, "Ready to watch"],
      done: "Done: ",
      inProgress: "In progress: ",
      notStarted: "Not started: ",
      takesAWhile: "Long videos take a while. You can save the lesson and close this page: processing carries on, and the video shows here when it's ready.",
    });
    expect(READY_FRAME).toEqual({ chip: "Ready", whenPublished: "Learners can watch it once the lesson is published." });
    expect(NOT_VIDEO_CARD).toEqual({ title: "This file isn't a video that can be used.", body: "Choose an MP4, MOV, WebM or MKV file.", chooseAnother: "Choose another file" });
    expect(OPEN_UPLOADS_DRAFT_LINE).toBe("This lesson was saved as a draft.");
    expect(NOT_SAVED_FRAME).toEqual({ choose: "Choose a video file", hint: "Save this course draft before uploading a video." });
    expect(DRAFT_FAILED_CARD).toEqual({
      title: "Couldn't save the lesson as a draft.",
      body: "The video needs a saved lesson, so the upload hasn't started. Check your connection and try again.",
      tryAgain: "Try again",
      chooseAnother: "Choose another file",
    });
    expect(COURSE_CHANGED_CARD).toEqual({ title: "This course was changed in another tab.", body: "Reload it, then choose the file again.", reload: "Reload course" });
    // Frozen, so no caller can change the words another reads; and straight apostrophes throughout.
    const frames = [CHOOSE_FRAME, UPLOADING_FRAME, PROCESSING_FRAME, PROCESSING_FRAME.steps, READY_FRAME, NOT_VIDEO_CARD, NOT_SAVED_FRAME, DRAFT_FAILED_CARD, COURSE_CHANGED_CARD];
    expect(frames.every((frame) => Object.isFrozen(frame))).toBe(true);
    expect(CURLY_QUOTES.filter((quote) => JSON.stringify(frames).includes(quote))).toEqual([]);
  });

  it("writes U2's percent and U4's started line", () => {
    // The progress bar reads the same floored percent as the progress line.
    expect(uploadedPercent({ sizeBytes: 100 * MIB, uploadedBytes: 29 * MIB })).toBe(29);
    expect(uploadedPercent({ sizeBytes: 1400 * MIB, uploadedBytes: 655.2 * MIB })).toBe(46);
    expect(uploadedPercent({ sizeBytes: 300 * MIB, uploadedBytes: 0 })).toBe(0);
    expect(uploadedPercent({ sizeBytes: 300 * MIB, uploadedBytes: 300 * MIB })).toBe(100);
    // Whole minutes since the upload finished, and at least one, as the mock writes them ("Started 3
    // minutes ago."), past an hour too: an hours form would be new wording the product owner hasn't seen.
    expect(startedLine(STARTED, STARTED + 3 * 60_000)).toBe("Started 3 minutes ago.");
    expect(startedLine(STARTED, STARTED + 3 * 60_000 + 59_999)).toBe("Started 3 minutes ago.");
    expect(startedLine(STARTED, STARTED + 119_999)).toBe("Started 1 minute ago.");
    expect(startedLine(STARTED, STARTED)).toBe("Started 1 minute ago.");
    expect(startedLine(STARTED, STARTED - 5000)).toBe("Started 1 minute ago.");
    expect(startedLine(STARTED, STARTED + 65 * 60_000)).toBe("Started 65 minutes ago.");
    expect(startedLine(STARTED, STARTED + 120 * 60_000)).toBe("Started 120 minutes ago.");
  });

  it("words what learners keep as U4 and U5 do", () => {
    // One line per answer lessonVideoSave's keeps gives: U4's two, under the processing steps, and U5's one.
    expect(KEPT_FRAME).toEqual({
      youtube: "Learners keep the current YouTube video until this video is ready.",
      text: "Learners keep the current text until this video is ready. Then save the lesson again to switch it to video.",
      ready: "Ready. Save the lesson to switch it to video.",
    });
    expect(Object.isFrozen(KEPT_FRAME)).toBe(true);
    expect(CURLY_QUOTES.filter((quote) => JSON.stringify(KEPT_FRAME).includes(quote))).toEqual([]);
  });

  it("U6 d, U6 e, U6 h, U6 l and the composed cards", () => {
    // U6 d's box, with C1's first line for a server stop; U2's Cancel upload is its ghost button.
    expect(STOPPED_FRAME).toEqual({
      chip: "Stopped",
      progressLabel: "Upload progress",
      connection: "The upload stopped because the connection dropped.",
      server: "The upload stopped because of a problem on the server.",
      retry: "Retry",
      cancel: "Cancel upload",
    });
    expect([retryLine(46), retryLine(0)]).toEqual(["Retry carries on from 46%.", "Retry carries on from 0%."]);
    // U6 e, drawn in U6 d's box (C2), frozen as the frames are. Y26: getting a session back ends this page and the
    // file it held, so the second line sends the tutor to choose the file again on the lesson, and names no share.
    expect(SIGNED_OUT_LINES).toEqual([
      "You were signed out, so the upload stopped.",
      "Sign in again, then choose the file again on this lesson. The upload starts from the beginning.",
    ]);
    expect(Object.isFrozen(SIGNED_OUT_LINES)).toBe(true);
    expect(REPLACED_CARD).toEqual({
      title: "This upload stopped because a newer video was added to this lesson, from another tab, another browser or the recorder.",
      ok: "OK",
    });
    // U6 h names the container from the file's name as it is written; C8 words the other three, and any other name.
    const wrongFile = "This file isn't the video it says it is.";
    expect(wrongFileLines("week-3-supply-chains.mp4")).toEqual([wrongFile, "It's named .mp4, but its contents aren't an MP4 video, so it was removed. Choose the original file."]);
    expect(wrongFileLines("Week 3.MOV")).toEqual([wrongFile, "It's named .MOV, but its contents aren't a MOV video, so it was removed. Choose the original file."]);
    expect(wrongFileLines("talk.webm")).toEqual([wrongFile, "It's named .webm, but its contents aren't a WebM video, so it was removed. Choose the original file."]);
    expect(wrongFileLines("talk.v2.mkv")).toEqual([wrongFile, "It's named .mkv, but its contents aren't an MKV video, so it was removed. Choose the original file."]);
    const anyName = "Its contents aren't the kind of video its name says, so it was removed. Choose the original file.";
    for (const name of ["recording", "clip.avi", ".mp4", "lecture.mp4.", "notes.m4v", "x.constructor"]) expect([name, wrongFileLines(name)]).toEqual([name, [wrongFile, anyName]]);
    // C3 to C7.
    expect(REJECTED_CARD).toEqual({ title: "The server refused this upload, so it was removed.", body: "Choose the file again to start over.", choose: "Choose file" });
    expect(GONE_CARD).toEqual({ title: "This upload is no longer in storage.", body: "Choose the file again to start over.", choose: "Choose file" });
    expect(NOT_ALLOWED_CARD).toEqual({
      title: "You can no longer upload for this lesson, so the upload stopped.", body: "Ask your university's admin to check your access.", ok: "OK",
    });
    expect(ENDED_CARD).toEqual({ title: "The upload stopped because of a problem.", body: "Choose the file again to start over.", choose: "Choose file" });
    expect(EXPIRED_CARD).toEqual({ title: "This upload started more than 3 days ago and can't carry on.", body: "Choose the file again.", choose: "Choose file" });
    // C9: a refused Cancel upload, in the red line, by the controller's answer.
    expect(DISCARD_REFUSED).toEqual({
      live: "This video is already live, so it can't be cancelled.",
      signed_out: "You were signed out, so the upload wasn't cancelled. Sign in again in a new tab, then try again.",
      failed: "Couldn't cancel the upload just now. Check your connection, then try again.",
    });
    // Frozen, and straight apostrophes throughout.
    const frames = [STOPPED_FRAME, REPLACED_CARD, REJECTED_CARD, GONE_CARD, NOT_ALLOWED_CARD, ENDED_CARD, EXPIRED_CARD, DISCARD_REFUSED];
    expect(frames.every((frame) => Object.isFrozen(frame))).toBe(true);
    const words = JSON.stringify([...frames, retryLine(46), SIGNED_OUT_LINES, wrongFileLines("a.mp4"), wrongFileLines("a")]);
    expect(CURLY_QUOTES.filter((quote) => words.includes(quote))).toEqual([]);
  });

  it("time left counts only this run's bytes", () => {
    // After a Retry the run began with 5000 bytes held: 1000 more in 60 seconds leaves 4000, about 4 minutes.
    const retried = { sizeBytes: 10_000, uploadedBytes: 6000, startBytes: 5000, startedAt: STARTED };
    expect(progressLine(retried, STARTED + 60_000)).toBe(`60% ${DOT} 1 MB of 1 MB ${DOT} about 4 minutes left`);
    // Counted from every byte it would read about 1 minute, as a first run with nothing held does.
    expect(progressLine({ ...retried, startBytes: 0 }, STARTED + 60_000)).toBe(`60% ${DOT} 1 MB of 1 MB ${DOT} about 1 minute left`);
    // Without startBytes it counts from 0, so a caller with none, such as 3.3's recorder take, reads as before.
    const firstRun = { sizeBytes: 10_000, uploadedBytes: 6000, startedAt: STARTED };
    expect(progressLine(firstRun, STARTED + 60_000)).toBe(`60% ${DOT} 1 MB of 1 MB ${DOT} about 1 minute left`);
    // No time left until bytes have gone up in this run: none yet, or a dip below where it began.
    expect(progressLine({ ...retried, uploadedBytes: 5000 }, STARTED + 60_000)).toBe(`50% ${DOT} 1 MB of 1 MB`);
    expect(progressLine({ ...retried, uploadedBytes: 4800 }, STARTED + 60_000)).toBe(`48% ${DOT} 1 MB of 1 MB`);
    // And none before 5 seconds.
    expect(progressLine(retried, STARTED + 4999)).toBe(`60% ${DOT} 1 MB of 1 MB`);
  });

  it("U6 g, U6 k, U6 b after processing, the clock and Try again's lines", () => {
    // Local times, so the clock reads the same in any time zone.
    const at = (month: number, day: number, hours: number, minutes: number): number => new Date(2026, month, day, hours, minutes).getTime();
    // U6 g: in its box, with Try again first.
    expect(FAILED_FRAME).toEqual({
      chip: "Failed",
      title: "Couldn't prepare this video.",
      body: "Try again. If it fails again, export it from your editing app as an MP4 and upload that.",
      tryAgain: "Try again",
      chooseAnother: "Choose another file",
    });
    // U4's and U5's buttons, and U5b's line and Cancel, which U4 shows beside a ready live video while U5b waits.
    expect(VIDEO_BUTTONS).toEqual({ replace: "Replace video", remove: "Remove" });
    expect(REPLACEMENT_FRAME).toEqual({ switches: "Learners switch to the new video when it's ready.", cancel: "Cancel" });
    // The clock, built by hand: 1 to 12, minutes padded, am or pm in lower case, in the tutor's local time.
    const clocks: ReadonlyArray<readonly [hours: number, minutes: number, text: string]> = [
      [0, 0, "12:00 am"], [0, 5, "12:05 am"], [9, 5, "9:05 am"], [10, 42, "10:42 am"], [11, 59, "11:59 am"], [12, 0, "12:00 pm"], [13, 7, "1:07 pm"],
      [14, 14, "2:14 pm"], [22, 42, "10:42 pm"], [23, 59, "11:59 pm"],
    ];
    expect(clocks.map(([hours, minutes]) => clockText(at(11, 5, hours, minutes)))).toEqual(clocks.map(([, , text]) => text));
    // The day, as the mocks write it.
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    expect(months.map((_, month) => dayText(at(month, 18, 12, 0)))).toEqual(months.map((month) => `${month} 18`));
    expect([dayText(at(0, 1, 0, 0)), dayText(at(11, 31, 23, 59))]).toEqual(["Jan 1", "Dec 31"]);
    // U6 k: when the other upload started, the same day with C16's am or pm, another day with C17's date.
    const now = at(11, 5, 14, 0);
    const iso = (month: number, day: number, hours: number, minutes: number): string => new Date(at(month, day, hours, minutes)).toISOString();
    expect(conflictLine(iso(11, 5, 10, 42), now)).toBe("Another upload for this lesson started at 10:42 am, in another tab, another browser or the recorder.");
    expect(conflictLine(iso(11, 5, 0, 3), now)).toBe("Another upload for this lesson started at 12:03 am, in another tab, another browser or the recorder.");
    expect(conflictLine(iso(11, 4, 22, 5), now)).toBe("Another upload for this lesson started on Dec 4 at 10:05 pm, in another tab, another browser or the recorder.");
    expect(conflictLine(iso(10, 18, 10, 42), now)).toBe("Another upload for this lesson started on Nov 18 at 10:42 am, in another tab, another browser or the recorder.");
    // The same date a year on is another day.
    expect(conflictLine(iso(11, 5, 10, 42), new Date(2027, 11, 5, 14, 0).getTime())).toMatch(/ started on Dec 5 at 10:42 am, /);
    expect(CONFLICT_CARD).toEqual({ replace: "Replace it with this file", keep: "Keep the other one" });
    // U6 b after processing: the status read sends no length, so C18 names the cap, written as U1's line writes it.
    expect(tooLongAfterLines(LIMITS)).toEqual([
      "This video is longer than 4 hours.",
      "Videos can be up to 4 hours. Trim it in your editing app, or split it into two lessons.",
    ]);
    expect(tooLongAfterLines(DEV)).toEqual([
      "This video is longer than 30 minutes.",
      "Videos can be up to 30 minutes. Trim it in your editing app, or split it into two lessons.",
    ]);
    expect(tooLongAfterLines({ ...LIMITS, maxDurationSeconds: 5399 })[0]).toBe("This video is longer than 1 hour 29 minutes.");
    // Try again's red lines, C10 to C15; C12 says when, from the wait.
    expect(TRY_AGAIN_REFUSED).toEqual({
      notAllowed: "You can no longer upload for this lesson, so it wasn't tried again. Ask your university's admin to check your access.",
      signedOut: "You were signed out, so the video wasn't tried again. Sign in again in a new tab, then press Try again.",
      tooOften: "Too many tries just now. Wait a minute, then press Try again.",
      noAnswer: "Couldn't reach the server, so the video wasn't tried again. Check your connection, then press Try again.",
      failed: "The video couldn't be tried again because of a problem on the server. Wait a minute, then press Try again.",
    });
    const refused = (reason: Extract<RenderOutcome, { kind: "refused" }>["reason"], httpStatus: number): RenderOutcome => ({ kind: "refused", reason, httpStatus });
    const limited = (retryAfterMs: number | null): RenderOutcome => ({ kind: "rate_limited", retryAfterMs });
    expect(tryAgainLine(refused("forbidden", 403), now)).toBe(TRY_AGAIN_REFUSED.notAllowed);
    expect(tryAgainLine(refused("signed_out", 401), now)).toBe(TRY_AGAIN_REFUSED.signedOut);
    expect(tryAgainLine(limited(14 * 60_000), now)).toBe("You can try again today at 2:14 pm.");
    expect(tryAgainLine(limited(13 * 3_600_000), now)).toBe("You can try again tomorrow at 3:00 am.");
    expect(tryAgainLine(limited(13 * 24 * 3_600_000), now)).toBe("You can try again on Dec 18 at 2:00 pm.");
    expect(tryAgainLine(limited(10 * 3_600_000 - 60_000), now)).toBe("You can try again today at 11:59 pm.");
    // The wait's end goes up to the next whole minute, so the time named is never before it: 45 seconds from 1:13:30 pm
    // end at 1:14:15, so 1:15 pm; a wait ending on the minute keeps it; and the day follows the minute named.
    const halfPast = at(11, 5, 13, 13) + 30_000;
    expect([tryAgainLine(limited(45_000), halfPast), tryAgainLine(limited(30_000), halfPast)])
      .toEqual(["You can try again today at 1:15 pm.", "You can try again today at 1:14 pm."]);
    expect(tryAgainLine(limited(20_000), at(11, 5, 23, 59) + 30_000)).toBe("You can try again tomorrow at 12:00 am.");
    expect(tryAgainLine(limited(null), now)).toBe(TRY_AGAIN_REFUSED.tooOften);
    expect(tryAgainLine({ kind: "offline" }, now)).toBe(TRY_AGAIN_REFUSED.noAnswer);
    for (const reason of ["invalid", "not_found", "too_large", "off", "unexpected"] as const) {
      expect([reason, tryAgainLine(refused(reason, 500), now)]).toEqual([reason, TRY_AGAIN_REFUSED.failed]);
    }
    // Nothing to say: a render that started or failed to start shows in the tab, the four codes have the status read
    // again, an aborted call means the provider went away, and the daily limit of new versions has its own card.
    const silent: readonly RenderOutcome[] = [
      { kind: "started" }, { kind: "failed" }, { kind: "aborted" }, refused("not_pending", 409), refused("render_in_progress", 409),
      refused("not_retryable", 409), refused("edit_not_available", 409), { kind: "version_limit", retryAfterMs: 7_200_000 },
      { kind: "version_limit", retryAfterMs: null },
    ];
    expect(silent.map((outcome) => tryAgainLine(outcome, now))).toEqual(silent.map(() => null));
    // Frozen, and straight apostrophes throughout.
    const frames = [FAILED_FRAME, CONFLICT_CARD, TRY_AGAIN_REFUSED, VIDEO_BUTTONS, REPLACEMENT_FRAME];
    expect(frames.every((frame) => Object.isFrozen(frame))).toBe(true);
    const words = JSON.stringify([...frames, conflictLine(iso(10, 18, 10, 42), now), tooLongAfterLines(LIMITS), tryAgainLine(limited(60_000), now)]);
    expect(CURLY_QUOTES.filter((quote) => words.includes(quote))).toEqual([]);
  });

  it("asks U6 m's question in the mock's words", () => {
    expect(REPLACE_QUESTION).toEqual({
      title: "Replace the current video?",
      message: "Learners switch to the new one when it's ready, even if you close the lesson without saving.",
      cancel: "Keep the current video",
      confirm: "Replace",
    });
    expect(Object.isFrozen(REPLACE_QUESTION)).toBe(true);
  });

  it("words a refused start by its status, never with a code or the bare words requireAccess sends", () => {
    const refused = (httpStatus: number, error: string, code: string | null = null): CreateRefusal =>
      ({ httpStatus, error, code, retryAfterMs: null, extra: {} });
    const fixed = "The upload could not be started.";
    const unavailable = "Lecture video is not available right now.";
    const serverWords = ["Lecture video is not available on this server.", "Lecture video is switched off.", unavailable];
    expect(START_REFUSED).toEqual({
      signedOut: "You were signed out, so the upload didn't start. Sign in again in a new tab, then choose the file again.",
      notAllowed: "Your account can't upload videos, so the upload didn't start. Ask your university's admin to check your access.",
      noAnswer: "The upload couldn't reach the server, so it didn't start. Check your connection, then choose the file again.",
      tooOften: "Too many uploads were started just now, so this one didn't start. Wait a minute, then choose the file again.",
      lessonGone: "This lesson couldn't be found, so the upload didn't start. Reload the page, then try again.",
      inProgress: "This lesson already has an unfinished upload, so this one didn't start. Let that upload finish, then try again.",
      tooMany: "You already have too many unfinished uploads, so this one didn't start. Let one finish, or cancel or discard one, then try again.",
      fileRefused: "The server couldn't take this file, so the upload didn't start. Choose another file.",
      failed: "The upload couldn't start because of a problem on the server. Wait a minute, then choose the file again.",
    });
    expect(Object.isFrozen(START_REFUSED)).toBe(true);
    // The session and role checks' answers (access.ts:36, :42) and the pending gate's 403 (middleware.ts).
    expect(startRefusalLine(refused(401, "Unauthorized"))).toBe(START_REFUSED.signedOut);
    expect(startRefusalLine(refused(403, "Forbidden"))).toBe(START_REFUSED.notAllowed);
    expect(startRefusalLine(refused(403, "Your request to join is waiting for approval.", "pending_approval"))).toBe(START_REFUSED.notAllowed);
    // No answer: a failed fetch, the create's time limit, a redirect, or no uploader to send it (a null refusal).
    expect(startRefusalLine(refused(0, fixed))).toBe(START_REFUSED.noAnswer);
    expect(startRefusalLine(null)).toBe(START_REFUSED.noAnswer);
    expect(startRefusalLine(refused(429, "Too many requests. Please wait a moment before trying again."))).toBe(START_REFUSED.tooOften);
    expect(startRefusalLine(refused(404, "No such lesson."))).toBe(START_REFUSED.lessonGone);
    expect(startRefusalLine(refused(409, "This lesson already has an upload in progress.", "upload_exists"))).toBe(START_REFUSED.inProgress);
    expect(startRefusalLine(refused(409, "You already have 3 uploads in progress. Finish or cancel one first.", "too_many_uploads"))).toBe(START_REFUSED.tooMany);
    expect(startRefusalLine(refused(409, "Some other conflict."))).toBe(START_REFUSED.failed);
    expect(startRefusalLine(refused(400, "The video must be a webm, mp4, mov or mkv file."))).toBe(START_REFUSED.fileRefused);
    expect(startRefusalLine(refused(413, "The request is too large."))).toBe(START_REFUSED.fileRefused);
    // The server's own words only where they were written for people: the dev guard's and the settings'
    // 503s, and the failures' "not available right now" (route-gates.ts:72).
    for (const status of [500, 502, 503]) {
      expect(serverWords.map((words) => startRefusalLine(refused(status, words)))).toEqual(serverWords);
    }
    // Those words at another status, and any other 5xx, unreadable 200 or unknown answer, get the fixed words.
    expect(startRefusalLine(refused(404, unavailable))).toBe(START_REFUSED.lessonGone);
    expect(startRefusalLine(refused(500, fixed))).toBe(START_REFUSED.failed);
    expect(startRefusalLine(refused(503, "Unauthorized"))).toBe(START_REFUSED.failed);
    expect(startRefusalLine(refused(200, fixed))).toBe(START_REFUSED.failed);
    expect(startRefusalLine(refused(405, "Method Not Allowed"))).toBe(START_REFUSED.failed);
    // No line names a code, a status or the bare words, and the apostrophes are straight.
    const lines = JSON.stringify(START_REFUSED);
    expect(["_", "401", "403", "Unauthorized", "Forbidden", ...CURLY_QUOTES].filter((part) => lines.includes(part))).toEqual([]);
    // The three are still the server's own lines, so a reworded server line can't slip past the allowlist.
    const gates = readFileSync(join(__dirname, "..", "..", "..", "src", "lib", "server", "media", "route-gates.ts"), "utf8");
    expect(serverWords.filter((words) => !gates.includes(`"${words}"`))).toEqual([]);
  });
});
