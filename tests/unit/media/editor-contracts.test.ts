// The together check's two contract tests for the lesson video editor (plan task E2f-2, items 27,
// 39, 70 and 97). One: the editor's session route (E2b), read by the editor's own call, opens the
// edit E2c builds, and the frame and the body read it as the live version. E2b's own file already
// pins readEditorSession on the route's answer (editor-session-route.test.ts); this one carries that
// answer on through openEdit, editorFrame and editBody. Two: every body the editor can send, built
// by E2c's code from an edit, is one the renders route (E1, E2a) takes and stores as it is, never a
// 400 or a 413: an edit, Go back, an original longer than the cap and more than 100 parts. Both pass
// on the code as it is, since E2a, E2b and E2c are in: they pin that the parts still meet.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import { parseWrapSecrets, wrapContentKey } from "@/lib/media/content-keys";
import { editBody, wholeBody, type EditBody } from "@/lib/media/edit-request";
import { requestRender, type RenderOutcome } from "@/lib/media/render-request";
import type { MediaConfig } from "@/lib/media/types";
import { requestEditorSession, type EditorSession } from "@/lib/player/editor-session";
import { cutMarked, keptOf, markEnd, markStart, openEdit, setTrimEnd, setTrimStart, type Edit } from "@/lib/video/edit-cuts";
import { editorFrame } from "@/lib/video/editor-frame";
import { getServerSession } from "next-auth/next";
import { GET } from "@/app/api/media/assets/[assetId]/editor/route";
import { POST } from "@/app/api/media/assets/[assetId]/renders/route";
import { owner } from "./fixtures/authorization";
import { COPY_MS, KEPT, NEVER_EDITED, answerEditorPool } from "./fixtures/editor";
import { ASSET_ID } from "./fixtures/hls-playlists";
import { CONTENT_KEY, captureConsole, currentSettings, getRequest, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, RENDER, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CapturingHandler } from "./fixtures/s3";
import { TEST_WRAP_SECRET, restoreSettingsVariables } from "./fixtures/settings";
import { JOB_CREATED } from "./fixtures/upload-replies";
import { renderState, type RenderState } from "./fixtures/upload-renders";
import { assetState, liveFor, paramsOf, rendersRequest, startState, useWorld, type World } from "./fixtures/upload-routes";

// renders-edit-flow.test.ts's rule 16: the real clients, with made-up credentials and a capturing
// handler, so nothing can reach AWS and any request that tried would be recorded.
const mockClientOptions: { current: { credentials?: StaticCredentials; requestHandler?: CapturingHandler["handler"] } } = { current: {} };
jest.mock("@/lib/media/s3-client", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/s3-client")>("@/lib/media/s3-client");
  return { ...actual, createS3Client: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createS3Client(cfg, mockClientOptions.current)) };
});
jest.mock("@/lib/media/jobs", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/jobs")>("@/lib/media/jobs");
  return {
    ...actual,
    createMediaConvertClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createMediaConvertClient(cfg, mockClientOptions.current)),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
captureConsole();

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
});

afterEach(() => jest.restoreAllMocks());

const DAY_MS = 24 * 60 * 60 * 1000;
const STARTED: RenderOutcome = { kind: "started" };
const PATH = `/api/media/assets/${ASSET}/renders/`;

/** The editor's session as its own call reads it from the route. */
async function sessionOf(): Promise<EditorSession> {
  const result = await requestEditorSession(ASSET_ID, new AbortController().signal, async (url) =>
    GET(getRequest(url), { params: Promise.resolve({ assetId: ASSET_ID }) }));
  if (result.kind !== "ok") throw new Error(`the editor's call read ${result.kind}`);
  return result.session;
}

/** The edit's body, as Make the new version builds it. */
const bodyOf = (edit: Edit): EditBody | null => editBody(keptOf(edit), edit.originalMs, edit.capSeconds);

