// The one definition of the lesson video mask (plan task 2.11): the SQL that tells a course read
// whether a lesson has a live pipeline video, and the two pure rules that turn those flags into
// the lesson's youtubeId and media. getCourses uses all of it; the export routes reuse the join,
// the flag and the YouTube rule.
import {
  HAS_LIVE_VIDEO, LESSON_MEDIA_JOIN, LIVE_ASSET_JOIN, LIVE_VIDEO_READY, lessonMediaOf, maskedYoutubeId,
} from "@/lib/courses/lesson-video-mask";
import { PLACEHOLDER_VIDEO } from "@/lib/utils";

const YOUTUBE = "dQw4w9WgXcQ";
const VIDEO_FORMATS = ["video", null, undefined] as const;
const TEXT_FORMATS = ["reading", "code-tutorial"] as const;
// Only a real true counts, so rows that lack the columns (older mocks, other queries) read as no video.
const NOT_TRUE: readonly unknown[] = [false, null, undefined, "true", "t", 1, {}];

describe("the lesson video mask's SQL", () => {
  it("joins a lesson's media row only for the lesson's current course, since lesson ids can be re-used", () => {
    expect(LESSON_MEDIA_JOIN).toBe("LEFT JOIN lesson_media lm ON lm.lesson_id = l.id AND lm.course_slug = l.course_slug");
  });

  it("counts only the live pointer as a live video, never a pending upload", () => {
    expect(HAS_LIVE_VIDEO).toBe("(lm.asset_id IS NOT NULL) AS has_live_video");
  });

  it("calls the live asset ready only when it is ready, not deleted and of the course's university", () => {
    expect(LIVE_ASSET_JOIN).toBe("LEFT JOIN media_assets ma ON ma.id = lm.asset_id");
    // IS NOT DISTINCT FROM, because a plain = is never true for a platform course's two NULLs.
    expect(LIVE_VIDEO_READY).toBe(
      "(ma.status = 'ready' AND ma.deleted_at IS NULL AND ma.university_id IS NOT DISTINCT FROM c.university_id) AS live_video_ready",
    );
  });

  it("holds no parameters, statement ends or pending pointers, so any query can splice it in", () => {
    for (const sql of [LESSON_MEDIA_JOIN, HAS_LIVE_VIDEO, LIVE_ASSET_JOIN, LIVE_VIDEO_READY]) {
      expect(sql).not.toMatch(/\$|;|pending_asset_id|--/);
    }
  });
});

describe("maskedYoutubeId", () => {
  it.each(VIDEO_FORMATS)("gives a video lesson (format %p) with a live video the placeholder, whatever id it holds", (format) => {
    for (const stored of [YOUTUBE, PLACEHOLDER_VIDEO, ""]) {
      expect(maskedYoutubeId(format, stored, true)).toBe(PLACEHOLDER_VIDEO);
    }
  });

  it.each(NOT_TRUE)("leaves the id alone unless the live flag is exactly true (%p)", (flag) => {
    expect(maskedYoutubeId("video", YOUTUBE, flag)).toBe(YOUTUBE);
    expect(maskedYoutubeId(null, YOUTUBE, flag)).toBe(YOUTUBE);
  });

  it.each(TEXT_FORMATS)("leaves a %s lesson's id alone, live video or not", (format) => {
    expect(maskedYoutubeId(format, "", true)).toBe("");
    expect(maskedYoutubeId(format, YOUTUBE, true)).toBe(YOUTUBE);
  });

  it("refuses a youtubeId or format that isn't text, naming the field and never the value", () => {
    expect(() => maskedYoutubeId("video", 4242 as unknown as string, true)).toThrow(new TypeError("youtubeId must be text"));
    expect(() => maskedYoutubeId(null, undefined as unknown as string, true)).toThrow(new TypeError("youtubeId must be text"));
    expect(() => maskedYoutubeId(4242 as unknown as string, YOUTUBE, true)).toThrow(new TypeError("format must be text or empty"));
    expect(() => maskedYoutubeId({ secret: 1 } as unknown as string, YOUTUBE, false)).toThrow(new TypeError("format must be text or empty"));
  });
});

describe("lessonMediaOf", () => {
  it.each(VIDEO_FORMATS)("says a video lesson (format %p) with a ready live video has ready media, without captions yet", (format) => {
    expect(lessonMediaOf(format, true)).toEqual({ status: "ready", hasCaptions: false });
  });

  it("hands out a new frozen object each time, carrying no ids", () => {
    const first = lessonMediaOf("video", true);
    const second = lessonMediaOf("video", true);
    expect(first).not.toBe(second);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.keys(first ?? {})).toEqual(["status", "hasCaptions"]);
  });

  it.each(NOT_TRUE)("gives nothing unless the ready flag is exactly true (%p)", (flag) => {
    expect(lessonMediaOf("video", flag)).toBeUndefined();
    expect(lessonMediaOf(undefined, flag)).toBeUndefined();
  });

  it.each(TEXT_FORMATS)("gives a %s lesson nothing, even with a ready live video", (format) => {
    expect(lessonMediaOf(format, true)).toBeUndefined();
  });

  it("refuses a format that isn't text, naming the field and never the value", () => {
    expect(() => lessonMediaOf(4242 as unknown as string, true)).toThrow(new TypeError("format must be text or empty"));
    expect(() => lessonMediaOf(["video"] as unknown as string, false)).toThrow(new TypeError("format must be text or empty"));
  });
});
