import type { MediaConfig, UploadSource } from "@/lib/media/types";
import {
  bareEtag,
  bareEtagOrNull,
  checkOpenParts,
  checkParts,
  maxParts,
  PART_SIZE,
  type PartRecord,
  partsCanTotal,
  readStoredParts,
  readUploadRules,
  S3_MAX_PARTS,
  type StoredPart,
  type UploadRules,
  uploadRules,
} from "@/lib/media/parts";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { refusesField } from "./fixtures/s3";
import { GIB, MIB, RULES } from "./fixtures/uploads";

// parts.ts, the pure half of plan task 1.8: part sizes, caps, ETags and the part-list checks.
// uploads.test.ts and uploads-complete.test.ts cover the functions that call S3.

const part = (partNumber: number, size = 16 * MIB, etag = `"etag-${partNumber}"`): PartRecord =>
  Object.freeze({ partNumber, etag, size });
// Parts numbered 1, 2, 3 ... with these sizes.
const sized = (...sizes: readonly number[]): readonly PartRecord[] =>
  Object.freeze(sizes.map((size, index) => part(index + 1, size)));
const storedFor = (list: readonly PartRecord[]): readonly StoredPart[] =>
  Object.freeze(list.map(({ partNumber, etag }) => Object.freeze({ partNumber, etag })));
const failing = (reason: string) => ({ ok: false, reason });

describe("PART_SIZE", () => {
  it("is 16 MiB for a file and 8 MiB for a recording, and cannot change", () => {
    expect(PART_SIZE).toStrictEqual({ file: 16 * MIB, recording: 8 * MIB });
    expect(Object.isFrozen(PART_SIZE)).toBe(true);
  });
});

describe("maxParts", () => {
  it.each([
    [16 * GIB, 16 * MIB, 1024],
    [16 * GIB, 8 * MIB, 2048],
    [100 * MIB, 16 * MIB, 7],
    [96 * MIB, 16 * MIB, 6],
    [96 * MIB + 1, 16 * MIB, 7],
    [5 * MIB, 16 * MIB, 1],
  ])("allows %d bytes in parts of %d bytes as %d parts", (maxBytes, partSize, expected) => {
    expect(maxParts(maxBytes, partSize)).toBe(expected);
  });

  it("never passes S3's 10,000 parts", () => {
    expect(maxParts(100 * GIB, 5 * MIB)).toBe(10_000);
    expect(maxParts(Number.MAX_SAFE_INTEGER, 5 * MIB)).toBe(10_000);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, "100", undefined])("refuses %p as maxBytes", (maxBytes) => {
    expect(refusesField(() => maxParts(loose<number>(maxBytes), 16 * MIB), "maxBytes")).toBe(true);
  });

  it.each([5 * MIB - 1, 5 * GIB + 1, 8 * MIB + 0.5, "16777216", undefined])("refuses %p as partSize", (partSize) => {
    expect(refusesField(() => maxParts(16 * GIB, loose<number>(partSize)), "partSize")).toBe(true);
  });
});

describe("uploadRules", () => {
  it.each([
    ["file", 16 * MIB, 1024],
    ["recording", 8 * MIB, 2048],
  ] as const)("gives a %s upload its part size and part cap under the settings' cap", (source, partSize, cap) => {
    const rules = uploadRules(TEST_MEDIA_CONFIG, source);
    expect(rules).toStrictEqual({ partSize, maxParts: cap, maxBytes: 16 * GIB });
    expect(Object.isFrozen(rules)).toBe(true);
  });

  it.each(["video", "", "FILE", undefined])("refuses %p as the source", (source) => {
    expect(refusesField(() => uploadRules(TEST_MEDIA_CONFIG, loose<UploadSource>(source)), "source")).toBe(true);
  });

  it("refuses settings that are not an object, or a cap that is not a whole number", () => {
    expect(refusesField(() => uploadRules(loose<MediaConfig>(null), "file"), "cfg")).toBe(true);
    const cfg = loose<MediaConfig>({ ...TEST_MEDIA_CONFIG, maxUploadBytes: "17179869184" });
    expect(refusesField(() => uploadRules(cfg, "file"), "maxUploadBytes")).toBe(true);
  });
});

