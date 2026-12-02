import { refusesNaming } from "./fixtures/errors";
import { rejectsField, refusesField } from "./fixtures/s3";

// The shared refusal checks of fixtures/errors.ts and fixtures/s3.ts. A refusal passes only as a
// TypeError whose message starts with the field and a space, as every core message does. An
// engine error that merely holds the name, such as a property read on null or a call to an
// export not written yet, must fail the check, or a missing guard would go unnoticed.

const throwing = (error: Error) => (): never => {
  throw error;
};

const NOT_REFUSALS: readonly (readonly [string, string, string])[] = [
  ["a property read on null", "Cannot read properties of null (reading 'keyPrefix')", "keyPrefix"],
  ["a call to an export that does not exist", "(0 , content_keys_1.contentKeyHex) is not a function", "key"],
  ["a message that names the field after its start", "settings must be an object with a keyPrefix", "keyPrefix"],
  ["a message that starts with a longer name", "keyPrefixes must be empty", "keyPrefix"],
];

describe("refusesNaming, refusesField and rejectsField", () => {
  it("accept a TypeError whose message starts with the field and a space", async () => {
    const call = throwing(new TypeError("keyPrefix must be empty, or 1 to 41 lowercase letters"));
    expect(refusesNaming(call, "keyPrefix")).toBe(true);
    expect(refusesField(call, "keyPrefix")).toBe(true);
    await expect(rejectsField(async () => call(), "keyPrefix")).resolves.toBe(true);
  });

  it.each(NOT_REFUSALS)("do not count %s as a refusal", async (_label, message, field) => {
    const call = throwing(new TypeError(message));
    expect(refusesNaming(call, field)).toBe(false);
    expect(refusesField(call, field)).toBe(false);
    await expect(rejectsField(async () => call(), field)).resolves.toBe(false);
  });

  it("do not count another kind of error, or a call that returns", async () => {
    const call = throwing(new RangeError("keyPrefix must be shorter"));
    expect(refusesNaming(call, "keyPrefix")).toBe(false);
    expect(refusesField(call, "keyPrefix")).toBe(false);
    expect(refusesNaming(() => "keyPrefix must", "keyPrefix")).toBe(false);
    await expect(rejectsField(async () => call(), "keyPrefix")).resolves.toBe(false);
    await expect(rejectsField(async () => "keyPrefix must", "keyPrefix")).resolves.toBe(false);
  });
});
