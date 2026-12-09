import { randomUUID } from "node:crypto";
import { loadMediaConfig } from "@/lib/media/config";
import {
  assetPrefix,
  audioPrefix,
  captionJobPrefix,
  captionKey,
  hlsPrefix,
  isContainer,
  isUuid,
  type KeySettings,
  originalKey,
  postersPrefix,
  renderPrefix,
} from "@/lib/media/keys";
import type { Container } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG, TEST_MEDIA_ENV } from "./fixtures/config";
import { refusesNaming, thrownBy } from "./fixtures/errors";
import { BAD_KEY_PREFIXES, GOOD_KEY_PREFIXES } from "./fixtures/rule-samples";

// Object keys hold opaque ids only (ARCHITECTURE.md 6.6). TEST_MEDIA_CONFIG has the dev prefix
// "dev-test/"; loadMediaConfig gives prod an empty prefix, so its keys start at the bucket root.

const ASSET = "3f2b8c1e-6d4a-4e7b-9c2d-1a5f0e8b7c6d";
const RENDER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const CAPTION = "9e8d7c6b-5a49-4382-a716-f5e4d3c2b1a0";
const JOB = "7d1e2f3a-4b5c-4d6e-8f70-8192a3b4c5d6";
const CONTAINERS: readonly Container[] = ["webm", "mp4", "mov", "mkv"];
const PRODUCTION: KeySettings = { keyPrefix: "" };

type Ids = { readonly asset: string; readonly render: string; readonly caption: string; readonly job: string };
const IDS: Ids = { asset: ASSET, render: RENDER, caption: CAPTION, job: JOB };

// Every key and prefix the module builds for one set of ids.
const everyKey = (settings: KeySettings, ids: Ids = IDS): readonly string[] => [
  assetPrefix(settings, ids.asset),
  ...CONTAINERS.map((container) => originalKey(settings, ids.asset, container)),
  renderPrefix(settings, ids.asset, ids.render),
  hlsPrefix(settings, ids.asset, ids.render),
  audioPrefix(settings, ids.asset, ids.render),
  postersPrefix(settings, ids.asset, ids.render),
  captionKey(settings, ids.asset, ids.caption),
  captionJobPrefix(settings, ids.asset, ids.job),
];

const BAD_IDS: readonly (readonly [string, string])[] = [
  ["a relative path", "../x"],
  ["an uppercase UUID", ASSET.toUpperCase()],
  ["a UUID with one uppercase letter", ASSET.replace("f", "F")],
  ["an empty string", ""],
  ["a UUID with a slash for a hyphen", ASSET.replace("-", "/")],
  ["a UUID with a slash after it", `${ASSET}/`],
  ["a UUID with a slash before it", `/${ASSET}`],
  ["a UUID with a path after it", `${ASSET}/../x`],
  ["dots in the shape of a UUID", "........-....-....-....-............"],
  ["a UUID in braces", `{${ASSET}}`],
  ["a URN", `urn:uuid:${ASSET}`],
  ["a UUID without hyphens", ASSET.replace(/-/g, "")],
  ["hyphens in the wrong places", "3f2b8c1e6-d4a-4e7b-9c2d-1a5f0e8b7c6d"],
  ["a UUID with a trailing newline", `${ASSET}\n`],
  ["a UUID with spaces around it", ` ${ASSET} `],
  ["a letter that is not hex", `${ASSET.slice(0, -1)}g`],
  ["one character short", ASSET.slice(0, -1)],
  ["one character long", `${ASSET}0`],
];

const NOT_STRINGS: readonly unknown[] = [undefined, null, 42, [ASSET], { toString: () => ASSET }];

type IdSlot = {
  readonly label: string;
  readonly field: "assetId" | "renderId" | "captionId" | "jobId";
  readonly build: (id: string) => string;
};