describe("bareEtag", () => {
  it.each([
    ['"abc"', "abc"],
    ["abc", "abc"],
    ['"0a1b2c3d4e5f60718293a4b5c6d7e8f9-12"', "0a1b2c3d4e5f60718293a4b5c6d7e8f9-12"],
  ])("reads %s as %s", (etag, bare) => {
    expect(bareEtag(etag)).toBe(bare);
  });

  it.each(["", '""', '"', '"abc', 'abc"', '""abc""', 'W/"abc"', "a b", 'a"b', "abc\n", "x".repeat(129), 5, undefined])(
    "refuses %p",
    (etag) => {
      expect(refusesField(() => bareEtag(loose<string>(etag)), "etag")).toBe(true);
    },
  );

  it("never puts the value in the message", () => {
    const error = thrownBy(() => bareEtag('distinctive"value'));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/^etag /);
    expect((error as Error).message).not.toContain("distinctive");
  });
});

describe("checkParts", () => {
  it("passes consecutive full parts and gives their total", () => {
    expect(checkParts(sized(16 * MIB, 16 * MIB, 16 * MIB), RULES)).toStrictEqual({ ok: true, totalBytes: 48 * MIB });
  });

  it("lets a short last part through", () => {
    expect(checkParts(sized(16 * MIB, 16 * MIB, 1), RULES)).toStrictEqual({ ok: true, totalBytes: 32 * MIB + 1 });
  });

  it("lets a single short part through, and a middle part between 5 MiB and the part size", () => {
    expect(checkParts(sized(1), RULES)).toStrictEqual({ ok: true, totalBytes: 1 });
    expect(checkParts(sized(16 * MIB, 5 * MIB, 16 * MIB), RULES)).toStrictEqual({ ok: true, totalBytes: 37 * MIB });
  });

  it("passes parts given in any order", () => {
    expect(checkParts([part(3, 2 * MIB), part(1), part(2)], RULES)).toStrictEqual({ ok: true, totalBytes: 34 * MIB });
  });

  it("passes at exactly the part cap and the size cap", () => {
    const list = sized(...Array.from({ length: 6 }, () => 16 * MIB), 4 * MIB);
    expect(checkParts(list, RULES)).toStrictEqual({ ok: true, totalBytes: 100 * MIB });
  });

  it.each([
    ["gap", "a missing middle part", [part(1), part(2), part(4)]],
    ["gap", "a list that does not start at 1", [part(2), part(3)]],
    ["gap", "a repeated part number", [part(1), part(1), part(2)]],
    ["gap", "an empty list", []],
    ["too_many_parts", "8 parts under a cap of 7", sized(...Array.from({ length: 8 }, () => 5 * MIB))],
    ["part_too_large", "a part over the part size", sized(16 * MIB, 16 * MIB + 1)],
    ["part_too_small", "a middle part under 5 MiB", sized(16 * MIB, 5 * MIB - 1, 16 * MIB)],
    ["part_too_small", "a first part under 5 MiB", sized(4 * MIB, 16 * MIB)],
    ["over_size_cap", "a total over the cap", sized(...Array.from({ length: 6 }, () => 16 * MIB), 4 * MIB + 1)],
  ])("reports %s for %s", (reason, _label, list) => {
    expect(checkParts(list, RULES)).toStrictEqual(failing(reason));
  });

  describe("against the server's stored parts", () => {
    const listed = sized(16 * MIB, 16 * MIB, MIB);

    it("passes when the numbers and ETags match, with or without quotes", () => {
      const stored = [{ partNumber: 2, etag: '"etag-2"' }, { partNumber: 3, etag: "etag-3" }, { partNumber: 1, etag: "etag-1" }];
      expect(checkParts(listed, RULES, stored)).toStrictEqual({ ok: true, totalBytes: 33 * MIB });
    });

    it.each([
      ["S3 lacks a stored part", listed.slice(0, 2), storedFor(listed)],
      ["S3 has a part the server never stored", listed, storedFor(listed).slice(0, 2)],
      ["nothing was stored", listed, []],
    ])("reports missing_part when %s", (_label, fromS3, stored) => {
      expect(checkParts(fromS3, RULES, stored)).toStrictEqual(failing("missing_part"));
    });

    it("reports etag_mismatch when one ETag differs", () => {
      const stored = storedFor(listed).map((entry) => (entry.partNumber === 2 ? { ...entry, etag: '"other"' } : entry));
      expect(checkParts(listed, RULES, stored)).toStrictEqual(failing("etag_mismatch"));
    });

    it("checks the stored parts before the shape of the list", () => {
      const gappy = [part(1), part(3)];
      expect(checkParts(gappy, RULES, [{ partNumber: 1, etag: "etag-1" }, { partNumber: 3, etag: "other" }]))
        .toStrictEqual(failing("etag_mismatch"));
      expect(checkParts(gappy, RULES, storedFor(gappy))).toStrictEqual(failing("gap"));
    });
  });

  it("returns a frozen result and leaves frozen inputs as they were", () => {
    const list = Object.freeze([part(2), part(1)]);
    const stored = Object.freeze(storedFor([part(2), part(1)]));
    const result = checkParts(list, RULES, stored);
    expect(Object.isFrozen(result)).toBe(true);
    expect(list.map((entry) => entry.partNumber)).toEqual([2, 1]);
    expect(stored.map((entry) => entry.partNumber)).toEqual([2, 1]);
  });

  it.each([
    ["parts", "not a list", "parts", RULES, undefined],
    ["parts[1]", "a part that is not an object", [part(1), null], RULES, undefined],
    ["parts[0].partNumber", "part number 0", [{ ...part(1), partNumber: 0 }], RULES, undefined],
    ["parts[0].partNumber", "part number 10001", [{ ...part(1), partNumber: 10_001 }], RULES, undefined],
    ["parts[0].partNumber", "a part number in text", [{ ...part(1), partNumber: "1" }], RULES, undefined],
    ["parts[0].size", "a negative size", [part(1, -1)], RULES, undefined],
    ["parts[0].size", "a fractional size", [part(1, 1.5)], RULES, undefined],
    ["parts[0].etag", "an empty ETag", [part(1, MIB, "")], RULES, undefined],
    ["rules", "no rules", [part(1)], null, undefined],
    ["rules.partSize", "a part size under 5 MiB", [part(1)], { ...RULES, partSize: MIB }, undefined],
    ["rules.maxParts", "a part cap of 0", [part(1)], { ...RULES, maxParts: 0 }, undefined],
    ["rules.maxParts", "a part cap over 10,000", [part(1)], { ...RULES, maxParts: 10_001 }, undefined],
    ["rules.maxBytes", "a size cap of 0", [part(1)], { ...RULES, maxBytes: 0 }, undefined],
    ["stored", "stored parts that are not a list", [part(1)], RULES, "parts"],
    ["stored[0].partNumber", "a stored part number of 0", [part(1)], RULES, [{ partNumber: 0, etag: "e" }]],
    ["stored[0].etag", "a stored ETag with a space", [part(1)], RULES, [{ partNumber: 1, etag: "a b" }]],
    ["stored[1].partNumber", "a part number stored twice", [part(1)], RULES, [{ partNumber: 1, etag: "etag-1" }, { partNumber: 1, etag: "etag-1" }]],
  ])("names %s when given %s", (field, _label, list, rules, stored) => {
    const call = () => checkParts(loose<PartRecord[]>(list), loose<UploadRules>(rules), loose<StoredPart[]>(stored));
    expect(refusesField(call, field)).toBe(true);
  });

  it("never puts a value in an error message", () => {
    const error = thrownBy(() => checkParts([part(1, MIB, 'distinctive"etag')], RULES));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/^parts\[0\]\.etag /);
    expect((error as Error).message).not.toContain("distinctive");
  });
});

