import { checkParts, partPlan, readPlannedParts, readUploadSize, type UploadRules } from "@/lib/media/parts";
import { loose, thrownBy } from "./fixtures/errors";
import { refusesField } from "./fixtures/s3";
import { MIB, RULES } from "./fixtures/uploads";

// The part plan (C6): how an upload of a known size is cut into parts, and the checks on the
// parts a caller asks signPartUrls to sign. Each signed URL carries its part's length (K5e), so
// the parts S3 ends up holding are the parts planned here.

const sizesOf = (plan: readonly { readonly size: number }[]): readonly number[] => plan.map((part) => part.size);
const asListed = (plan: readonly { readonly partNumber: number; readonly size: number }[]) =>
  plan.map(({ partNumber, size }) => ({ partNumber, etag: `etag-${partNumber}`, size }));

describe("partPlan", () => {
  it.each([
    ["a size between whole parts", 33 * MIB, [16 * MIB, 16 * MIB, MIB]],
    ["a size of whole parts", 32 * MIB, [16 * MIB, 16 * MIB]],
    ["one byte", 1, [1]],
    ["the size cap, in the 7 parts the cap allows", 100 * MIB, [...Array.from({ length: 6 }, () => 16 * MIB), 4 * MIB]],
  ])("cuts %s into parts of rules.partSize, numbered from 1, with a shorter last part", (_label, size, sizes) => {
    const plan = partPlan(size, RULES);
    expect(sizesOf(plan)).toEqual(sizes);
    expect(plan.map((part) => part.partNumber)).toEqual(sizes.map((_, index) => index + 1));
  });

  it("returns a frozen plan of frozen parts, each with only a part number and a size", () => {
    const plan = partPlan(33 * MIB, RULES);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(plan.every((part) => Object.isFrozen(part))).toBe(true);
    expect(plan.map((part) => Object.keys(part))).toEqual([0, 1, 2].map(() => ["partNumber", "size"]));
  });

  // completeUpload's check passes these parts and their total once S3 holds them.
  it.each([1, 5 * MIB, 16 * MIB + 1, 33 * MIB, 100 * MIB])("cuts %p bytes into parts that checkParts passes, adding up to the size", (size) => {
    expect(checkParts(asListed(partPlan(size, RULES)), RULES)).toStrictEqual({ ok: true, totalBytes: size });
  });

  it.each([
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["2 ** 53, past the safe integers", 2 ** 53],
    ["a number in text", "1"],
    ["no size", undefined],
    ["0", 0],
    ["a negative size", -1],
    ["one byte over rules.maxBytes", 100 * MIB + 1],
  ])("names sizeBytes for %s", (_label, size) => {
    expect(refusesField(() => partPlan(loose<number>(size), RULES), "sizeBytes")).toBe(true);
  });

  it("names sizeBytes for a size that needs more parts than rules.maxParts allows", () => {
    const tight: UploadRules = { ...RULES, maxParts: 2 };
    expect(refusesField(() => partPlan(32 * MIB + 1, tight), "sizeBytes")).toBe(true);
    expect(sizesOf(partPlan(32 * MIB, tight))).toEqual([16 * MIB, 16 * MIB]);
  });

  it.each([
    ["rules", null],
    ["rules.partSize", { ...RULES, partSize: MIB }],
    ["rules.maxParts", { ...RULES, maxParts: 0 }],
    ["rules.maxBytes", { ...RULES, maxBytes: 0 }],
  ])("names %s for rules it cannot use", (field, rules) => {
    expect(refusesField(() => partPlan(MIB, loose<UploadRules>(rules)), field)).toBe(true);
  });

  it("never puts the size in an error message", () => {
    for (const size of [987_654_321_987, 123.456]) {
      const { message } = thrownBy(() => partPlan(size, RULES)) as Error;
      expect(message).toMatch(/^sizeBytes /);
      expect(message).not.toMatch(/987654321987|123\.456/);
    }
  });
});

