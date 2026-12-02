// The bodies of the parts and complete calls, and the part plan they are held to (build 2.5b; plan
// task 2.5; pre-flight C28). The body's shape is read before any statement; its reports and wanted
// part numbers are held to the upload's plan before any write, so a report that names a part the
// plan lacks, or a size other than the plan's, is a 400 rather than a stored row.
import type { AssetRow } from "@/lib/server/media/repository";
import { planOf, readStepBody, reportsOnPlan, uploadOf, wantedOnPlan, type StepKind } from "@/lib/server/media/upload-reports";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { ASSET } from "./fixtures/repository";

const MIB = 1024 * 1024;
const ROW: AssetRow = Object.freeze({
  id: ASSET, universityId: 11, ownerUserId: 7, kind: "video", status: "uploading", sourceKey: `dev-test/assets/${ASSET}/source.mp4`,
  container: "mp4", source: "file", fileName: "lecture.mp4", sourceBytes: 50 * MIB, durationMs: null, uploadId: "upload-0b9f6c1e",
  currentRenderId: null, createdAt: "2026-11-30T09:00:00.000Z", updatedAt: "2026-11-30T09:00:00.000Z", deletedAt: null,
});
/** 50 MiB in 16 MiB parts: three whole parts and a 2 MiB tail. */
const PLAN = planOf(TEST_MEDIA_CONFIG, ROW).plan;
const report = (partNumber: unknown, size: unknown = 16 * MIB, etag: unknown = `"etag-${String(partNumber)}"`) => ({ partNumber, etag, size });

