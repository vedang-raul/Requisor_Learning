// The lesson lists' video rules (plan task 4.4; decision 24, the 4.0 mock's lists.html L1 and L2):
// which lessons play a ready uploaded video, the poster route's address, a lesson's picture in L1's
// order, when a lesson still needs a video, and what the admin's row says. Jest renders no page, so
// the rules are tested here, through the helpers the pages call. A course read gives a lesson whose
// uploaded video is live the placeholder id, and media only while that video is ready
// (lesson-video-mask.ts), so the lessons below are built as course reads give them.
import {
  adminLessonLine, lessonPicture, lessonPosterPath, needsVideo, playsUploadedVideo, type LessonPictureSource, type PictureLesson,
} from "@/lib/courses/lesson-list-video";
import type { LessonMedia } from "@/lib/courses/lesson-video-mask";
import { posterPath } from "@/lib/server/media/playback-links";
import { PLACEHOLDER_VIDEO, youTubeThumb } from "@/lib/utils";

const ID = "intro-course-lesson-1";
const YOUTUBE_ID = "dQw4w9WgXcQ";
const OWN = "/api/resources/0123456789abcdef0123456789abcdef";
// What a course read sends for a ready uploaded video, frozen as lessonMediaOf makes it, with and without captions.
const READY: LessonMedia = Object.freeze({ status: "ready", hasCaptions: false });
const READY_WITH_CAPTIONS: LessonMedia = Object.freeze({ status: "ready", hasCaptions: true });
// Course reads send no other status, so the type knows none: this one comes in as untrusted data would.
const PROCESSING = Object.freeze({ status: "processing", hasCaptions: false }) as unknown as LessonMedia;

/** A video lesson with no video yet, as a course read gives it, with the test's changes. */
const lesson = (changes: Partial<PictureLesson> = {}): PictureLesson => ({ id: ID, youtubeId: PLACEHOLDER_VIDEO, ...changes });
/** A ready uploaded video as a course read gives it: the placeholder id beside ready media. */
const uploaded = (changes: Partial<PictureLesson> = {}): PictureLesson => lesson({ media: READY, ...changes });
// A course read gives reading and code lessons an empty id; these also carry ready media, which no
// course read sends them, so only the format keeps them off the uploaded video's rules.
const READING = lesson({ format: "reading", youtubeId: "", media: READY });
const CODE = lesson({ format: "code-tutorial", youtubeId: "", media: READY });

/** Each case's label beside what the rule gave, so a failure names the case. */
const labelled = <T>(cases: readonly (readonly [label: string, lesson: PictureLesson, want: T])[], rule: (lesson: PictureLesson) => T) => ({
  got: cases.map(([label, given]) => [label, rule(given)]),
  want: cases.map(([label, , want]) => [label, want]),
});

describe("playsUploadedVideo", () => {
  it("a ready uploaded video plays in a video lesson, whatever its captions say", () => {
    const lessons = (["video", undefined] as const).flatMap((format) => [READY, READY_WITH_CAPTIONS].map((media) => lesson({ format, media })));
    expect(lessons.map((given) => playsUploadedVideo(given))).toEqual([true, true, true, true]);
  });

  it("no uploaded video plays without ready media, or in a reading or code lesson", () => {
    const lessons = [lesson(), lesson({ media: PROCESSING }), READING, CODE];
    expect(lessons.map((given) => playsUploadedVideo(given))).toEqual([false, false, false, false]);
  });
});

describe("lessonPosterPath", () => {
  // posterPath's module imports node:crypto, which a page can't load, so lessonPosterPath copies its rule.
  it("the poster path is the poster route's, as posterPath builds it", () => {
    const ids = [ID, "abc", "a".repeat(120), "Intro-Course-Lesson-1"];
    expect(ids.map((id) => lessonPosterPath(id))).toEqual(ids.map((id) => posterPath(id)));
  });

  it("no poster path for an id the poster route refuses", () => {
    const ids = ["", "ab", "a".repeat(121), "a/b", "../x", "a b", "a?b", "a.b", "a_b"];
    expect(ids.map((id) => lessonPosterPath(id))).toEqual(ids.map(() => null));
    const thrown = (id: string): string => {
      try {
        return `returned ${posterPath(id)}`;
      } catch (error) {
        return error instanceof TypeError ? "TypeError" : String(error);
      }
    };
    expect(ids.map(thrown)).toEqual(ids.map(() => "TypeError"));
  });
});

describe("lessonPicture", () => {
  it("a lesson's picture: the tutor's own first, then the poster, then YouTube's, then none", () => {
    const own: LessonPictureSource = { kind: "own", src: OWN };
    const poster: LessonPictureSource = { kind: "poster", src: `/api/media/lessons/${ID}/poster/` };
    const { got, want } = labelled<LessonPictureSource | null>([
      ["the own picture, with no video", lesson({ thumbnailUrl: OWN }), own],
      ["the own picture beside a ready upload", uploaded({ thumbnailUrl: OWN }), own],
      ["the own picture beside a real id", lesson({ thumbnailUrl: OWN, youtubeId: YOUTUBE_ID }), own],
      // An empty own picture is none, so an <img src=""> never takes the tile's or the poster's place.
      ["an empty own picture", lesson({ thumbnailUrl: "" }), null],
      ["an empty own picture beside a ready upload", uploaded({ thumbnailUrl: "" }), poster],
      ["a ready upload with the placeholder id", uploaded(), poster],
      ["a ready upload beside a real id", uploaded({ youtubeId: YOUTUBE_ID }), poster],
      ["a real id without media", lesson({ youtubeId: YOUTUBE_ID }), { kind: "youtube", src: youTubeThumb(YOUTUBE_ID) }],
      ["a reading lesson", READING, null],
      ["a code lesson", CODE, null],
      ["the placeholder without media", lesson(), null],
      ["a ready upload whose id the route refuses", uploaded({ id: "a_b" }), null],
    ], lessonPicture);
    expect(got).toEqual(want);
  });
});

describe("needsVideo", () => {
  it("a lesson needs a video only when it is a video lesson with neither a YouTube video nor a ready uploaded one", () => {
    const { got, want } = labelled<boolean>([
      ["the placeholder without media", lesson(), true],
      ["the placeholder in a lesson marked video", lesson({ format: "video" }), true],
      ["the placeholder with media that isn't ready", lesson({ media: PROCESSING }), true],
      // Its id is the placeholder, as course reads give it: beside a real id, today's rule already says false.
      ["a ready upload", uploaded({ youtubeId: PLACEHOLDER_VIDEO }), false],
      ["a real id", lesson({ youtubeId: YOUTUBE_ID }), false],
      ["a reading lesson", READING, false],
      ["a code lesson", CODE, false],
    ], needsVideo);
    expect(got).toEqual(want);
  });
});

describe("adminLessonLine", () => {
  it("the admin's line names the lesson's video", () => {
    const { got, want } = labelled<string>([
      ["a code lesson", lesson({ format: "code-tutorial", youtubeId: "" }), "Code tutorial"],
      ["a code lesson with ready media", CODE, "Code tutorial"],
      ["a reading lesson", lesson({ format: "reading", youtubeId: "" }), "Reading lesson"],
      ["a reading lesson with ready media", READING, "Reading lesson"],
      ["a ready upload with the placeholder id", uploaded(), "Uploaded video"],
      ["the placeholder without media", lesson(), "No video yet"],
      ["a real id", lesson({ youtubeId: YOUTUBE_ID }), "youtu.be/dQw4w9WgXcQ"],
    ], adminLessonLine);
    expect(got).toEqual(want);
  });
});
