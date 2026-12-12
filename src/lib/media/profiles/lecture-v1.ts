import type {
  AudioDescription,
  CreateJobCommandInput,
  DestinationSettings,
  Input,
  Output,
  OutputGroup,
} from "@aws-sdk/client-mediaconvert";
import {
  CLIP_FRAMES_PER_SECOND,
  frameTimecode,
  inputClippingsOf,
  keptFrameCount,
  normalizeKeptSpans,
  readKeptSpans,
  type KeptSpan,
} from "../clips";
import { keyPlaceholderUrl } from "../key-url";
import { audioPrefix, hlsPrefix, isContainer, isUuid, originalKey, postersPrefix } from "../keys";
import {
  BUCKET_RULE,
  isBucketName,
  isLabel,
  isMediaRegion,
  isRoleArn,
  KMS_KEY_RULE,
  kmsKeyRegion,
  LABEL_RULE,
  MAX_DURATION_SECONDS,
  queueRegion,
  REGION_RULE,
  ROLE_ARN_RULE,
  SETTINGS_RULE,
  UUID_RULE,
} from "../rules";
import type { MediaConfig } from "../types";

// The lecture-v1 job settings (ARCHITECTURE.md 14.2): field for field the A.26 job file in
// AWS_SETUP.md, which the dev spike validates. Every name and number in the job is A.26's, so a
// change starts there and in tests/unit/media/fixtures/lecture-v1-expected.ts. An edit render's
// job differs only in its input clips, which come from its kept spans through clips.ts. A video's
// full-length copy (copy: true, the TK design's D5) keeps the cap clip but writes only the lowest
// rung and the M4A, with no posters: the editor plays that rung and automatic captions read the
// M4A. The ingest helpers at the end read the job's own names, and the over-cap tolerance is
// theirs alone.

/** What one render of one asset needs. */
export type LectureV1Input = {
  readonly assetId: string;
  readonly renderId: string;
  /** The asset's original in the originals bucket, as originalKey() builds it. */
  readonly sourceKey: string;
  /** The render's own AES-128 key, as contentKeyHex() writes it: 32 lowercase hex digits. */
  readonly contentKeyHex: string;
  /**
   * The lecture cap: whole seconds, from 1 to the settings' maxDurationSeconds. Without kept, the
   * input clip ends LECTURE_V1_CLIP_MARGIN_SECONDS past it; with kept, the last span ends at most
   * that far past it.
   */
  readonly maxDurationSeconds: number;
  /**
   * An edit render's kept spans of the original, as normalizeKeptSpans writes them: one
   * InputClipping each, in place of the cap clip. They hold at most maxDurationSeconds of frames
   * and end at most LECTURE_V1_CLIP_MARGIN_SECONDS past it, so the hard cost cap still holds.
   * Left out, the job clips at the cap as before: a first transcode or its retry.
   */
  readonly kept?: readonly KeptSpan[];
  /**
   * True for a video's full-length copy (plan decision 22): the lowest rung alone and the M4A
   * extract, with no posters, clipped at the cap as a first transcode is. Never with kept.
   */
  readonly copy?: true;
};

/** The keys a lecture-v1 render writes that ingest reads, built as the job's Destinations are (K6c). */
export type LectureV1Outputs = {
  /** The master playlist, in the render's hls/ folder. */
  readonly masterKey: string;
  /** The M4A extract, in the render's audio/ folder. */
  readonly audioKey: string;
  /** What every frame capture's key starts with: MediaConvert adds a 7-digit counter and .jpg. */
  readonly posterPrefix: string;
};

type Fields = Readonly<Record<string, unknown>>;

// One spelling only, the one contentKeyHex() in content-keys.ts writes.
const CONTENT_KEY_HEX = /^[0-9a-f]{32}$/;
const AUDIO_SELECTOR = "Audio Selector 1";

/** One rung of the fixed video ladder. */
type Rung = { readonly name: string; readonly width: number; readonly height: number; readonly maxBitrate: number };

const LADDER: readonly Rung[] = Object.freeze([
  { name: "_1080p", width: 1920, height: 1080, maxBitrate: 4_500_000 },
  { name: "_720p", width: 1280, height: 720, maxBitrate: 2_500_000 },
  { name: "_360p", width: 640, height: 360, maxBitrate: 800_000 },
]);

