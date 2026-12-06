import type { CreateJobCommandInput } from "@aws-sdk/client-mediaconvert";
import { buildLectureV1Job, type LectureV1Input } from "@/lib/media/profiles/lecture-v1";
import { TEST_MEDIA_CONFIG } from "../fixtures/config";
import { loose } from "../fixtures/errors";
import { LECTURE_V1_EXPECTED, LECTURE_V1_INPUT } from "../fixtures/lecture-v1-expected";
import { refusesField } from "../fixtures/s3";

// The lecture-v1 job of an edit render (E1, Decision 4): only the clip list changes. It holds one
// InputClipping per kept span, in place of the cap clip, and the builder refuses a list that would
// break the hard cost cap. lecture-v1.test.ts holds the job without kept, whose single cap clip
// stays as it was. kept goes in through loose(), the way a route hands it on.

type Span = { readonly startMs: number; readonly endMs: number };

const span = (startMs: number, endMs: number): Span => ({ startMs, endMs });

const withKept = (kept: unknown, maxDurationSeconds = 1800): CreateJobCommandInput =>
  buildLectureV1Job(TEST_MEDIA_CONFIG, loose<LectureV1Input>({ ...LECTURE_V1_INPUT, maxDurationSeconds, kept }));

const clipsOf = (job: CreateJobCommandInput) => job.Settings?.Inputs?.[0]?.InputClippings;

// AWS_SETUP.md step 7.7's two ranges. The end is excluded, so EndTimecode is the frame before it:
// the sample JSON there writes inclusive ends one frame later (00:01:00:00 and 00:03:00:00), which
// would keep a frame more of each cut part.
it("clips an edit render to its kept spans, one InputClipping each, with no cap clip", () => {
  const [input] = LECTURE_V1_EXPECTED.Settings?.Inputs ?? [];
  const clips = [
    { StartTimecode: "00:00:00:00", EndTimecode: "00:00:59:29" },
    { StartTimecode: "00:02:00:00", EndTimecode: "00:02:59:29" },
  ];
  expect(withKept([span(0, 60_000), span(120_000, 180_000)])).toStrictEqual({
    ...LECTURE_V1_EXPECTED,
    Settings: { ...LECTURE_V1_EXPECTED.Settings, Inputs: [{ ...input, InputClippings: clips }] },
  });
});

// A caller that passes kept on for every render sends undefined for a first transcode or its retry.
it("keeps the single cap clip when kept is there but undefined", () => {
  expect(withKept(undefined)).toStrictEqual(LECTURE_V1_EXPECTED);
});

// Under a 600-second cap the kept parts hold at most 18,000 frames and end by 601,000 ms. The cap
// counts frames, not milliseconds: 1 to 600,001 ms keeps 600,000 ms but rounds out to 18,001 frames.
describe("refuses kept spans that are empty, not normalized, longer than maxDurationSeconds or ending past its margin, with a TypeError naming kept", () => {
  it.each<readonly [string, unknown]>([
    ["an empty list", []],
    ["no list", null],
    ["touching spans, which normalizing merges", [span(0, 1000), span(1000, 2000)]],
    ["101 spans, one more than a job takes", Array.from({ length: 101 }, (_, index) => span(index * 1000, index * 1000 + 500))],
    ["one frame longer than maxDurationSeconds", [span(0, 600_001)]],
    ["maxDurationSeconds of milliseconds that round out to one frame more", [span(1, 600_001)]],
    ["an end 1 ms past the margin", [span(0, 1000), span(600_801, 601_001)]],
  ])("refuses %s", (_label, kept) => {
    expect(refusesField(() => withKept(kept, 600), "kept")).toBe(true);
  });

  it("takes exactly maxDurationSeconds of frames, and an end exactly at the margin", () => {
    expect(clipsOf(withKept([span(0, 600_000)], 600))).toStrictEqual([{ StartTimecode: "00:00:00:00", EndTimecode: "00:09:59:29" }]);
    expect(clipsOf(withKept([span(0, 1000), span(600_800, 601_000)], 600))).toStrictEqual([
      { StartTimecode: "00:00:00:00", EndTimecode: "00:00:00:29" },
      { StartTimecode: "00:10:00:24", EndTimecode: "00:10:00:29" },
    ]);
  });
});