describe("readUploadSize", () => {
  it("returns a whole number of bytes from 1 to rules.maxBytes", () => {
    expect([1, 100 * MIB].map((size) => readUploadSize(size, "expectedBytes", RULES))).toEqual([1, 100 * MIB]);
  });

  it.each([0, -1, 100 * MIB + 1, 1.5, Number.NaN, "1", null, undefined])("names the field it is given for %p", (size) => {
    expect(refusesField(() => readUploadSize(size, "expectedBytes", RULES), "expectedBytes")).toBe(true);
  });

  it("names rules.maxBytes for rules it cannot use", () => {
    expect(refusesField(() => readUploadSize(1, "expectedBytes", loose<UploadRules>({ ...RULES, maxBytes: "1" })), "rules.maxBytes")).toBe(true);
  });
});

describe("readPlannedParts", () => {
  const part = (partNumber: unknown, size: unknown = MIB) => ({ partNumber, size });

  it("returns a frozen copy in the order given, with only each part's number and size", () => {
    const read = readPlannedParts([{ ...part(3), extra: "dropped" }, part(1, 16 * MIB)], RULES);
    expect(read).toStrictEqual([part(3), part(1, 16 * MIB)]);
    expect(Object.isFrozen(read)).toBe(true);
    expect(read.every((entry) => Object.isFrozen(entry))).toBe(true);
  });

  it("takes part 1 and the last part rules.maxParts allows, of one byte and of rules.partSize", () => {
    expect(readPlannedParts([part(1, 1), part(7, 16 * MIB)], RULES)).toStrictEqual([part(1, 1), part(7, 16 * MIB)]);
  });

  // The parts route runs ListParts before it signs any part past part 8 (ARCHITECTURE.md 8.1).
  it("takes 8 parts, and refuses 9 even when the cap allows each of them", () => {
    const wide: UploadRules = { ...RULES, maxParts: 1024, maxBytes: 1024 * 16 * MIB };
    const run = (count: number) => Array.from({ length: count }, (_, index) => part(index + 1));
    expect(readPlannedParts(run(8), wide)).toHaveLength(8);
    expect(refusesField(() => readPlannedParts(run(9), wide), "parts")).toBe(true);
  });

  it.each([
    ["parts", "an empty list", []],
    ["parts", "a list that is not an array", "parts"],
    ["parts[0]", "an entry that is not an object", [null]],
    ["parts[1]", "a list with a hole", [part(1), , part(3)]],
    ["parts[0].partNumber", "part 0", [part(0)]],
    ["parts[1].partNumber", "a part past rules.maxParts", [part(7), part(8)]],
    ["parts[0].partNumber", "a fractional part number", [part(1.5)]],
    ["parts[0].partNumber", "a part number in text", [part("1")]],
    ["parts[0].size", "an empty part", [part(1, 0)]],
    ["parts[0].size", "a part one byte over rules.partSize", [part(1, 16 * MIB + 1)]],
    ["parts[0].size", "a fractional size", [part(1, 1.5)]],
    ["parts[0].size", "no size", [{ partNumber: 1 }]],
    ["parts[2].partNumber", "a part number repeated with another size", [part(1), part(2), part(1, 2)]],
  ])("names %s for %s", (field, _label, parts) => {
    expect(refusesField(() => readPlannedParts(parts, RULES), field)).toBe(true);
  });

  it("names rules.maxParts for rules it cannot use", () => {
    expect(refusesField(() => readPlannedParts([part(1)], loose<UploadRules>({ ...RULES, maxParts: 0 })), "rules.maxParts")).toBe(true);
  });

  it("never puts a part's number or size in an error message", () => {
    const numberError = thrownBy(() => readPlannedParts([part(987_654)], RULES)) as Error;
    const sizeError = thrownBy(() => readPlannedParts([part(1, 876_543_219)], RULES)) as Error;
    expect([numberError.message, sizeError.message].map((message) => message.split(" ")[0])).toEqual(["parts[0].partNumber", "parts[0].size"]);
    expect([numberError.message, sizeError.message].join(" ")).not.toMatch(/987654|876543219/);
  });
});