// The HLS destination's last part. MediaConvert names the master <base>.m3u8 and each rung's
// playlist <base><NameModifier>.m3u8, in the render's hls/ folder.
const PLAYLIST_BASE = "master";
// The file groups' Destination base names and their outputs' extensions.
const AUDIO_BASE = "audio";
const AUDIO_EXTENSION = "m4a";
const POSTER_BASE = "poster";
const POSTER_EXTENSION = "jpg";

/** The master playlist's file name in a lecture-v1 render's hls/ folder. */
export const LECTURE_V1_MASTER_PLAYLIST = `${PLAYLIST_BASE}.m3u8`;

/** The rendition playlists' file names in the render's hls/ folder, in ladder order: 1080p, 720p, 360p. */
export const LECTURE_V1_RENDITION_PLAYLISTS: readonly string[] = Object.freeze(
  LADDER.map((rung) => `${PLAYLIST_BASE}${rung.name}.m3u8`),
);

// The rung with the fewest lines, whatever its place in the ladder. Sorted on a copy: LADDER is frozen.
const LOWEST_RUNG: Rung = [...LADDER].sort((a, b) => a.height - b.height)[0];

/**
 * The lowest rendition's playlist file name in the render's hls/ folder: master_360p.m3u8. The
 * editor plays this one alone from a video's full-length copy (the app plan's decision 22).
 */
export const LECTURE_V1_LOWEST_RENDITION_PLAYLIST = `${PLAYLIST_BASE}${LOWEST_RUNG.name}.m3u8`;

/**
 * How far past the cap the input clip ends, in seconds (K6a option b), and the furthest past it an
 * edit render's last kept span may end. An upload over the cap then gives an output over it, which
 * isOverDurationCap catches; an upload at the cap does not.
 */
export const LECTURE_V1_CLIP_MARGIN_SECONDS = 1;

// Output lengths come out a little off the input's (the fixtures show 41 ms). Half the margin
// still tells an output at the cap from one clipped at the margin.
const OVER_CAP_TOLERANCE_MS = 500;

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const isWhole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;

const matches = (pattern: RegExp, value: unknown): value is string => typeof value === "string" && pattern.test(value);