describe("checkOpenParts", () => {
  it("allows gaps and an empty list while parts are still on their way", () => {
    expect(checkOpenParts([part(1), part(3)], RULES)).toStrictEqual({ ok: true, totalBytes: 32 * MIB });
    expect(checkOpenParts([], RULES)).toStrictEqual({ ok: true, totalBytes: 0 });
  });

  it("leaves the 5 MiB floor to the check at completion", () => {
    expect(checkOpenParts([part(1, 1), part(2)], RULES)).toStrictEqual({ ok: true, totalBytes: 16 * MIB + 1 });
  });

  it.each([
    ["too_many_parts", "a part number over the part cap", [part(8, 5 * MIB)]],
    ["part_too_large", "a part over the part size", [part(2, 16 * MIB + 1)]],
    ["over_size_cap", "a total over the cap", Array.from({ length: 7 }, (_, index) => part(index + 1))],
  ])("reports %s for %s", (reason, _label, list) => {
    expect(checkOpenParts(list, RULES)).toStrictEqual(failing(reason));
  });

  it("validates its input as checkParts does", () => {
    expect(refusesField(() => checkOpenParts(loose<PartRecord[]>("parts"), RULES), "parts")).toBe(true);
    expect(refusesField(() => checkOpenParts([part(1)], loose<UploadRules>({})), "rules.partSize")).toBe(true);
  });
});

