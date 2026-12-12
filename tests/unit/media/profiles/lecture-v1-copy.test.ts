import type { CreateJobCommandInput, OutputGroup } from "@aws-sdk/client-mediaconvert";
import {
  buildLectureV1Job,
  lectureV1Outputs,
  LECTURE_V1_LOWEST_RENDITION_PLAYLIST,
  type LectureV1Input,
} from "@/lib/media/profiles/lecture-v1";
import { TEST_MEDIA_CONFIG } from "../fixtures/config";
import { loose } from "../fixtures/errors";
import {
  ASSET_ID,
  LECTURE_V1_COPY_EXPECTED,
  LECTURE_V1_EXPECTED,
  LECTURE_V1_INPUT,
  RENDER_ID,
} from "../fixtures/lecture-v1-expected";
import { refusesField } from "../fixtures/s3";

// The lecture-v1 job of a video's full-length copy (the TK design's T5 and D5; plan decision 22): copy: true keeps
// the HLS group's 360p rung alone and the M4A extract, with no Posters group, and its input keeps the cap clip, as a
// first transcode's does. The editor plays the copy's 360p rendition and automatic captions read its M4A, so the copy
// needs nothing more. lecture-v1.test.ts holds the job without copy, which stays as it was. copy goes in through
// loose(), the way a route hands it on.

type InputChange = Partial<Record<keyof LectureV1Input, unknown>>;

const build = (change: InputChange = {}): CreateJobCommandInput =>
  buildLectureV1Job(TEST_MEDIA_CONFIG, loose<LectureV1Input>({ ...LECTURE_V1_INPUT, ...change }));

const groupsOf = (job: CreateJobCommandInput): readonly OutputGroup[] => job.Settings?.OutputGroups ?? [];
const hlsOf = (job: CreateJobCommandInput): OutputGroup | undefined => groupsOf(job)[0];
const clipsOf = (job: CreateJobCommandInput) => job.Settings?.Inputs?.[0]?.InputClippings;

const frozenThroughout = (value: unknown): boolean =>
  typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozenThroughout));

describe("buildLectureV1Job with copy: true", () => {
  it("matches A.26's copy variant field for field, filled in for the test settings", () => {
    expect(build({ copy: true })).toStrictEqual(LECTURE_V1_COPY_EXPECTED);
  });

  it("writes one HLS rendition, the lowest rung, whose playlist is the one the editor plays", () => {
    const outputs = hlsOf(build({ copy: true }))?.Outputs ?? [];
    expect(outputs.map((output) => output.NameModifier)).toEqual(["_360p"]);
    expect(`master${outputs[0]?.NameModifier}.m3u8`).toBe(LECTURE_V1_LOWEST_RENDITION_PLAYLIST);
    // The rung itself is the transcode's own 360p output, unchanged.
    const transcode = hlsOf(LECTURE_V1_EXPECTED)?.Outputs?.find((output) => output.NameModifier === "_360p");
    expect(outputs[0]).toStrictEqual(transcode);
  });

  it("has the HLS group and the Audio extract, in that order, and no Posters group", () => {
    expect(groupsOf(build({ copy: true })).map((group) => [group.Name, group.OutputGroupSettings?.Type])).toEqual([
      ["HLS", "HLS_GROUP_SETTINGS"],
      ["Audio extract", "FILE_GROUP_SETTINGS"],
    ]);
  });

  it("keeps the transcode's HLS settings and its Audio extract, field for field", () => {
    const [hls, audio] = groupsOf(build({ copy: true }));
    const [transcodeHls, transcodeAudio] = groupsOf(LECTURE_V1_EXPECTED);
    expect(hls?.OutputGroupSettings).toStrictEqual(transcodeHls?.OutputGroupSettings);
    expect(audio).toStrictEqual(transcodeAudio);
  });

  it("clips its input a second past the cap, as a first transcode does, at every cap", () => {
    expect(clipsOf(build({ copy: true }))).toStrictEqual([{ EndTimecode: "00:30:01:00" }]);
    expect(clipsOf(build({ copy: true, maxDurationSeconds: 600 }))).toStrictEqual([{ EndTimecode: "00:10:01:00" }]);
    expect(clipsOf(build({ copy: true, maxDurationSeconds: 1 }))).toStrictEqual([{ EndTimecode: "00:00:02:00" }]);
  });

  // Ingest reads the keys lectureV1Outputs builds, which the copy's job must still write: lectureV1Outputs is unchanged.
  it("writes its master and its M4A where lectureV1Outputs says ingest reads them", () => {
    const [hls, audio] = groupsOf(build({ copy: true }));
    const outputs = lectureV1Outputs(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID);
    const delivery = `s3://${TEST_MEDIA_CONFIG.deliveryBucket}/`;
    expect(`${hls?.OutputGroupSettings?.HlsGroupSettings?.Destination}.m3u8`).toBe(`${delivery}${outputs.masterKey}`);
    expect(`${audio?.OutputGroupSettings?.FileGroupSettings?.Destination}.m4a`).toBe(`${delivery}${outputs.audioKey}`);
  });

  it("returns a new, deeply frozen object on every call", () => {
    const first = build({ copy: true });
    const second = build({ copy: true });
    expect(first).not.toBe(second);
    expect(first).toStrictEqual(second);
    expect(frozenThroughout(first)).toBe(true);
  });
});

describe("refusals: a TypeError that names copy", () => {
  it.each<readonly [string, unknown]>([
    ["false", false],
    ["text", "yes"],
    ["the number 1", 1],
    ["null", null],
    ["an object", {}],
  ])("refuses copy as %s: only true, or nothing", (_label, copy) => {
    expect(refusesField(() => build({ copy }), "copy")).toBe(true);
  });

  // A copy is the whole take up to the cap; kept spans make an edit render, which is never a copy.
  it.each<readonly [string, unknown]>([
    ["one span", [{ startMs: 0, endMs: 60_000 }]],
    ["an empty list", []],
    ["null", null],
  ])("refuses copy alongside kept as %s", (_label, kept) => {
    expect(refusesField(() => build({ copy: true, kept }), "copy")).toBe(true);
  });
});

describe("a job without copy is unchanged", () => {
  it("builds A.26 as before when copy is left out", () => {
    expect(build()).toStrictEqual(LECTURE_V1_EXPECTED);
  });

  // A caller that passes copy on for every render sends undefined for any other render.
  it("builds A.26 as before when copy is there but undefined, with or without kept", () => {
    expect(build({ copy: undefined })).toStrictEqual(LECTURE_V1_EXPECTED);
    const kept = [{ startMs: 0, endMs: 60_000 }];
    expect(clipsOf(build({ copy: undefined, kept }))).toStrictEqual([{ StartTimecode: "00:00:00:00", EndTimecode: "00:00:59:29" }]);
    expect(groupsOf(build({ copy: undefined, kept })).map((group) => group.Name)).toEqual(["HLS", "Audio extract", "Posters"]);
  });
});