// The rules of config.ts, from rules.ts, so a hand-made settings object is held to them too.
function settingsOf(cfg: unknown): MediaConfig {
  if (!isObject(cfg)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  if (!isLabel(cfg.env)) throw new TypeError(`env ${LABEL_RULE}`);
  const region = cfg.region;
  if (!isMediaRegion(region)) throw new TypeError(`region ${REGION_RULE}`);
  if (!isBucketName(cfg.originalsBucket)) throw new TypeError(`originalsBucket ${BUCKET_RULE}`);
  // One bucket for both would put playback outputs next to the originals.
  if (!isBucketName(cfg.deliveryBucket) || cfg.deliveryBucket === cfg.originalsBucket) {
    throw new TypeError(`deliveryBucket ${BUCKET_RULE}, and not be the originals bucket`);
  }
  // Each ARN must be in the settings' own Region, which is always a US Region.
  if (kmsKeyRegion(cfg.kmsKeyArn) !== region) throw new TypeError(`kmsKeyArn ${KMS_KEY_RULE}`);
  if (!isRoleArn(cfg.mediaConvertRoleArn)) throw new TypeError(`mediaConvertRoleArn ${ROLE_ARN_RULE}`);
  if (queueRegion(cfg.mediaConvertQueueArn) !== region) {
    throw new TypeError("mediaConvertQueueArn must be a MediaConvert queue ARN in the settings' region");
  }
  if (!isWhole(cfg.maxDurationSeconds, 1, MAX_DURATION_SECONDS)) {
    throw new TypeError(`cfg.maxDurationSeconds must be a whole number from 1 to ${MAX_DURATION_SECONDS}`);
  }
  return cfg as unknown as MediaConfig;
}

// Only the key originalKey() gives this asset, in a container that uploads take.
function isOriginalOf(cfg: MediaConfig, assetId: string, sourceKey: unknown): sourceKey is string {
  if (typeof sourceKey !== "string") return false;
  const container = sourceKey.slice(sourceKey.lastIndexOf(".") + 1);
  return isContainer(container) && originalKey(cfg, assetId, container) === sourceKey;
}

function inputOf(cfg: MediaConfig, input: unknown): LectureV1Input {
  if (!isObject(input)) {
    throw new TypeError("input must be an object with assetId, renderId, sourceKey, contentKeyHex and maxDurationSeconds");
  }
  const { assetId, renderId, sourceKey, contentKeyHex, maxDurationSeconds, kept, copy } = input;
  if (!isUuid(assetId)) throw new TypeError(`assetId ${UUID_RULE}`);
  if (!isUuid(renderId)) throw new TypeError(`renderId ${UUID_RULE}`);
  if (!isOriginalOf(cfg, assetId, sourceKey)) {
    throw new TypeError("sourceKey must be this asset's original under the settings' keyPrefix");
  }
  if (!matches(CONTENT_KEY_HEX, contentKeyHex)) throw new TypeError("contentKeyHex must be 32 lowercase hexadecimal digits");
  if (!isWhole(maxDurationSeconds, 1, cfg.maxDurationSeconds)) {
    throw new TypeError("maxDurationSeconds must be a whole number from 1 to the settings' maxDurationSeconds");
  }
  const job = { assetId, renderId, sourceKey, contentKeyHex, maxDurationSeconds };
  if (copy !== undefined) return { ...job, copy: copyOf(copy, kept) };
  return kept === undefined ? job : { ...job, kept: keptOf(kept, maxDurationSeconds) };
}

// A full-length copy is the original up to the cap clip, never an edit render's kept spans, so kept
// alongside it, even an empty list, is a bug, as any value but true is.
function copyOf(copy: unknown, kept: unknown): true {
  if (copy !== true) throw new TypeError("copy must be true or left out");
  if (kept !== undefined) throw new TypeError("copy must be left out of a job with kept spans");
  return copy;
}

// An edit render's kept spans (E1, Decision 4). The route sends only lists that pass these, so a
// refusal is a bug: one that would read past the cap's frames or its margin breaks the cost cap.
function keptOf(kept: unknown, maxDurationSeconds: number): readonly KeptSpan[] {
  const spans = readKeptSpans(kept);
  if (spans === null) throw new TypeError("kept must be spans that readKeptSpans takes");
  // Normalizing only merges spans, so a list it leaves at the same length is already normalized.
  if (normalizeKeptSpans(spans).length !== spans.length) throw new TypeError("kept must be normalized, as normalizeKeptSpans writes it");
  if (keptFrameCount(spans) > maxDurationSeconds * CLIP_FRAMES_PER_SECOND) {
    throw new TypeError("kept must hold at most maxDurationSeconds of frames");
  }
  if (spans[spans.length - 1].endMs > (maxDurationSeconds + LECTURE_V1_CLIP_MARGIN_SECONDS) * 1000) {
    throw new TypeError("kept must end at most LECTURE_V1_CLIP_MARGIN_SECONDS past maxDurationSeconds");
  }
  return spans;
}

// The cap clip's end: a whole number of seconds, so its frame digits are always 00.
const timecodeAt = (seconds: number): string => frameTimecode(seconds * CLIP_FRAMES_PER_SECOND);

// Freezes every object and array in a job built here, so nothing can change it after its checks.
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach((child) => deepFreeze(child));
    Object.freeze(value);
  }
  return value;
}

const s3Uri = (bucket: string, key: string): string => `s3://${bucket}/${key}`;

const kmsDestination = (kmsKeyArn: string): DestinationSettings => ({
  S3Settings: { Encryption: { EncryptionType: "SERVER_SIDE_ENCRYPTION_KMS", KmsKeyArn: kmsKeyArn } },
});

// AAC-LC at 48 kHz from the one audio selector: stereo in each video rendition, mono in the extract.
const aacAudio = (bitrate: number, codingMode: "CODING_MODE_2_0" | "CODING_MODE_1_0"): AudioDescription => ({
  AudioSourceName: AUDIO_SELECTOR,
  CodecSettings: {
    Codec: "AAC",
    AacSettings: { CodecProfile: "LC", Bitrate: bitrate, CodingMode: codingMode, SampleRate: 48_000 },
  },
});

