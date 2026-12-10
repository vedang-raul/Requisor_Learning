// What the tutor's Captions area shows for a state (captions-area-view.ts, split from captions-area.ts's rules in
// 5.3d-f). core-boundary.test.ts asks each captions module for a test file at its own path that loads it. The view's
// cases stay beside the rules that bring each state, in captions-area.test.ts, captions-area-cards.test.ts and
// captions-area-auto.test.ts, so this file pins two ends only: nothing before a read, and C3's list after one. It also
// reads the two files for what the split promised: the rules' file never loads the view or passes it on. That the view's
// file is plain ASCII is caption-name.test.ts's check, one of the six captions modules it names.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyCaptionsArea, stepCaptionsArea, type AreaRead, type CaptionRow } from "@/lib/captions/captions-area";
import { captionsAreaView } from "@/lib/captions/captions-area-view";

const CAPTIONS = join(__dirname, "..", "..", "..", "src", "lib", "captions");
const source = (name: string): string => readFileSync(join(CAPTIONS, name), "utf8");
/** Every module path a file loads or passes on: an import or export from, a bare import, an import() or a require(). */
const modulesIn = (text: string): readonly string[] =>
  Array.from(text.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\(\s*)["'`]([^"'`\n]+)["'`]/g), (found) => found[1]);

/** A local time: 2 pm on 8 Dec 2026. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ENGLISH: CaptionRow = { language: "en", label: "English", cueCount: 812, updatedAt: new Date(T).toISOString(), source: "upload" };
const READ: AreaRead = {
  assetId: "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a", captions: [ENGLISH], canChangeCaptions: true, autoCaptions: null, captionLengthMs: 2_538_347,
  durationMs: 2_538_347, versionBeingMade: false, sentAt: T,
};

describe("the Captions area's view", () => {
  it("shows nothing before any read", () => {
    expect(captionsAreaView(emptyCaptionsArea(), T)).toEqual({ kind: "none" });
  });

  it("shows C3's list, in the approved mock's words, for a read the rules took", () => {
    const { state } = stepCaptionsArea(emptyCaptionsArea(), { type: "read", read: READ });
    expect(captionsAreaView(state, T + 20_000)).toEqual({
      kind: "list", notice: null, auto: null,
      rows: [{
        language: "en", name: "English", count: "812 captions", updated: "Updated just now", chip: null, nudge: null,
        labels: { edit: "Edit the English captions", replace: "Replace the English captions", remove: "Remove the English captions" },
        edit: { label: "Edit", name: "Edit the English captions" },
        question: {
          title: "Remove the English captions?", message: "Learners who open the lesson from now on won't see them. To bring them back, upload the file again.",
          confirm: "Remove captions", cancel: "Keep the captions", danger: true,
        },
      }],
      canAdd: true, countLine: "1 of 10 languages", belongs: "Captions belong to this video. If you replace the video, the new one starts with no captions.",
      busy: false,
    });
  });
});

describe("the split from the rules' file", () => {
  it("the view loads the rules' file, which never loads the view or passes it on, so the two make no cycle", () => {
    expect(modulesIn(source("captions-area-view.ts"))).toContain("@/lib/captions/captions-area");
    expect(modulesIn(source("captions-area.ts")).filter((path) => /(?:^|\/)captions-area-view(?:\.ts)?$/.test(path))).toEqual([]);
  });

});