// Each place an id goes, so a bad id is tried in every one of them.
const ID_SLOTS: readonly IdSlot[] = [
  { label: "assetPrefix assetId", field: "assetId", build: (id) => assetPrefix(TEST_MEDIA_CONFIG, id) },
  { label: "originalKey assetId", field: "assetId", build: (id) => originalKey(TEST_MEDIA_CONFIG, id, "mp4") },
  { label: "renderPrefix assetId", field: "assetId", build: (id) => renderPrefix(TEST_MEDIA_CONFIG, id, RENDER) },
  { label: "hlsPrefix assetId", field: "assetId", build: (id) => hlsPrefix(TEST_MEDIA_CONFIG, id, RENDER) },
  { label: "audioPrefix assetId", field: "assetId", build: (id) => audioPrefix(TEST_MEDIA_CONFIG, id, RENDER) },
  { label: "postersPrefix assetId", field: "assetId", build: (id) => postersPrefix(TEST_MEDIA_CONFIG, id, RENDER) },
  { label: "captionKey assetId", field: "assetId", build: (id) => captionKey(TEST_MEDIA_CONFIG, id, CAPTION) },
  { label: "renderPrefix renderId", field: "renderId", build: (id) => renderPrefix(TEST_MEDIA_CONFIG, ASSET, id) },
  { label: "hlsPrefix renderId", field: "renderId", build: (id) => hlsPrefix(TEST_MEDIA_CONFIG, ASSET, id) },
  { label: "audioPrefix renderId", field: "renderId", build: (id) => audioPrefix(TEST_MEDIA_CONFIG, ASSET, id) },
  { label: "postersPrefix renderId", field: "renderId", build: (id) => postersPrefix(TEST_MEDIA_CONFIG, ASSET, id) },
  { label: "captionKey captionId", field: "captionId", build: (id) => captionKey(TEST_MEDIA_CONFIG, ASSET, id) },
  { label: "captionJobPrefix assetId", field: "assetId", build: (id) => captionJobPrefix(TEST_MEDIA_CONFIG, id, JOB) },
  { label: "captionJobPrefix jobId", field: "jobId", build: (id) => captionJobPrefix(TEST_MEDIA_CONFIG, ASSET, id) },
];

const BUILDERS: readonly (readonly [string, (settings: KeySettings) => string])[] = [
  ["assetPrefix", (settings) => assetPrefix(settings, ASSET)],
  ["originalKey", (settings) => originalKey(settings, ASSET, "mp4")],
  ["renderPrefix", (settings) => renderPrefix(settings, ASSET, RENDER)],
  ["hlsPrefix", (settings) => hlsPrefix(settings, ASSET, RENDER)],
  ["audioPrefix", (settings) => audioPrefix(settings, ASSET, RENDER)],
  ["postersPrefix", (settings) => postersPrefix(settings, ASSET, RENDER)],
  ["captionKey", (settings) => captionKey(settings, ASSET, CAPTION)],
  ["captionJobPrefix", (settings) => captionJobPrefix(settings, ASSET, JOB)],
];

describe("key shapes (ARCHITECTURE.md 6.6)", () => {
  describe.each([
    ["with the dev prefix", TEST_MEDIA_CONFIG, "dev-test/"],
    ["without a prefix, as in production", PRODUCTION, ""],
  ])("%s", (_label, settings, prefix) => {
    it("puts an asset's objects under assets/<assetId>/", () => {
      expect(assetPrefix(settings, ASSET)).toBe(`${prefix}assets/${ASSET}/`);
    });

    it.each(CONTAINERS)("names the original source.%s", (container) => {
      expect(originalKey(settings, ASSET, container)).toBe(`${prefix}assets/${ASSET}/source.${container}`);
    });

    it("puts a render under renders/<renderId>/, with hls/, audio/ and posters/ beside each other", () => {
      expect(renderPrefix(settings, ASSET, RENDER)).toBe(`${prefix}assets/${ASSET}/renders/${RENDER}/`);
      expect(hlsPrefix(settings, ASSET, RENDER)).toBe(`${prefix}assets/${ASSET}/renders/${RENDER}/hls/`);
      expect(audioPrefix(settings, ASSET, RENDER)).toBe(`${prefix}assets/${ASSET}/renders/${RENDER}/audio/`);
      expect(postersPrefix(settings, ASSET, RENDER)).toBe(`${prefix}assets/${ASSET}/renders/${RENDER}/posters/`);
    });

    it("names a caption captions/<captionId>.vtt", () => {
      expect(captionKey(settings, ASSET, CAPTION)).toBe(`${prefix}assets/${ASSET}/captions/${CAPTION}.vtt`);
    });

    it("puts a caption job's output under captions/auto/<jobId>/", () => {
      expect(captionJobPrefix(settings, ASSET, JOB)).toBe(`${prefix}assets/${ASSET}/captions/auto/${JOB}/`);
    });
  });

  it("spells out one dev key in full", () => {
    expect(originalKey(TEST_MEDIA_CONFIG, ASSET, "webm"))
      .toBe("dev-test/assets/3f2b8c1e-6d4a-4e7b-9c2d-1a5f0e8b7c6d/source.webm");
  });

  it("reads only the prefix, so a whole MediaConfig and a bare { keyPrefix } give the same keys", () => {
    expect(everyKey(TEST_MEDIA_CONFIG)).toEqual(everyKey({ keyPrefix: TEST_MEDIA_CONFIG.keyPrefix }));
  });
});

