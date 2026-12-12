import type { CreateJobCommandInput } from "@aws-sdk/client-mediaconvert";
import type { LectureV1Input } from "@/lib/media/profiles/lecture-v1";

// AWS_SETUP.md A.26 written out by hand for the test settings (fixtures/config.ts) and
// LECTURE_V1_INPUT below. Only A.26's placeholders are filled in: the dev-test/ key prefix,
// the test buckets, account 111122223333 and its ARNs, the ids, a made-up key, and the
// 1800-second dev cap. The clip ends one second past the cap (K6a b): EndTimecode 00:30:01:00
// where A.26, with the 4-hour cap, has 04:00:01:00.
// Every other name and number is A.26's. The SDK type checks each field name and enum value
// at compile time. Change this object only after checking the change against A.26.

export const ASSET_ID = "e8a11fbb-9bfd-4d0d-9e81-d007c5eb6c37";
export const RENDER_ID = "c8679fca-e325-470d-a65d-e863c47e6d93";
/** A made-up content key in the form contentKeyHex() writes: 32 lowercase hex digits. */
export const CONTENT_KEY_HEX = "00112233445566778899aabbccddeeff";
export const SOURCE_KEY = `dev-test/assets/${ASSET_ID}/source.webm`;

export const LECTURE_V1_INPUT: LectureV1Input = Object.freeze({
  assetId: ASSET_ID,
  renderId: RENDER_ID,
  sourceKey: SOURCE_KEY,
  contentKeyHex: CONTENT_KEY_HEX,
  maxDurationSeconds: 1800,
});

const RENDER = `s3://test-delivery/dev-test/assets/${ASSET_ID}/renders/${RENDER_ID}`;

