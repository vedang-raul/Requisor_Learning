// The tutor's edit in the lesson player's state machine (plan task E1, decision 24). An edit makes
// a new render of the same video, so the session route's answer keeps its version and changes its
// edit. The player then carries on where the video stood, in full screen if it was, and shows the
// mock's P6 b note, "The tutor edited this video, so some parts may have moved.", until Dismiss or
// a new video. A file of its own, since player-state.test.ts is near its 800-line cap; each state
// is reached by running real actions through the reducer, with player-state-fixtures.ts's builders.
// Each test checks the edit note itself before anything else: a check that no note shows would
// pass just as well on a reducer that had no edit note at all. The last two are from the task's
// review (T1 and R1): Try again's answer, and the note under an error.
import { initialPlayerState, playerReducer, viewOf, type PlayerState } from "@/lib/player/player-state";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import { renewalClock, type ClockReading } from "@/lib/player/renewal";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";
import {
  CARRIED_AT, DUE, EDIT, NEW_EDIT, NEW_VERSION, OPENED, RENEWED_SRC, SECOND, SERVER_NOW, VERSION, after, answer, ok, okAt, refusal,
  refusedOnce, renewing, report, run, session, tick, watching,
} from "./fixtures/player-state-fixtures";

// The renewal out as request 2 came back with the same video under another edit: the tutor's edit went live.
const edited = (): PlayerState => playerReducer(renewing(), answer(2, okAt(DUE, { edit: NEW_EDIT }), DUE));
// A link refused at 12 s after that: a new session is out as request 3, and the session holds the new edit.
const editedOut = (): PlayerState => run(edited(), report(refusal(12), DUE));