describe("isUuid", () => {
  it("accepts canonical lowercase UUIDs, whatever their version", () => {
    const ids = [ASSET, RENDER, CAPTION, "01234567-89ab-cdef-0123-456789abcdef", "00000000-0000-0000-0000-000000000000"];
    expect(ids.filter((id) => !isUuid(id))).toEqual([]);
  });

  it("accepts every id crypto.randomUUID makes, which is how the app makes its ids", () => {
    const ids = Array.from({ length: 500 }, () => randomUUID());
    expect(ids.filter((id) => !isUuid(id))).toEqual([]);
  });

  it.each(BAD_IDS)("refuses %s", (_label, id) => {
    expect(isUuid(id)).toBe(false);
  });

  it.each(NOT_STRINGS)("refuses the non-string %p", (value) => {
    expect(isUuid(value)).toBe(false);
  });
});

describe("isContainer", () => {
  it.each(CONTAINERS)("accepts %s", (container) => {
    expect(isContainer(container)).toBe(true);
  });

  it.each(["avi", "MP4", "mp4 ", " mp4", "", "mp4/../x", "source.mp4", "matroska", "constructor", "__proto__", "toString"])(
    "refuses %j",
    (value) => {
      expect(isContainer(value)).toBe(false);
    },
  );

  it.each([undefined, null, 4, ["mp4"], { toString: () => "mp4" }])("refuses the non-string %p", (value) => {
    expect(isContainer(value)).toBe(false);
  });
});

describe("the key builders refuse bad input with a TypeError naming the field", () => {
  it.each(BAD_IDS)("refuse %s in every id", (_label, id) => {
    const accepted = ID_SLOTS.filter(({ field, build }) => !refusesNaming(() => build(id), field)).map(({ label }) => label);
    expect(accepted).toEqual([]);
  });

  it.each(NOT_STRINGS)("refuse the non-string id %p in every id", (id) => {
    const accepted = ID_SLOTS
      .filter(({ field, build }) => !refusesNaming(() => build(id as string), field))
      .map(({ label }) => label);
    expect(accepted).toEqual([]);
  });

  it.each(["avi", "MP4", "mp4 ", "", "mp4/../x", "matroska", "constructor", "__proto__", "toString"])(
    "refuse the container %j",
    (container) => {
      expect(refusesNaming(() => originalKey(TEST_MEDIA_CONFIG, ASSET, container as Container), "container")).toBe(true);
    },
  );

  it.each(BAD_KEY_PREFIXES)("refuse the prefix %j in every builder", (keyPrefix) => {
    const accepted = BUILDERS.filter(([, build]) => !refusesNaming(() => build({ keyPrefix }), "keyPrefix")).map(([name]) => name);
    expect(accepted).toEqual([]);
  });

  // Settings that are not an object are refused by their own check, before keyPrefix is read.
  it.each<readonly [string, string, unknown]>([
    ["a bare prefix string", "settings", "dev-test/"],
    ["null", "settings", null],
    ["undefined", "settings", undefined],
    ["an object without keyPrefix", "keyPrefix", {}],
    ["an undefined keyPrefix", "keyPrefix", { keyPrefix: undefined }],
    ["a numeric keyPrefix", "keyPrefix", { keyPrefix: 5 }],
    ["a keyPrefix that only converts to text", "keyPrefix", { keyPrefix: { toString: () => "dev-test/" } }],
  ])("refuse %s as the settings, naming %s", (_label, field, settings) => {
    const accepted = BUILDERS
      .filter(([, build]) => !refusesNaming(() => build(settings as KeySettings), field))
      .map(([name]) => name);
    expect(accepted).toEqual([]);
  });

  it("never put the refused value in the message", () => {
    const distinctive = "zq-distinctive-7731";
    const errors = [
      thrownBy(() => assetPrefix(TEST_MEDIA_CONFIG, distinctive)),
      thrownBy(() => renderPrefix(TEST_MEDIA_CONFIG, ASSET, distinctive)),
      thrownBy(() => captionKey(TEST_MEDIA_CONFIG, ASSET, distinctive)),
      thrownBy(() => captionJobPrefix(TEST_MEDIA_CONFIG, ASSET, distinctive)),
      thrownBy(() => originalKey(TEST_MEDIA_CONFIG, ASSET, distinctive as Container)),
      thrownBy(() => assetPrefix({ keyPrefix: `${distinctive}/x/` }, ASSET)),
    ];
    const messages = errors.map((error) => (error instanceof TypeError ? error.message : "no TypeError"));
    expect(messages).not.toContain("no TypeError");
    expect(messages.filter((message) => message.includes(distinctive))).toEqual([]);
  });
});