describe("readStepBody", () => {
  it("reads the parts call's reports and wanted part numbers, as copies", () => {
    const reports = [report(1)];
    const want = [2, 3];
    const read = readStepBody({ reports, want }, "parts");
    expect(read).toEqual({ ok: true, body: { reports, want } });
    if (!read.ok) throw new Error("expected a body");
    expect([read.body.reports === reports, read.body.want === want, Object.isFrozen(read.body)]).toEqual([false, false, true]);
  });

  it("reads the complete call's reports, with nothing wanted", () => {
    expect(readStepBody({ reports: [] }, "complete")).toEqual({ ok: true, body: { reports: [], want: [] } });
  });

  it("takes up to 16 reports and 8 wanted part numbers", () => {
    const body = { reports: Array.from({ length: 16 }, (_, i) => report(i + 1)), want: [1, 2, 3, 4, 5, 6, 7, 8] };
    expect(readStepBody(body, "parts").ok).toBe(true);
  });

  it.each<readonly [string, unknown, StepKind, string]>([
    ["no object", null, "parts", "The request must be a JSON object."],
    ["a list", [], "complete", "The request must be a JSON object."],
    ["text", "reports", "parts", "The request must be a JSON object."],
    ["no want on a parts call", { reports: [] }, "parts", "The request must hold reports and want, and nothing else."],
    ["another field on a parts call", { reports: [], want: [], size: 1 }, "parts", "The request must hold reports and want, and nothing else."],
    ["want on a complete call", { reports: [], want: [] }, "complete", "The request must hold reports, and nothing else."],
    ["no reports on a complete call", {}, "complete", "The request must hold reports, and nothing else."],
    ["reports that are no list", { reports: { 0: report(1) } }, "complete", "reports must be a list of at most 16 part reports."],
    ["17 reports", { reports: Array.from({ length: 17 }, (_, i) => report(i + 1)) }, "complete", "reports must be a list of at most 16 part reports."],
    ["want that is no list", { reports: [], want: 3 }, "parts", "want must be a list of at most 8 part numbers."],
    ["9 wanted part numbers", { reports: [], want: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, "parts", "want must be a list of at most 8 part numbers."],
  ])("refuses %s", (_label, body, kind, error) => {
    expect(readStepBody(body, kind)).toEqual({ ok: false, error });
  });

  it("refuses an unknown call kind as a fault", () => {
    expect(isRefusalOf(thrownBy(() => readStepBody({ reports: [] }, loose<StepKind>("abort"))), "kind")).toBe(true);
  });
});

describe("reportsOnPlan", () => {
  it("keeps reports that match the plan, with their ETags bare", () => {
    const reports = [report(2), report(4, 2 * MIB, "etag-4")];
    expect(reportsOnPlan(reports, PLAN)).toEqual([{ partNumber: 2, etag: "etag-2", size: 16 * MIB }, { partNumber: 4, etag: "etag-4", size: 2 * MIB }]);
  });

  it("keeps an empty list", () => {
    expect(reportsOnPlan([], PLAN)).toEqual([]);
  });

  it.each<readonly [string, unknown]>([
    ["a part past the plan", report(5)],
    ["part 0", report(0)],
    ["a part number that isn't whole", report(1.5)],
    ["a part number as text", report("1")],
    ["a tail with a whole part's size", report(4, 16 * MIB)],
    ["a whole part with the tail's size", report(1, 2 * MIB)],
    ["a size as text", report(1, String(16 * MIB))],
    ["an empty ETag", report(1, 16 * MIB, "")],
    ["an ETag that is only a quote", report(1, 16 * MIB, '"')],
    ["an ETag with a quote inside", report(1, 16 * MIB, 'a"b')],
    ["an ETag that isn't text", report(1, 16 * MIB, 5)],
    ["no object", null],
    ["a list", [1, "etag-1", 16 * MIB]],
    ["a report with another field", { ...report(1), extra: true }],
    ["a report with no size", { partNumber: 1, etag: "etag-1" }],
  ])("refuses the whole list for %s", (_label, bad) => {
    expect(reportsOnPlan([report(2), bad], PLAN)).toBeNull();
  });

  it("refuses a part reported twice", () => {
    expect(reportsOnPlan([report(1), report(1, 16 * MIB, "other")], PLAN)).toBeNull();
  });

  it("refuses reports or a plan that are no lists, as a fault", () => {
    expect(isRefusalOf(thrownBy(() => reportsOnPlan(loose("x"), PLAN)), "reports")).toBe(true);
    expect(isRefusalOf(thrownBy(() => reportsOnPlan([], loose(null))), "plan")).toBe(true);
  });
});

describe("wantedOnPlan", () => {
  it("gives the plan's entry for each wanted part, in the order asked", () => {
    expect(wantedOnPlan([4, 1], PLAN)).toEqual([{ partNumber: 4, size: 2 * MIB }, { partNumber: 1, size: 16 * MIB }]);
  });

  it("gives nothing for nothing wanted", () => {
    expect(wantedOnPlan([], PLAN)).toEqual([]);
  });

  it.each<readonly [string, readonly unknown[]]>([
    ["a part past the plan", [5]],
    ["part 0", [0]],
    ["a part number that isn't whole", [2.5]],
    ["a part number as text", ["2"]],
    ["a part asked for twice", [2, 2]],
  ])("refuses %s", (_label, want) => {
    expect(wantedOnPlan(want, PLAN)).toBeNull();
  });

  it("refuses wanted numbers or a plan that are no lists, as a fault", () => {
    expect(isRefusalOf(thrownBy(() => wantedOnPlan(loose(3), PLAN)), "want")).toBe(true);
    expect(isRefusalOf(thrownBy(() => wantedOnPlan([], loose({}))), "plan")).toBe(true);
  });
});

describe("planOf", () => {
  it("cuts the declared size into the source's parts", () => {
    const { rules, plan, sizeBytes } = planOf(TEST_MEDIA_CONFIG, ROW);
    expect([rules.partSize, sizeBytes]).toEqual([16 * MIB, 50 * MIB]);
    expect(plan.map((part) => part.size)).toEqual([16 * MIB, 16 * MIB, 16 * MIB, 2 * MIB]);
  });

  it("uses 8 MiB parts for a recording", () => {
    const { rules, plan } = planOf(TEST_MEDIA_CONFIG, { ...ROW, source: "recording", sourceBytes: 20 * MIB });
    expect([rules.partSize, plan.length]).toEqual([8 * MIB, 3]);
  });

  it("throws when the upload has no declared size, which every upload has", () => {
    const error = thrownBy(() => planOf(TEST_MEDIA_CONFIG, { ...ROW, sourceBytes: null }));
    expect([error instanceof TypeError, (error as Error).message]).toEqual([false, "the upload has no declared size"]);
  });

  it("refuses an asset that is no row", () => {
    expect(isRefusalOf(thrownBy(() => planOf(TEST_MEDIA_CONFIG, loose<AssetRow>(null))), "asset")).toBe(true);
  });
});

describe("uploadOf", () => {
  it("gives the upload's key and S3 upload id", () => {
    expect(uploadOf(ROW)).toEqual({ key: ROW.sourceKey, uploadId: "upload-0b9f6c1e" });
  });

  it("throws when the upload has no upload id, which every open upload has", () => {
    const error = thrownBy(() => uploadOf({ ...ROW, uploadId: null }));
    expect([error instanceof TypeError, (error as Error).message]).toEqual([false, "the upload has no upload id"]);
  });

  it("refuses an asset that is no row", () => {
    expect(isRefusalOf(thrownBy(() => uploadOf(loose<AssetRow>("x"))), "asset")).toBe(true);
  });
});