// H.264 QVBR at an explicit 30 fps, never the source's rate, because variable-frame-rate
// recordings can be rounded up to 50 fps; a 2-second GOP.
const hlsRendition = (rung: Rung): Output => ({
  NameModifier: rung.name,
  ContainerSettings: { Container: "M3U8" },
  VideoDescription: {
    Width: rung.width,
    Height: rung.height,
    CodecSettings: {
      Codec: "H_264",
      H264Settings: {
        RateControlMode: "QVBR",
        QvbrSettings: { QvbrQualityLevel: 7 },
        MaxBitrate: rung.maxBitrate,
        QualityTuningLevel: "SINGLE_PASS_HQ",
        SceneChangeDetect: "TRANSITION_DETECTION",
        FramerateControl: "SPECIFIED",
        FramerateNumerator: 30,
        FramerateDenominator: 1,
        GopSizeUnits: "SECONDS",
        GopSize: 2,
      },
    },
  },
  AudioDescriptions: [aacAudio(128_000, "CODING_MODE_2_0")],
});

function hlsGroup(cfg: MediaConfig, job: LectureV1Input): OutputGroup {
  return {
    Name: "HLS",
    OutputGroupSettings: {
      Type: "HLS_GROUP_SETTINGS",
      HlsGroupSettings: {
        Destination: s3Uri(cfg.deliveryBucket, `${hlsPrefix(cfg, job.assetId, job.renderId)}${PLAYLIST_BASE}`),
        SegmentControl: "SEGMENTED_FILES",
        SegmentLength: 6,
        MinSegmentLength: 0,
        DirectoryStructure: "SINGLE_DIRECTORY",
        ManifestDurationFormat: "FLOATING_POINT",
        // AES-128 over MPEG-2 TS segments, which hls.js decrypts without DRM. The IV stays out
        // of the playlists, so each needs exactly one key line, the only kind the rewriter
        // allows. With no constant IV it follows the segment number, as the SDK documents;
        // smoke step 6 checks that.
        Encryption: {
          Type: "STATIC_KEY",
          EncryptionMethod: "AES128",
          InitializationVectorInManifest: "EXCLUDE",
          StaticKeyProvider: { StaticKeyValue: job.contentKeyHex, Url: keyPlaceholderUrl(job.renderId) },
        },
        DestinationSettings: kmsDestination(cfg.kmsKeyArn),
      },
    },
    // A copy writes the one rung the editor plays, LECTURE_V1_LOWEST_RENDITION_PLAYLIST's.
    Outputs: (job.copy === true ? [LOWEST_RUNG] : LADDER).map(hlsRendition),
  };
}

const fileGroup = (name: string, destination: string, kmsKeyArn: string, output: Output): OutputGroup => ({
  Name: name,
  OutputGroupSettings: {
    Type: "FILE_GROUP_SETTINGS",
    FileGroupSettings: { Destination: destination, DestinationSettings: kmsDestination(kmsKeyArn) },
  },
  Outputs: [output],
});

// The M4A extract that Transcribe and the editor read.
const audioExtract = (): Output => ({
  Extension: AUDIO_EXTENSION,
  ContainerSettings: { Container: "MP4" },
  AudioDescriptions: [aacAudio(64_000, "CODING_MODE_1_0")],
});

// Poster frames: one JPEG every 10 seconds, at most 5.
const posterFrames = (): Output => ({
  Extension: POSTER_EXTENSION,
  ContainerSettings: { Container: "RAW" },
  VideoDescription: {
    Width: 1280,
    Height: 720,
    CodecSettings: {
      Codec: "FRAME_CAPTURE",
      FrameCaptureSettings: { FramerateNumerator: 1, FramerateDenominator: 10, MaxCaptures: 5, Quality: 80 },
    },
  },
});