// keys.ts applies the shared prefix rule of rules.ts, the one config.ts applies to
// MEDIA_KEY_PREFIX, so a hand-made settings object is held to it too; rules.test.ts holds the
// rule to these samples, and the builders' refusals of BAD_KEY_PREFIXES are tested above.
describe("the shared prefix rule", () => {
  it.each(GOOD_KEY_PREFIXES)("accepts %j", (keyPrefix) => {
    expect(assetPrefix({ keyPrefix }, ASSET)).toBe(`${keyPrefix}assets/${ASSET}/`);
  });

  it("accepts the empty prefix that loadMediaConfig gives prod", () => {
    const prod = loadMediaConfig({ ...TEST_MEDIA_ENV, NODE_ENV: "production", MEDIA_ENV: "prod", MEDIA_KEY_PREFIX: undefined });
    expect(prod.keyPrefix).toBe("");
    expect(originalKey(prod, ASSET, "mp4")).toBe(`assets/${ASSET}/source.mp4`);
  });
});

describe("every key and prefix", () => {
  const SETTINGS: readonly (readonly [string, KeySettings])[] = [
    ["the dev prefix", TEST_MEDIA_CONFIG],
    ["no prefix", PRODUCTION],
    ["a one-character prefix", { keyPrefix: "a/" }],
    ["the longest prefix", { keyPrefix: `${"a".repeat(41)}/` }],
  ];
  // Fixed ids, between them using every hex digit, then ids made the way the app makes them.
  const ID_SETS: readonly Ids[] = [
    IDS,
    {
      asset: "01234567-89ab-cdef-0123-456789abcdef",
      render: "fedcba98-7654-3210-fedc-ba9876543210",
      caption: "00000000-0000-0000-0000-000000000000",
      job: "13579bdf-2468-ace0-1357-9bdf2468ace0",
    },
    ...Array.from({ length: 20 }, () => ({ asset: randomUUID(), render: randomUUID(), caption: randomUUID(), job: randomUUID() })),
  ];

  it.each(SETTINGS)("starts with the prefix and then assets/, for %s", (_label, settings) => {
    const keys = ID_SETS.flatMap((ids) => everyKey(settings, ids));
    expect(keys.filter((key) => !key.startsWith(`${settings.keyPrefix}assets/`))).toEqual([]);
  });

  it.each(SETTINGS)("never contains // or .., for %s", (_label, settings) => {
    const keys = ID_SETS.flatMap((ids) => everyKey(settings, ids));
    expect(keys.filter((key) => key.includes("//") || key.includes(".."))).toEqual([]);
  });

  it("sits inside its asset's prefix, and a render's outputs inside the render's prefix", () => {
    const outside = ID_SETS.flatMap((ids) => {
      const asset = assetPrefix(TEST_MEDIA_CONFIG, ids.asset);
      const render = renderPrefix(TEST_MEDIA_CONFIG, ids.asset, ids.render);
      const outputs = [
        hlsPrefix(TEST_MEDIA_CONFIG, ids.asset, ids.render),
        audioPrefix(TEST_MEDIA_CONFIG, ids.asset, ids.render),
        postersPrefix(TEST_MEDIA_CONFIG, ids.asset, ids.render),
      ];
      return [
        ...everyKey(TEST_MEDIA_CONFIG, ids).filter((key) => !key.startsWith(asset)),
        ...outputs.filter((key) => key === render || !key.startsWith(render)),
      ];
    });
    expect(outside).toEqual([]);
  });

  // Transcribe writes a job's raw output into its own folder, which the app's caption files can
  // never share: a caption file is one .vtt named for its id, directly under captions/.
  it("keeps the job folders apart from caption files: no captionKey lies under captions/auto/, and no job folder is a captionKey", () => {
    const pairs = Array.from({ length: 50 }, () => [randomUUID(), randomUUID()] as const);
    const mixed = pairs.flatMap(([asset, id]) => {
      const auto = `${assetPrefix(TEST_MEDIA_CONFIG, asset)}captions/auto/`;
      const job = captionJobPrefix(TEST_MEDIA_CONFIG, asset, id);
      const caption = captionKey(TEST_MEDIA_CONFIG, asset, id);
      return [
        ...(job.startsWith(auto) ? [] : [`job folder outside captions/auto/: ${job}`]),
        ...(job.endsWith(".vtt") ? [`job folder named like a file: ${job}`] : []),
        ...(caption.startsWith(auto) || caption.startsWith(job) ? [`caption file inside a job folder: ${caption}`] : []),
      ];
    });
    expect(mixed).toEqual([]);
  });
});