// For an upload S3 no longer lists because it was completed: only the total and the part count
// are left to check.
describe("partsCanTotal", () => {
  it.each([
    [0, 1, "one empty part"],
    [16 * MIB, 1, "one full part"],
    [33 * MIB, 3, "two full parts and a short last part"],
    [10 * MIB, 3, "two parts of 5 MiB and an empty last part, the least 3 parts can hold"],
    [48 * MIB, 3, "three full parts, the most 3 parts can hold"],
    [100 * MIB, 7, "the size cap, which is less than 7 full parts would hold"],
    [30 * MIB, 7, "six parts of 5 MiB and an empty last part, the least 7 parts can hold"],
  ])("allows %d bytes in %d parts: %s", (totalBytes, partCount) => {
    expect(partsCanTotal(totalBytes, partCount, RULES)).toBe(true);
  });

  it.each([
    [16 * MIB + 1, 1, "one part over the part size"],
    [10 * MIB - 1, 3, "too little for two parts of at least 5 MiB before the last"],
    [48 * MIB + 1, 3, "more than three full parts hold"],
    [100 * MIB + 1, 7, "over the size cap"],
    [0, 0, "no parts at all"],
    [40 * MIB, 8, "more parts than the part cap of 7"],
  ])("refuses %d bytes in %d parts: %s", (totalBytes, partCount) => {
    expect(partsCanTotal(totalBytes, partCount, RULES)).toBe(false);
  });

  it("allows the total of every part list that checkParts passes", () => {
    const sixFull = Array.from({ length: 6 }, () => 16 * MIB);
    const lists = [sized(0), sized(16 * MIB, MIB), sized(5 * MIB, 5 * MIB, 0), sized(...sixFull, 4 * MIB)];
    for (const list of lists) {
      const check = checkParts(list, RULES);
      expect(check.ok).toBe(true);
      expect(check.ok && partsCanTotal(check.totalBytes, list.length, RULES)).toBe(true);
    }
  });

  it.each([-1, 1.5, Number.NaN, 2 ** 53, "1", undefined])("refuses %p as totalBytes", (totalBytes) => {
    expect(refusesField(() => partsCanTotal(loose<number>(totalBytes), 1, RULES), "totalBytes")).toBe(true);
  });

  it.each([-1, 1.5, 10_001, "3", undefined])("refuses %p as partCount", (partCount) => {
    expect(refusesField(() => partsCanTotal(0, loose<number>(partCount), RULES), "partCount")).toBe(true);
  });

  it("checks the rules as readUploadRules does", () => {
    expect(refusesField(() => partsCanTotal(0, 1, loose<UploadRules>(null)), "rules")).toBe(true);
    expect(refusesField(() => partsCanTotal(0, 1, loose<UploadRules>({ ...RULES, maxParts: 0 })), "rules.maxParts")).toBe(true);
  });

  it("never puts a value in an error message", () => {
    const error = thrownBy(() => partsCanTotal(4321.5, 1, RULES));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/^totalBytes /);
    expect((error as Error).message).not.toContain("4321");
  });
});