export const LECTURE_V1_EXPECTED: CreateJobCommandInput = {
  Role: "arn:aws:iam::111122223333:role/test-mediaconvert",
  Queue: "arn:aws:mediaconvert:us-east-2:111122223333:queues/Default",
  ClientRequestToken: RENDER_ID,
  UserMetadata: { app: "alma41", env: "dev", assetId: ASSET_ID, renderId: RENDER_ID },
  Settings: {
    TimecodeConfig: { Source: "ZEROBASED" },
    Inputs: [
      {
        FileInput: `s3://test-originals/dev-test/assets/${ASSET_ID}/source.webm`,
        TimecodeSource: "ZEROBASED",
        VideoSelector: { Rotate: "AUTO" },
        AudioSelectors: { "Audio Selector 1": { DefaultSelection: "DEFAULT" } },
        InputClippings: [{ EndTimecode: "00:30:01:00" }],
      },
    ],
    OutputGroups: [
      {
        Name: "HLS",
        OutputGroupSettings: {
          Type: "HLS_GROUP_SETTINGS",
          HlsGroupSettings: {
            Destination: `${RENDER}/hls/master`,
            SegmentControl: "SEGMENTED_FILES",
            SegmentLength: 6,
            MinSegmentLength: 0,
            DirectoryStructure: "SINGLE_DIRECTORY",
            ManifestDurationFormat: "FLOATING_POINT",
            Encryption: {
              Type: "STATIC_KEY",
              EncryptionMethod: "AES128",
              InitializationVectorInManifest: "EXCLUDE",
              StaticKeyProvider: {
                StaticKeyValue: "00112233445566778899aabbccddeeff",
                Url: `https://keys.alma41.invalid/${RENDER_ID}`,
              },
            },
            DestinationSettings: { S3Settings: { Encryption: {
              EncryptionType: "SERVER_SIDE_ENCRYPTION_KMS",
              KmsKeyArn: "arn:aws:kms:us-east-2:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab" } } },
          },
        },
        Outputs: [
          {
            NameModifier: "_1080p",
            ContainerSettings: { Container: "M3U8" },
            VideoDescription: {
              Width: 1920, Height: 1080,
              CodecSettings: { Codec: "H_264", H264Settings: {
                RateControlMode: "QVBR", QvbrSettings: { QvbrQualityLevel: 7 }, MaxBitrate: 4500000,
                QualityTuningLevel: "SINGLE_PASS_HQ", SceneChangeDetect: "TRANSITION_DETECTION",
                FramerateControl: "SPECIFIED", FramerateNumerator: 30, FramerateDenominator: 1,
                GopSizeUnits: "SECONDS", GopSize: 2 } },
            },
            AudioDescriptions: [{
              AudioSourceName: "Audio Selector 1",
              CodecSettings: { Codec: "AAC", AacSettings: {
                CodecProfile: "LC", Bitrate: 128000, CodingMode: "CODING_MODE_2_0", SampleRate: 48000 } },
            }],
          },
          {
            NameModifier: "_720p",
            ContainerSettings: { Container: "M3U8" },
            VideoDescription: {
              Width: 1280, Height: 720,
              CodecSettings: { Codec: "H_264", H264Settings: {
                RateControlMode: "QVBR", QvbrSettings: { QvbrQualityLevel: 7 }, MaxBitrate: 2500000,
                QualityTuningLevel: "SINGLE_PASS_HQ", SceneChangeDetect: "TRANSITION_DETECTION",
                FramerateControl: "SPECIFIED", FramerateNumerator: 30, FramerateDenominator: 1,
                GopSizeUnits: "SECONDS", GopSize: 2 } },
            },
            AudioDescriptions: [{
              AudioSourceName: "Audio Selector 1",
              CodecSettings: { Codec: "AAC", AacSettings: {
                CodecProfile: "LC", Bitrate: 128000, CodingMode: "CODING_MODE_2_0", SampleRate: 48000 } },
            }],
          },
          {
            NameModifier: "_360p",
            ContainerSettings: { Container: "M3U8" },
            VideoDescription: {
              Width: 640, Height: 360,
              CodecSettings: { Codec: "H_264", H264Settings: {
                RateControlMode: "QVBR", QvbrSettings: { QvbrQualityLevel: 7 }, MaxBitrate: 800000,
                QualityTuningLevel: "SINGLE_PASS_HQ", SceneChangeDetect: "TRANSITION_DETECTION",
                FramerateControl: "SPECIFIED", FramerateNumerator: 30, FramerateDenominator: 1,
                GopSizeUnits: "SECONDS", GopSize: 2 } },
            },
            AudioDescriptions: [{
              AudioSourceName: "Audio Selector 1",
              CodecSettings: { Codec: "AAC", AacSettings: {
                CodecProfile: "LC", Bitrate: 128000, CodingMode: "CODING_MODE_2_0", SampleRate: 48000 } },
            }],
          },
        ],
      },
      {
        Name: "Audio extract",
        OutputGroupSettings: {
          Type: "FILE_GROUP_SETTINGS",
          FileGroupSettings: {
            Destination: `${RENDER}/audio/audio`,
            DestinationSettings: { S3Settings: { Encryption: {
              EncryptionType: "SERVER_SIDE_ENCRYPTION_KMS",
              KmsKeyArn: "arn:aws:kms:us-east-2:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab" } } },
          },
        },
        Outputs: [
          {
            Extension: "m4a",
            ContainerSettings: { Container: "MP4" },
            AudioDescriptions: [{
              AudioSourceName: "Audio Selector 1",
              CodecSettings: { Codec: "AAC", AacSettings: {
                CodecProfile: "LC", Bitrate: 64000, CodingMode: "CODING_MODE_1_0", SampleRate: 48000 } },
            }],
          },
        ],
      },
      {
        Name: "Posters",
        OutputGroupSettings: {
          Type: "FILE_GROUP_SETTINGS",
          FileGroupSettings: {
            Destination: `${RENDER}/posters/poster`,
            DestinationSettings: { S3Settings: { Encryption: {
              EncryptionType: "SERVER_SIDE_ENCRYPTION_KMS",
              KmsKeyArn: "arn:aws:kms:us-east-2:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab" } } },
          },
        },
        Outputs: [
          {
            Extension: "jpg",
            ContainerSettings: { Container: "RAW" },
            VideoDescription: {
              Width: 1280, Height: 720,
              CodecSettings: { Codec: "FRAME_CAPTURE", FrameCaptureSettings: {
                FramerateNumerator: 1, FramerateDenominator: 10, MaxCaptures: 5, Quality: 80 } },
            },
          },
        ],
      },
    ],
  },
};

