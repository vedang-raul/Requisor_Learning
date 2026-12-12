import { readFileSync } from "node:fs";
import { join } from "node:path";

// The five SDK packages share @smithy internals, so they move together at one
// exact, reviewed version (plan decision 3). A range would let a fresh, possibly
// hijacked publish in on the next install.
const SDK_PACKAGES = [
  "@aws-sdk/client-s3", "@aws-sdk/s3-request-presigner", "@aws-sdk/client-mediaconvert", "@aws-sdk/client-transcribe",
  "@aws-sdk/client-translate",
] as const;
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const ROOT = join(__dirname, "..", "..", "..");

type DependencyMap = Readonly<Record<string, string>>;
type Manifest = { readonly dependencies?: DependencyMap; readonly devDependencies?: DependencyMap };
type LockEntry = { readonly version?: string; readonly resolved?: string; readonly integrity?: string; readonly dev?: boolean };
type Lockfile = { readonly packages: Readonly<Record<string, LockEntry & Manifest>> };

const readJson = <T>(file: string): T => JSON.parse(readFileSync(join(ROOT, file), "utf8")) as T;

describe("AWS SDK dependencies of the media core", () => {
  const manifest = readJson<Manifest>("package.json");
  const pinned = (name: string): string | undefined => manifest.dependencies?.[name];

  it.each(SDK_PACKAGES)("lists %s under dependencies, not devDependencies", (name) => {
    expect(pinned(name)).toEqual(expect.any(String));
    expect(manifest.devDependencies?.[name]).toBeUndefined();
  });

  it("pins all five to one identical exact version, with no range", () => {
    const versions = SDK_PACKAGES.map(pinned);
    expect(versions[0]).toMatch(EXACT_VERSION);
    expect(versions).toEqual(SDK_PACKAGES.map(() => versions[0]));
  });

  it.each(SDK_PACKAGES)("records %s in the lockfile at the pinned version, without a registry URL", (name) => {
    const version = pinned(name);
    expect(version).toMatch(EXACT_VERSION);
    const lock = readJson<Lockfile>("package-lock.json");
    expect(lock.packages[""]?.dependencies?.[name]).toBe(version);
    const entry = lock.packages[`node_modules/${name}`];
    expect(entry).toMatchObject({ version, integrity: expect.stringMatching(/^sha512-/) });
    expect(entry?.dev).toBeUndefined();
    expect(entry?.resolved).toBeUndefined();
  });
});

// The lesson player's HLS library (plan task 4.1) falls under the same rule: one exact version,
// at least 14 days old when chosen. It ships to learners' browsers, so it is a runtime dependency.
const HLS = "hls.js";

describe("hls.js, the lesson player's HLS library", () => {
  const manifest = readJson<Manifest>("package.json");

  it("lists hls.js under dependencies at an exact version, not devDependencies", () => {
    expect(manifest.dependencies?.[HLS]).toMatch(EXACT_VERSION);
    expect(manifest.devDependencies?.[HLS]).toBeUndefined();
  });

  it("records hls.js in the lockfile at the pinned version, without a registry URL", () => {
    const version = manifest.dependencies?.[HLS];
    expect(version).toMatch(EXACT_VERSION);
    const lock = readJson<Lockfile>("package-lock.json");
    expect(lock.packages[""]?.dependencies?.[HLS]).toBe(version);
    const entry = lock.packages[`node_modules/${HLS}`];
    expect(entry).toMatchObject({ version, integrity: expect.stringMatching(/^sha512-/) });
    expect(entry?.dev).toBeUndefined();
    expect(entry?.resolved).toBeUndefined();
  });
});