describe("S3_MAX_PARTS", () => {
  it("is S3's cap of 10,000 parts", () => {
    expect(S3_MAX_PARTS).toBe(10_000);
  });
});

describe("bareEtagOrNull", () => {
  it.each([['"abc"', "abc"], ["abc", "abc"]])("gives %j as %j", (etag, bare) => {
    expect(bareEtagOrNull(etag)).toBe(bare);
  });

  it.each(["", '""', '"abc', 'a"b', "a b", "x".repeat(129), 5, undefined, null])("gives null for %p", (value) => {
    expect(bareEtagOrNull(value)).toBeNull();
  });
});

describe("readUploadRules", () => {
  it("returns a frozen copy of valid rules", () => {
    const rules = { partSize: 16 * MIB, maxParts: 7, maxBytes: 100 * MIB };
    const read = readUploadRules(rules);
    expect(read).toStrictEqual(rules);
    expect(read).not.toBe(rules);
    expect(Object.isFrozen(read)).toBe(true);
  });

  it.each([
    ["rules", "no rules", null],
    ["rules", "rules that are text", "rules"],
    ["rules.partSize", "a part size under 5 MiB", { ...RULES, partSize: 5 * MIB - 1 }],
    ["rules.maxParts", "a part cap over 10,000", { ...RULES, maxParts: 10_001 }],
    ["rules.maxBytes", "a size cap of 0", { ...RULES, maxBytes: 0 }],
  ])("names %s for %s", (field, _label, value) => {
    expect(refusesField(() => readUploadRules(value), field)).toBe(true);
  });
});

describe("readStoredParts", () => {
  it("returns a frozen copy sorted by part number, with bare ETags, and leaves its input alone", () => {
    const stored = Object.freeze([Object.freeze({ partNumber: 2, etag: '"b"' }), Object.freeze({ partNumber: 1, etag: "a" })]);
    const read = readStoredParts(stored);
    expect(read).toStrictEqual([{ partNumber: 1, etag: "a" }, { partNumber: 2, etag: "b" }]);
    expect(Object.isFrozen(read)).toBe(true);
    expect(read.every((entry) => Object.isFrozen(entry))).toBe(true);
    expect(stored.map((entry) => entry.partNumber)).toEqual([2, 1]);
  });

  it.each([
    ["stored", "a list that is not an array", "parts"],
    ["stored[0]", "a part that is not an object", [null]],
    ["stored[1].partNumber", "part number 0", [{ partNumber: 1, etag: "a" }, { partNumber: 0, etag: "b" }]],
    ["stored[0].etag", "an ETag with a quote inside", [{ partNumber: 1, etag: 'a"b' }]],
    ["stored[1].partNumber", "a part number stored twice with one ETag", [{ partNumber: 1, etag: "a" }, { partNumber: 1, etag: "a" }]],
    ["stored[1].partNumber", "a part number stored twice with two ETags", [{ partNumber: 1, etag: "a" }, { partNumber: 1, etag: "b" }]],
    // Two repeats: the first one in the caller's order is named, by its index before sorting.
    ["stored[2].partNumber", "two repeats, out of order", [3, 1, 1, 3].map((partNumber, index) => ({ partNumber, etag: `e${index}` }))],
  ])("names %s for %s", (field, _label, value) => {
    expect(refusesField(() => readStoredParts(value), field)).toBe(true);
  });

  it("never puts the repeated part number in the message", () => {
    const error = thrownBy(() => readStoredParts([{ partNumber: 4321, etag: "a" }, { partNumber: 4321, etag: "b" }]));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/^stored\[1\]\.partNumber /);
    expect((error as Error).message).not.toContain("4321");
  });
});