// A video's full-length copy (the TK design's D5, plan decision 22): A.26 with the 360p rung alone in the HLS group
// and no Posters group, for the same test settings and LECTURE_V1_INPUT with copy: true. The editor plays the copy's
// 360p rendition and automatic captions read its M4A, so it needs nothing else. Its input keeps the cap clip, as a
// first transcode's does. Written out by hand like the job above: change it only after checking the change against
// A.26's copy variant.
export const LECTURE_V1_COPY_EXPECTED: CreateJobCommandInput = {
  Role: "arn:aws:iam::111122223333:role/test-mediaconvert",
  Queue: "arn:aws:mediaconvert:us-east-2:111122223333:queues/Default",
  ClientRequestToken: RENDER_ID,
  UserMetadata: { app: "alma41", env: "dev", assetId: ASSET_ID, renderId: RENDER_ID },
  Settings: {
    TimecodeConfig: { Source: "ZEROBASED" },
    Inputs: [
      {
        FileInput: `s3://test-originals/dev-test/assets/${ASSET_ID}/source.webm`,
        TimecodeSource: "ZEROBASED",
        VideoSelector: { Rotate: "AUTO" },
        AudioSelectors: { "Audio Selector 1": { DefaultSelection: "DEFAULT" } },
        InputClippings: [{ EndTimecode: "00:30:01:00" }],
      },
    ],
    OutputGroups: [
      {
        Name: "HLS",
        OutputGroupSettings: {
          Type: "HLS_GROUP_SETTINGS",
          HlsGroupSettings: {
            Destination: `${RENDER}/hls/master`,
            SegmentControl: "SEGMENTED_FILES",
            SegmentLength: 6,
            MinSegmentLength: 0,
            DirectoryStructure: "SINGLE_DIRECTORY",
            ManifestDurationFormat: "FLOATING_POINT",
            Encryption: {
              Type: "STATIC_KEY",
              EncryptionMethod: "AES128",
              InitializationVectorInManifest: "EXCLUDE",
              StaticKeyProvider: {
                StaticKeyValue: "00112233445566778899aabbccddeeff",
                Url: `https://keys.alma41.invalid/${RENDER_ID}`,
              },
            },
            DestinationSettings: { S3Settings: { Encryption: {
              EncryptionType: "SERVER_SIDE_ENCRYPTION_KMS",
              KmsKeyArn: "arn:aws:kms:us-east-2:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab" } } },
          },
        },
        Outputs: [
          {
            NameModifier: "_360p",
            ContainerSettings: { Container: "M3U8" },
            VideoDescription: {
              Width: 640, Height: 360,
              CodecSettings: { Codec: "H_264", H264Settings: {
                RateControlMode: "QVBR", QvbrSettings: { QvbrQualityLevel: 7 }, MaxBitrate: 800000,
                QualityTuningLevel: "SINGLE_PASS_HQ", SceneChangeDetect: "TRANSITION_DETECTION",
                FramerateControl: "SPECIFIED", FramerateNumerator: 30, FramerateDenominator: 1,
                GopSizeUnits: "SECONDS", GopSize: 2 } },
            },
            AudioDescriptions: [{
              AudioSourceName: "Audio Selector 1",
              CodecSettings: { Codec: "AAC", AacSettings: {
                CodecProfile: "LC", Bitrate: 128000, CodingMode: "CODING_MODE_2_0", SampleRate: 48000 } },
            }],
          },
        ],
      },
      {
        Name: "Audio extract",
        OutputGroupSettings: {
          Type: "FILE_GROUP_SETTINGS",
          FileGroupSettings: {
            Destination: `${RENDER}/audio/audio`,
            DestinationSettings: { S3Settings: { Encryption: {
              EncryptionType: "SERVER_SIDE_ENCRYPTION_KMS",
              KmsKeyArn: "arn:aws:kms:us-east-2:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab" } } },
          },
        },
        Outputs: [
          {
            Extension: "m4a",
            ContainerSettings: { Container: "MP4" },
            AudioDescriptions: [{
              AudioSourceName: "Audio Selector 1",
              CodecSettings: { Codec: "AAC", AacSettings: {
                CodecProfile: "LC", Bitrate: 64000, CodingMode: "CODING_MODE_1_0", SampleRate: 48000 } },
            }],
          },
        ],
      },
    ],
  },
};
