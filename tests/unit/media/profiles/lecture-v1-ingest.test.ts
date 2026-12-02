import type { CreateJobCommandInput, OutputGroup } from "@aws-sdk/client-mediaconvert";
import { audioPrefix, hlsPrefix, postersPrefix } from "@/lib/media/keys";
import {
  buildLectureV1Job,
  isOverDurationCap,
  LECTURE_V1_CLIP_MARGIN_SECONDS,
  LECTURE_V1_MASTER_PLAYLIST,
  lectureV1Outputs,
} from "@/lib/media/profiles/lecture-v1";
import { MAX_DURATION_SECONDS } from "@/lib/media/rules";
import type { MediaConfig } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "../fixtures/config";
import { isRefusalOf, loose, thrownBy } from "../fixtures/errors";
import { ASSET_ID, LECTURE_V1_INPUT, RENDER_ID } from "../fixtures/lecture-v1-expected";
import { refusesField } from "../fixtures/s3";

// What ingest takes from a lecture-v1 render (plan task 2.6): the output keys, which must be the
// keys the job's own Destinations write (CF-8, K6c), and the over-cap rule for a job that clips
// its input one second past the cap (K6a option b).

const DELIVERY = "s3://test-delivery/";

const groupNamed = (job: CreateJobCommandInput, name: string): OutputGroup | undefined =>
  (job.Settings?.OutputGroups ?? []).find((group) => group.Name === name);

// The key a group's Destination names in the delivery bucket.
function destinationKey(group: OutputGroup | undefined): string {
  const settings = group?.OutputGroupSettings;
  const uri = settings?.HlsGroupSettings?.Destination ?? settings?.FileGroupSettings?.Destination ?? "";
  return uri.startsWith(DELIVERY) ? uri.slice(DELIVERY.length) : "";
}

describe("lectureV1Outputs", () => {
  const job = buildLectureV1Job(TEST_MEDIA_CONFIG, LECTURE_V1_INPUT);
  const outputs = () => lectureV1Outputs(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID);

  // MediaConvert names an HLS master <destination>.m3u8, a file output <destination>.<Extension>,
  // and each frame capture <destination>.<7-digit counter>.<Extension>.
  it("derives every key from the built job's Destinations and Extensions", () => {
    const audio = groupNamed(job, "Audio extract");
    const posters = groupNamed(job, "Posters");
    expect(outputs().masterKey).toBe(`${destinationKey(groupNamed(job, "HLS"))}.m3u8`);
    expect(outputs().audioKey).toBe(`${destinationKey(audio)}.${audio?.Outputs?.[0]?.Extension}`);
    expect(outputs().posterPrefix).toBe(`${destinationKey(posters)}.`);
    expect(posters?.Outputs?.[0]?.Extension).toBe("jpg");
  });

  it("names the master playlist, the M4A extract and the frame captures in this render's folders", () => {
    expect(outputs()).toStrictEqual({
      masterKey: `${hlsPrefix(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID)}${LECTURE_V1_MASTER_PLAYLIST}`,
      audioKey: `${audioPrefix(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID)}audio.m4a`,
      posterPrefix: `${postersPrefix(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID)}poster.`,
    });
  });

  it("returns a new, frozen object on every call", () => {
    const first = outputs();
    expect(first).not.toBe(outputs());
    expect(Object.isFrozen(first)).toBe(true);
  });

  it.each<readonly [string, () => unknown]>([
    ["cfg", () => lectureV1Outputs(loose<MediaConfig>(null), ASSET_ID, RENDER_ID)],
    ["keyPrefix", () => lectureV1Outputs({ ...TEST_MEDIA_CONFIG, keyPrefix: "Dev/" }, ASSET_ID, RENDER_ID)],
    ["assetId", () => lectureV1Outputs(TEST_MEDIA_CONFIG, "x", RENDER_ID)],
    ["renderId", () => lectureV1Outputs(TEST_MEDIA_CONFIG, ASSET_ID, loose<string>(5))],
  ])("refuses a bad %s with a TypeError that names it", (field, call) => {
    expect(refusesField(call, field)).toBe(true);
  });
});

describe("the clip margin and isOverDurationCap (K6a b)", () => {
  const CAP_MS = MAX_DURATION_SECONDS * 1000;

  it("clips one second past the cap", () => {
    expect(LECTURE_V1_CLIP_MARGIN_SECONDS).toBe(1);
  });

  it.each<readonly [string, number | null, boolean]>([
    ["of unknown length, as GetJob reports before outputs exist", null, false],
    ["far under the cap", 70_000, false],
    ["exactly at the cap", CAP_MS, false],
    ["500 ms over the cap, as an encoder's rounding can give", CAP_MS + 500, false],
    ["501 ms over the cap", CAP_MS + 501, true],
    ["the whole margin over the cap, as a longer upload gives", CAP_MS + LECTURE_V1_CLIP_MARGIN_SECONDS * 1000, true],
  ])("judges an output %s against the 4-hour cap", (_label, outputMs, over) => {
    expect(isOverDurationCap(outputMs, MAX_DURATION_SECONDS)).toBe(over);
  });

  // An output clipped at the margin must always count as over, and one at the cap never.
  it("keeps its 500 ms tolerance under the margin, at any cap", () => {
    const marginMs = LECTURE_V1_CLIP_MARGIN_SECONDS * 1000;
    const caps = [1, 1800, MAX_DURATION_SECONDS];
    expect(caps.map((cap) => isOverDurationCap(cap * 1000 + marginMs - 1, cap))).toEqual([true, true, true]);
    expect(caps.map((cap) => [isOverDurationCap(cap * 1000 + 500, cap), isOverDurationCap(cap * 1000 + 501, cap)]))
      .toEqual([[false, true], [false, true], [false, true]]);
  });

  it.each<readonly [string, unknown, unknown]>([
    ["outputMs", -1, 1800],
    ["outputMs", 1.5, 1800],
    ["outputMs", "1800000", 1800],
    ["outputMs", undefined, 1800],
    ["outputMs", Number.NaN, 1800],
    ["capSeconds", 1_800_000, 0],
    ["capSeconds", 1_800_000, MAX_DURATION_SECONDS + 1],
    ["capSeconds", 1_800_000, 1800.5],
    ["capSeconds", null, "1800"],
  ])("refuses a bad %s with a TypeError that names it", (field, outputMs, capSeconds) => {
    expect(refusesField(() => isOverDurationCap(loose<number | null>(outputMs), loose<number>(capSeconds)), field)).toBe(true);
  });

  it("never puts the value in a refusal", () => {
    const error = thrownBy(() => isOverDurationCap(-98_765, 1800));
    expect(isRefusalOf(error, "outputMs")).toBe(true);
    expect((error as Error).message).not.toContain("98765");
  });
});