const sourceInput = (cfg: MediaConfig, job: LectureV1Input): Input => ({
  FileInput: s3Uri(cfg.originalsBucket, job.sourceKey),
  TimecodeSource: "ZEROBASED",
  VideoSelector: { Rotate: "AUTO" },
  AudioSelectors: { [AUDIO_SELECTOR]: { DefaultSelection: "DEFAULT" } },
  // A hard cost cap: nothing past this point is transcoded, however long the upload is. It ends
  // a margin past the lecture cap, so the output shows an upload over the cap (K6a option b). An
  // edit render's clips are its kept spans instead, which inputOf held to the same bounds.
  InputClippings: job.kept === undefined
    ? [{ EndTimecode: timecodeAt(job.maxDurationSeconds + LECTURE_V1_CLIP_MARGIN_SECONDS) }]
    : [...inputClippingsOf(job.kept)],
});

// HLS, the M4A extract and the posters, each file group under its base name in the render's folder.
// A copy has no posters: learners never see it.
function outputGroups(cfg: MediaConfig, job: LectureV1Input): OutputGroup[] {
  const { assetId, renderId } = job;
  const fileIn = (name: string, prefix: string, base: string, output: Output): OutputGroup =>
    fileGroup(name, s3Uri(cfg.deliveryBucket, `${prefix}${base}`), cfg.kmsKeyArn, output);
  const groups = [hlsGroup(cfg, job), fileIn("Audio extract", audioPrefix(cfg, assetId, renderId), AUDIO_BASE, audioExtract())];
  if (job.copy === true) return groups;
  return [...groups, fileIn("Posters", postersPrefix(cfg, assetId, renderId), POSTER_BASE, posterFrames())];
}

/**
 * The CreateJob input for one render: A.26 with the settings' role, queue, buckets and KMS key,
 * and this render's ids, content key and cap. The result is deeply frozen.
 */
export function buildLectureV1Job(cfg: MediaConfig, input: LectureV1Input): CreateJobCommandInput {
  const settings = settingsOf(cfg);
  const job = inputOf(settings, input);
  const { assetId, renderId } = job;
  return deepFreeze<CreateJobCommandInput>({
    Role: settings.mediaConvertRoleArn,
    Queue: settings.mediaConvertQueueArn,
    // A CreateJob retried with the same token within a minute returns the first job, not a second one.
    ClientRequestToken: renderId,
    // Ids only: MediaConvert keeps job records for about three months.
    UserMetadata: { app: "alma41", env: settings.env, assetId, renderId },
    Settings: {
      TimecodeConfig: { Source: "ZEROBASED" },
      Inputs: [sourceInput(settings, job)],
      OutputGroups: outputGroups(settings, job),
    },
  });
}

/**
 * The keys of a lecture-v1 render that ingest reads, from the same base names and extensions the
 * job's Destinations use, so they never come from an event's or GetJob's paths (K6c). Frozen.
 */
export function lectureV1Outputs(cfg: MediaConfig, assetId: string, renderId: string): LectureV1Outputs {
  if (!isObject(cfg)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  // keys.ts checks the key prefix and both ids.
  return Object.freeze({
    masterKey: `${hlsPrefix(cfg, assetId, renderId)}${LECTURE_V1_MASTER_PLAYLIST}`,
    audioKey: `${audioPrefix(cfg, assetId, renderId)}${AUDIO_BASE}.${AUDIO_EXTENSION}`,
    posterPrefix: `${postersPrefix(cfg, assetId, renderId)}${POSTER_BASE}.`,
  });
}

/**
 * True when a render's output runs over the cap it was clipped for: longer than capSeconds by
 * more than 500 ms, which stays under the clip margin. An output length GetJob has not reported
 * yet (null) is not over.
 */
export function isOverDurationCap(outputMs: number | null, capSeconds: number): boolean {
  if (outputMs !== null && !isWhole(outputMs, 0, Number.MAX_SAFE_INTEGER)) {
    throw new TypeError("outputMs must be null or a whole, non-negative number of milliseconds");
  }
  if (!isWhole(capSeconds, 1, MAX_DURATION_SECONDS)) {
    throw new TypeError(`capSeconds must be a whole number from 1 to ${MAX_DURATION_SECONDS}`);
  }
  return outputMs !== null && outputMs > capSeconds * 1000 + OVER_CAP_TOLERANCE_MS;
}
