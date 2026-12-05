// The server's signal that lecture video is on, for the tutor pages (plan task 3.2b1, decision 11):
// the two caps from the media settings, frozen and alone, or null. Null when the pipeline is off,
// and null when getMediaSettings refuses it with a MediaConfigError, as csp-hosts.ts treats a refusal:
// in production since task S2, until L11, and for bad settings. So a production build hides lecture
// video instead of breaking the tutor pages. The routes already log a refusal, so the signal logs
// nothing; anything else is a fault and is thrown on.
import { MediaConfigError } from "@/lib/media/config";
import type { MediaEnv } from "@/lib/media/types";
import { lectureVideoLimits } from "@/lib/server/media/lecture-video";
import { getMediaSettings, resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { loose, thrownBy } from "./fixtures/errors";
import { isolateAwsEnvironment } from "./fixtures/s3";
import { restoreSettingsVariables, TEST_SETTINGS_ENV, useSettingsInProcessEnv } from "./fixtures/settings";

isolateAwsEnvironment();
restoreSettingsVariables();
beforeEach(() => resetMediaSettingsForTests());
afterAll(() => resetMediaSettingsForTests());

const withEnv = (changes: MediaEnv): MediaEnv => ({ ...TEST_SETTINGS_ENV, ...changes });
const CONSOLE_METHODS = ["debug", "error", "info", "log", "warn"] as const;

describe("the tutor pages' lecture video signal", () => {
  it("is off unless MEDIA_PIPELINE is exactly on", () => {
    for (const value of [undefined, "", "off", "ON", " on", "on ", "true", "1"]) {
      expect(lectureVideoLimits(withEnv({ MEDIA_PIPELINE: value }))).toBeNull();
    }
    expect(lectureVideoLimits({})).toBeNull();
    // By default it reads process.env, as the routes do.
    delete process.env.MEDIA_PIPELINE;
    expect(lectureVideoLimits()).toBeNull();
    useSettingsInProcessEnv();
    expect(lectureVideoLimits()).toEqual({ maxUploadBytes: 17_179_869_184, maxDurationSeconds: 1800 });
  });

  it("gives the two caps alone, frozen, when lecture video is on", () => {
    const limits = lectureVideoLimits(TEST_SETTINGS_ENV);
    expect(limits).toStrictEqual({ maxUploadBytes: 17_179_869_184, maxDurationSeconds: 1800 });
    expect(Object.isFrozen(limits)).toBe(true);
    // The caps follow the settings: here the lowest upload cap and the highest duration cap.
    resetMediaSettingsForTests();
    expect(lectureVideoLimits(withEnv({ MEDIA_MAX_UPLOAD_BYTES: "5242880", MEDIA_MAX_DURATION_SECONDS: "14400" })))
      .toStrictEqual({ maxUploadBytes: 5_242_880, maxDurationSeconds: 14_400 });
  });

  it("is off in production and with refused settings, and logs nothing", () => {
    const spies = CONSOLE_METHODS.map((method) => jest.spyOn(console, method).mockImplementation(() => undefined));
    try {
      const refused: readonly MediaEnv[] = [
        withEnv({ NODE_ENV: "production" }),
        withEnv({ MEDIA_MAX_UPLOAD_BYTES: "1" }),
        { MEDIA_PIPELINE: "on" },
      ];
      for (const env of refused) {
        // Each is a refusal getMediaSettings throws, which the signal turns into off.
        expect(thrownBy(() => getMediaSettings(env))).toBeInstanceOf(MediaConfigError);
        expect(lectureVideoLimits(env)).toBeNull();
      }
      expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([]);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it("throws anything that isn't a settings refusal", () => {
    // getMediaSettings refuses an env that isn't an object with a TypeError, a fault rather than a setting.
    for (const env of [null, "on", 7]) {
      const thrown = thrownBy(() => lectureVideoLimits(loose<MediaEnv>(env)));
      expect(thrown).toBeInstanceOf(TypeError);
      expect(thrown).not.toBeInstanceOf(MediaConfigError);
    }
  });
});
