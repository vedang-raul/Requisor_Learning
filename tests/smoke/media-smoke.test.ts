import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { newContentKey } from "@/lib/media/content-keys";
import { createMediaConvertClient } from "@/lib/media/jobs";
import { createS3Client } from "@/lib/media/s3-client";
import { smokeConfig, smokeCredentials, smokeGate, smokeSettings } from "./smoke-env";
import { runMediaSmoke, type SmokeFile } from "./smoke-flow";
import { captureTarget } from "./smoke-outputs";
import { describeError, type Reporter, runStep, SmokeFailure } from "./smoke-report";

// The smoke run (plan task 1.13): one real upload, transcode and playback check in the dev AWS
// account. Each run costs money and needs the product owner's OK, so it starts only with
// MEDIA_SMOKE=1 and MEDIA_SMOKE_FILE in the shell, through npm run test:media-smoke; the root
// Jest config never matches this folder. The steps are in smoke-flow.ts, tested offline in
// tests/unit/media. It prints only step names, timings, ids and pass or fail.
//
// MEDIA_SMOKE_FILE must be over 16 MiB, so the upload takes more than two 8 MiB parts, and
// under 5 minutes long, so step 4 checks a clip end past a shorter input: a 70-second clip at
// about 2 Mbps or more. The shell must not set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
// AWS_SESSION_TOKEN or AWS_PROFILE: the run signs only with the key in the env file. When
// step 4 ends in ERROR, the job's message is in the MediaConvert console, under the job id the
// run logs. Step 5 saves the render's ids and raw playlists into
// tests/unit/media/fixtures/playlists/captured/<render id>/, which git ignores.

const gate = smokeGate(process.env);
// Read inside the test only, through smokeSettings, which checks the gate before it reads.
const ENV_FILE = join(__dirname, "..", "..", ".env.local");
// The job may take up to 15 minutes; the upload and the checks take a few more.
const RUN_LIMIT_MS = 60 * 60_000;
// Step 5's captures, one folder per render, for the swap that replaces the synthetic playlists.
const CAPTURED = join(__dirname, "..", "unit", "media", "fixtures", "playlists", "captured");

type OpenVideo = { readonly file: SmokeFile; readonly close: () => Promise<void> };

function reporter(): Reporter {
  return Object.freeze({
    log: (line: string): void => {
      process.stdout.write(`[media-smoke] ${line}\n`);
    },
    now: () => Date.now(),
  });
}

// Reads a slice at a time, so a large video never sits in memory whole. A short read means
// the file shrank during the run, which the run reports.
async function openVideo(path: string): Promise<OpenVideo> {
  const handle = await open(path, "r");
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new SmokeFailure("MEDIA_SMOKE_FILE must be a file");
    const read = async (offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> => {
      const bytes = new Uint8Array(length);
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await handle.read(bytes, filled, length - filled, offset + filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      return filled === length ? bytes : bytes.slice(0, filled);
    };
    const file: SmokeFile = Object.freeze({ name: basename(path), size: stats.size, read });
    return Object.freeze({ file, close: () => handle.close() });
  } catch (error) {
    await handle.close();
    throw error;
  }
}

// The run's one write. captureTarget keeps each file in its render's own folder, and the wx flag
// refuses a file that is already there, so an earlier capture is never written over.
function saveCapture(renderId: string, name: string, text: string): void {
  const target = captureTarget(CAPTURED, renderId, name);
  mkdirSync(target.folder, { recursive: true });
  writeFileSync(target.file, text, { flag: "wx" });
}

async function smokeRun(path: string): Promise<void> {
  const report = reporter();
  const { cfg, credentials } = await runStep(report, "settings", async () => {
    const env = smokeSettings(process.env, () => readFileSync(ENV_FILE, "utf8"));
    return { cfg: smokeConfig(env), credentials: smokeCredentials(env) };
  });
  const video = await runStep(report, "open the test video", () => openVideo(path));
  const s3 = createS3Client(cfg, { credentials });
  const mc = createMediaConvertClient(cfg, { credentials });
  try {
    const result = await runMediaSmoke({
      ...report,
      cfg,
      s3,
      mc,
      fetch: (url, init) => fetch(url, init),
      file: video.file,
      newId: () => randomUUID(),
      newKey: () => newContentKey(),
      sleep: (ms) => delay(ms),
      saveCapture,
    });
    expect(result.failed).toEqual([]);
  } finally {
    s3.destroy();
    mc.destroy();
    await video.close().catch((error: unknown) => report.log(`cleanup: could not close the test video: ${describeError(error)}`));
  }
}

(gate.on ? it : it.skip)("uploads, transcodes and plays back one test video in the dev AWS account", () => smokeRun(gate.on ? gate.file : ""), RUN_LIMIT_MS);