describe("the editor's session route opens the edit the editor builds (E2b and E2c)", () => {
  it("opens an edited video as its live version: Make is off, Go back is on, and the body is the stored parts", async () => {
    answerEditorPool();
    const session = await sessionOf();
    expect([session.originalMs, session.kept]).toEqual([COPY_MS, KEPT]);
    const edit = openEdit(session, currentSettings().media.maxDurationSeconds);
    const frame = editorFrame(edit, [], 0);
    expect([frame.canMake, frame.canGoBack, frame.keepsAnything, frame.rows.map((row) => row.link)]).toEqual([false, true, true, ["bringBack"]]);
    expect(bodyOf(edit)).toEqual({ kept: KEPT });
  });

  it("opens a video never edited whole: both buttons off, and the body is the whole original's", async () => {
    answerEditorPool(NEVER_EDITED);
    const session = await sessionOf();
    const cap = currentSettings().media.maxDurationSeconds;
    const edit = openEdit(session, cap);
    const frame = editorFrame(edit, [], 0);
    expect([session.kept, frame.canMake, frame.canGoBack, frame.rows]).toEqual([null, false, false, []]);
    expect(bodyOf(edit)).toEqual(wholeBody(COPY_MS, cap));
    expect(wholeBody(COPY_MS, cap)).toEqual({ kept: [{ startMs: 0, endMs: COPY_MS }] });
  });
});

// The asset's first transcode: complete, made two days ago, the given length.
const WRAPPED = wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_WRAP_SECRET), RENDER);
const firstRender = (durationMs: number): RenderState =>
  renderState(RENDER, ASSET, WRAPPED, { status: "complete", jobId: "1671476818694-first1", durationMs, ageMs: 2 * DAY_MS });

/** A fresh world: the lesson's live video, ready on a first transcode of the given length, and CreateJob answering. */
function liveVideo(durationMs: number): World {
  const world = useWorld(startState({
    assets: [assetState(ASSET, "ready", { uploadId: null, currentRenderId: RENDER })], links: [liveFor(ASSET)], renders: [firstRender(durationMs)],
  }));
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: world.s3(JOB_CREATED).handler };
  return world;
}

/** The body sent as the uploads provider sends it, through requestRender, to the route itself. */
const sent = (body: EditBody): Promise<RenderOutcome> =>
  requestRender(PATH, body, new AbortController().signal, async (_url, init) => POST(rendersRequest(ASSET, String(init.body)), paramsOf(ASSET)));
const madeOf = (world: World): RenderState => world.state().renders[world.state().renders.length - 1];

/** A video never edited of this length, opened at the test settings' cap. */
const opened = (originalMs: number): Edit => openEdit({ originalMs, kept: null }, currentSettings().media.maxDurationSeconds);
const cutOut = (edit: Edit, start: number, end: number): Edit => cutMarked(markEnd(markStart(edit, start), end));
/** 121 kept parts of 3.5 s, 1 s apart: only a damaged row holds more than 100, and the editor still opens it. */
const DAMAGED_ROW = Array.from({ length: 121 }, (_, index) => ({ startMs: index * 4500, endMs: index * 4500 + 3500 }));

describe("every body the editor builds is one the renders route takes (E2c and E1, E2a)", () => {
  it.each<readonly [label: string, originalMs: number, build: () => EditBody | null, parts: number]>([
    ["a trim and a cut of a 10-minute video", 600_000, () => bodyOf(cutOut(setTrimEnd(setTrimStart(opened(600_000), 5), 590), 100, 160)), 2],
    ["Go back to the original", 600_000, () => wholeBody(600_000, currentSettings().media.maxDurationSeconds), 1],
    ["an original longer than the cap, kept whole", 2_400_000, () => bodyOf(opened(2_400_000)), 1],
    ["Go back on an original longer than the cap", 2_400_000, () => wholeBody(2_400_000, currentSettings().media.maxDurationSeconds), 1],
    // A live row of 121 parts, more than a version can have, opens as 120 earlier cuts, and the body holds the parts to 100.
    ["a damaged live row of 121 parts", 600_000, () => bodyOf(openEdit({ originalMs: 600_000, kept: DAMAGED_ROW }, currentSettings().media.maxDurationSeconds)), 100],
  ])("%s", async (_label, originalMs, build, parts) => {
    expect(currentSettings().media.maxDurationSeconds).toBe(1800);
    const world = liveVideo(originalMs);
    const body = build();
    if (body === null) throw new Error("the editor built no body");
    expect(body.kept.length).toBe(parts);
    expect(body.kept[body.kept.length - 1].endMs).toBeLessThanOrEqual(Math.min(originalMs, 1_800_000));
    expect(await sent(body)).toEqual(STARTED);
    // The route stores the parts normalized; the editor's are already, so they are stored as sent.
    const made = madeOf(world);
    expect([made.kind, made.edit]).toEqual(["edit", body]);
  });
});
