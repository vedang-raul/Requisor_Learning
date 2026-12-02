import { type ClientOptions, checkedClientOptions, checkedRegion } from "@/lib/media/client-options";
import { MEDIA_REGIONS, REGION_RULE, SETTINGS_RULE } from "@/lib/media/rules";
import type { MediaConfig } from "@/lib/media/types";
import { loose, thrownBy } from "./fixtures/errors";
import { refusesField, TEST_CREDENTIALS } from "./fixtures/s3";

// The argument checks both AWS clients share (plan step R). s3-client.ts and jobs.ts build their
// clients from what these return, so the two clients differ only in the SDK settings they pin.

const SETTINGS: Pick<MediaConfig, "region"> = Object.freeze({ region: "us-east-2" });
const HANDLER = Object.freeze({ handle: () => Promise.resolve({ response: {} }) });

const messageOf = (call: () => unknown): string => {
  const error = thrownBy(call);
  return error instanceof TypeError ? error.message : "no TypeError";
};

describe("checkedRegion", () => {
  it.each(MEDIA_REGIONS)("gives %s from the settings", (region) => {
    expect(checkedRegion({ region })).toBe(region);
  });

  it.each([null, undefined, "us-east-2", 7])("refuses %p as the settings, in the shared words", (cfg) => {
    expect(messageOf(() => checkedRegion(loose<MediaConfig>(cfg)))).toBe(`cfg ${SETTINGS_RULE}`);
  });

  it.each(["eu-west-1", "us-gov-west-1", "US-EAST-2", "", undefined, 2, "constructor"])(
    "refuses the Region %p, in the shared words",
    (region) => {
      expect(messageOf(() => checkedRegion(loose<MediaConfig>({ region })))).toBe(`region ${REGION_RULE}`);
    },
  );
});

describe("checkedClientOptions", () => {
  it("gives the Region alone when no option is set, with no empty keys for the SDK to read", () => {
    const checked = checkedClientOptions(SETTINGS, {});
    expect(checked).toStrictEqual({ region: "us-east-2" });
  });

  it("copies the credentials, so a mark the SDK writes into them never reaches the caller's object", () => {
    const credentials = { ...TEST_CREDENTIALS };
    const checked = checkedClientOptions(SETTINGS, { credentials });
    expect(checked.credentials).toStrictEqual({ ...TEST_CREDENTIALS });
    expect(checked.credentials).not.toBe(credentials);
  });

  it("keeps a session token", () => {
    const credentials = { ...TEST_CREDENTIALS, sessionToken: "test-session-token" };
    expect(checkedClientOptions(SETTINGS, { credentials }).credentials).toStrictEqual(credentials);
  });

  it("passes the request handler on as given", () => {
    expect(checkedClientOptions(SETTINGS, { requestHandler: HANDLER }).requestHandler).toBe(HANDLER);
  });

  it("returns a frozen object, but leaves the credentials copy writable for the SDK", () => {
    const checked = checkedClientOptions(SETTINGS, { credentials: TEST_CREDENTIALS, requestHandler: HANDLER });
    expect(Object.isFrozen(checked)).toBe(true);
    expect(Object.isFrozen(checked.credentials)).toBe(false);
  });

  it("checks the settings before the options", () => {
    expect(refusesField(() => checkedClientOptions(loose<MediaConfig>(null), loose<ClientOptions<unknown>>(null)), "cfg")).toBe(true);
  });

  it.each([null, "options", 3])("refuses %p as the options", (options) => {
    expect(refusesField(() => checkedClientOptions(SETTINGS, loose<ClientOptions<unknown>>(options)), "options")).toBe(true);
  });

  it.each([
    ["not an object", "key"],
    ["no secret", { accessKeyId: "TESTACCESSKEYID" }],
    ["an empty key id", { accessKeyId: "", secretAccessKey: "s" }],
    ["a secret that is not text", { accessKeyId: "TESTACCESSKEYID", secretAccessKey: 5 }],
    ["a session token that is not text", { ...TEST_CREDENTIALS, sessionToken: 5 }],
    ["an empty session token", { ...TEST_CREDENTIALS, sessionToken: "" }],
  ])("refuses credentials with %s", (_label, credentials) => {
    const options = loose<ClientOptions<unknown>>({ credentials });
    expect(refusesField(() => checkedClientOptions(SETTINGS, options), "credentials")).toBe(true);
  });

  it.each([["no handle method", { requestTimeout: 1000 }], ["not an object", "handler"], ["a handle that is not a function", { handle: 1 }]])(
    "refuses a requestHandler with %s",
    (_label, requestHandler) => {
      const options = loose<ClientOptions<unknown>>({ requestHandler });
      expect(refusesField(() => checkedClientOptions(SETTINGS, options), "requestHandler")).toBe(true);
    },
  );

  it("never puts a value in a message", () => {
    const secretAccessKey = "distinctive-secret-value";
    const messages = [
      messageOf(() => checkedClientOptions(loose<MediaConfig>({ region: "eu-distinctive-9" }), {})),
      messageOf(() => checkedClientOptions(SETTINGS, loose<ClientOptions<unknown>>({ credentials: { accessKeyId: "", secretAccessKey } }))),
    ];
    expect(messages.filter((message) => message === "no TypeError" || message.includes("distinctive"))).toEqual([]);
  });
});