describe("the player's state machine", () => {
  describe("a tutor's edit", () => {
    it("a new edit carries on where the video stood and shows the edit note", () => {
      // A renewal while playing, and the one new session a refused link asked for, with D4's budget
      // spent at 12 s. The edit is the same video, so it gives back neither the budget nor the place.
      const cases: ReadonlyArray<readonly [before: PlayerState, at: ClockReading, budget: Partial<PlayerState>]> = [
        [renewing(), DUE, { refusedSinceProgress: false, lastRefusedAt: null }],
        [refusedOnce(), CARRIED_AT, { refusedSinceProgress: true, lastRefusedAt: 12 }],
      ];
      for (const [before, at, budget] of cases) {
        const answered = session({ src: RENEWED_SRC, edit: NEW_EDIT, issued: at.wall });
        const carried = playerReducer(before, answer(2, ok(answered, at.wall), at));
        // Nothing else changes: the phase, playing, full screen, the mount and the replacement's note stay.
        expect(carried).toEqual({
          ...before,
          session: answered,
          clock: renewalClock(answered.expiresAt, at.wall, at),
          playback: { src: RENEWED_SRC, resume: "carry" },
          request: null,
          halted: false,
          editedNote: true,
        });
        expect(carried).toMatchObject({ phase: "watching", playing: true, fullscreenExits: 0, mountKey: 0, updatedNote: false, ...budget });
        expect(viewOf(carried).note).toBe(PLAYER_WORDS.videoEdited);
      }
    });

    it("a renewal with the same edit keeps an edit note that is showing; a fresh state shows none", () => {
      const shown = edited();
      expect(shown.editedNote).toBe(true);
      // The edited video's own renewal falls due 540 s on, and its answer carries the same edit.
      const dueAgain = after(540 * SECOND, DUE);
      const out = playerReducer(shown, tick(dueAgain));
      expect(out.request).toEqual({ id: 3, reason: "renew" });
      const renewed = playerReducer(out, answer(3, okAt(dueAgain, { src: RENEWED_SRC, edit: NEW_EDIT }), dueAgain));
      expect(renewed).toMatchObject({ editedNote: true, request: null, playback: { src: RENEWED_SRC, resume: "carry" } });
      expect(viewOf(renewed).note).toBe(PLAYER_WORDS.videoEdited);
      // With no edit note up, a renewal that brings the session's own edit shows none.
      const plain = playerReducer(renewing(), answer(2, okAt(DUE, { src: RENEWED_SRC }), DUE));
      expect(plain.editedNote).toBe(false);
      expect(viewOf(plain).note).toBeNull();
    });

    it("a new version starts over, shows the replacement's note, and sets editedNote false", () => {
      const out = editedOut();
      expect(out).toMatchObject({ editedNote: true, request: { id: 3, reason: "refused" }, session: { version: VERSION, edit: NEW_EDIT } });
      // A real replacement: another video, and so another render. Both its version and its edit
      // differ from the session's, and the version is weighed first, so it never reads as an edit.
      const at = after(SECOND, DUE);
      const replacement = session({ src: RENEWED_SRC, version: NEW_VERSION, edit: EDIT, issued: at.wall });
      const replaced = playerReducer(out, answer(3, ok(replacement, at.wall), at));
      expect(replaced).toEqual({
        ...out,
        phase: "opening",
        session: replacement,
        clock: renewalClock(replacement.expiresAt, at.wall, at),
        playback: { src: RENEWED_SRC, resume: "start" },
        request: null,
        playing: false,
        lastRefusedAt: null,
        updatedNote: true,
        editedNote: false,
        fullscreenExits: 1,
      });
      expect(viewOf(replaced).note).toBe(PLAYER_WORDS.videoUpdated);
    });

    it("Dismiss hides the edit note", () => {
      const shown = edited();
      expect(viewOf(shown).note).toBe(PLAYER_WORDS.videoEdited);
      const dismissed = playerReducer(shown, { type: "dismiss" });
      expect(dismissed).toEqual({ ...shown, editedNote: false });
      expect(viewOf(dismissed).note).toBeNull();
      // With nothing left to hide, the very same state comes back, so React skips the render.
      expect(playerReducer(dismissed, { type: "dismiss" })).toBe(dismissed);
    });

    it("the edit note shows over a replacement's note that is still up, and Dismiss hides both", () => {
      // The renewal brought a new video, whose note shows. Its playlist was then refused while it
      // opened, so a session is out as request 3 when the tutor's edit of that video goes live.
      const replaced = run(renewing(), answer(2, okAt(DUE, { version: NEW_VERSION }), DUE), report(refusal(null), DUE));
      expect(replaced).toMatchObject({ updatedNote: true, editedNote: false, request: { id: 3, reason: "refused" } });
      expect(viewOf(replaced).note).toBe(PLAYER_WORDS.videoUpdated);
      const at = after(SECOND, DUE);
      const both = playerReducer(replaced, answer(3, okAt(at, { version: NEW_VERSION, edit: NEW_EDIT }), at));
      // The replacement's note stays up underneath, and the page isn't taken out of full screen again.
      expect(both).toMatchObject({ phase: "opening", updatedNote: true, editedNote: true, fullscreenExits: 1 });
      // One note at a time, and the edit is the newer news.
      expect(viewOf(both).note).toBe(PLAYER_WORDS.videoEdited);
      const dismissed = playerReducer(both, { type: "dismiss" });
      expect(dismissed).toEqual({ ...both, updatedNote: false, editedNote: false });
      expect(viewOf(dismissed).note).toBeNull();
    });

    it("the first session's editedNote is false", () => {
      // Whatever its edit: there is no earlier session for it to differ from.
      for (const edit of [EDIT, NEW_EDIT]) {
        const first = session({ edit });
        const answered = playerReducer(initialPlayerState(), answer(1, ok(first, SERVER_NOW), OPENED));
        expect(answered).toEqual({
          ...initialPlayerState(),
          session: first,
          clock: renewalClock(first.expiresAt, SERVER_NOW, OPENED),
          playback: { src: PLAYLIST_SRC, resume: "start" },
          request: null,
          editedNote: false,
        });
        expect(answered.session?.edit).toBe(edit);
        expect(viewOf(answered).note).toBeNull();
      }
    });

    it("Try again's session shows the edit note when its edit is new, and none when it is the same", () => {
      // The learner was under an error when the tutor's edit went live. Try again's request is out
      // as request 2, and nothing plays, since the error stopped hls.js.
      const retried = run(watching(), report(refusal(12, 401)), { type: "retry" });
      expect(retried).toMatchObject({ phase: "opening", playback: null, request: { id: 2, reason: "retry" }, editedNote: false });
      const at = after(SECOND);
      const answered = session({ src: RENEWED_SRC, edit: NEW_EDIT, issued: at.wall });
      const carried = playerReducer(retried, answer(2, ok(answered, at.wall), at));
      // The same video, so it carries on as after any other request, and the note comes up all the same.
      expect(carried).toEqual({
        ...retried,
        session: answered,
        clock: renewalClock(answered.expiresAt, at.wall, at),
        playback: { src: RENEWED_SRC, resume: "carry" },
        request: null,
        editedNote: true,
      });
      expect(viewOf(carried).note).toBe(PLAYER_WORDS.videoEdited);
      // The same video under the same edit: nothing was edited, so no note comes up.
      const same = playerReducer(retried, answer(2, okAt(at, { src: RENEWED_SRC }), at));
      expect(same).toMatchObject({ playback: { src: RENEWED_SRC, resume: "carry" }, editedNote: false });
      expect(viewOf(same).note).toBeNull();
    });

    it("the edit note stays under an error and through Try again, until a new version shows its own", () => {
      // P4 covers the frame, and the note sits under it: it is the learner's only word of the edit.
      const failed = run(edited(), report({ kind: "unsupported" }, DUE));
      expect([failed.phase, failed.editedNote, viewOf(failed).note]).toEqual(["error", true, PLAYER_WORDS.videoEdited]);
      const retried = playerReducer(failed, { type: "retry" });
      expect(retried).toMatchObject({ phase: "opening", playback: null, request: { id: 3, reason: "retry" }, editedNote: true });
      expect(viewOf(retried).note).toBe(PLAYER_WORDS.videoEdited);
      // Try again finds the video replaced: it starts over under the replacement's note, as after any other request.
      const at = after(SECOND, DUE);
      const replaced = playerReducer(retried, answer(3, okAt(at, { src: RENEWED_SRC, version: NEW_VERSION }), at));
      expect(replaced).toMatchObject({
        phase: "opening", playback: { src: RENEWED_SRC, resume: "start" }, updatedNote: true, editedNote: false, fullscreenExits: 1,
      });
      expect(viewOf(replaced).note).toBe(PLAYER_WORDS.videoUpdated);
    });
  });
});
