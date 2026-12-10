// What the lesson player shows for each state of its state machine (plan task 4.2.12, decisions
// D5, D7 and D9): viewOf, which turns the state into what the container renders. Each state is
// reached by running real actions through the reducer, with the fixtures' frozen readings. Task
// 4.2.10b moved these tests here whole from player-state.test.ts, under the same describe names, so
// each test keeps its name, and that file stays under 800 lines. It then gave every loading render
// one look, so the loading view no longer carries dim, which a new type test pins. It also renamed
// the first test, whose look no longer depends on the poster: "dimmed over a known poster" became
// "the same look with or without a poster". Task 5.1d added the caption tracks the view hands on.
// Task 4.R-F put the render's edit in the poster's ?v=, in place of the version.
import { posterUrl } from "@/lib/player/page-actions";
import type { PlayerError } from "@/lib/player/playback-errors";
import { initialPlayerState, playerReducer, viewOf, type OverlayView } from "@/lib/player/player-state";
import {
  CAPTIONS, DUE, EDIT, NEW_EDIT, NEW_VERSION, OPENED, POSTER, SERVER_NOW, answer, idle, ok, okAt, refused, renewing, report, run, session, watching,
} from "./fixtures/player-state-fixtures";

describe("the player's state machine", () => {
  describe("viewOf", () => {
    it("shows loading in opening, starting and rereading, the same look with or without a poster", () => {
      const opening = viewOf(initialPlayerState());
      expect(opening).toEqual({
        overlay: { kind: "loading", slow: false },
        videoHidden: false,
        showPlayer: false,
        poster: undefined,
        captions: [],
        note: null,
        retryReloads: false,
      });
      const answered = playerReducer(initialPlayerState(), answer(1, okAt(OPENED)));
      expect(viewOf(answered).overlay).toEqual({ kind: "loading", slow: false });
      expect(viewOf(run(idle(), report({ kind: "play" }))).overlay).toEqual({ kind: "loading", slow: false });
      // The frame under the words is unknown, a poster, black or a paused frame, so a render with no
      // poster gets the very look a render with one gets (task 4.2.10b).
      const noPoster = run(initialPlayerState(), answer(1, okAt(OPENED, { poster: null })), { type: "slow" });
      const withPoster = run(answered, { type: "slow" });
      expect([viewOf(noPoster).poster, viewOf(withPoster).poster]).toEqual([undefined, `${POSTER}?v=${EDIT}`]);
      expect([viewOf(noPoster).overlay, viewOf(withPoster).overlay]).toEqual([{ kind: "loading", slow: true }, { kind: "loading", slow: true }]);
      // A renewal refused with 404 re-reads over the poster the player already has, with the player
      // still mounted and its box on show, so a re-read doesn't take the learner out of full screen (D5).
      const reread = playerReducer(renewing(), answer(2, refused(404), DUE));
      expect(viewOf(reread)).toEqual({
        overlay: { kind: "loading", slow: false },
        videoHidden: false,
        showPlayer: true,
        poster: `${POSTER}?v=${EDIT}`,
        captions: [],
        note: null,
        retryReloads: false,
      });
    });

    // The player lists them in the browser's own captions menu (task 5.1d). Before a session the view
    // hands on one frozen empty list, so no render makes a new one.
    it("passes the session's captions, and one frozen empty list before a session", () => {
      const answered = playerReducer(initialPlayerState(), answer(1, okAt(OPENED, { captions: CAPTIONS })));
      expect(answered.session?.captions).toBe(CAPTIONS);
      expect(viewOf(answered).captions).toBe(answered.session?.captions);
      // The session stays through an error, and its captions with it (D5).
      expect(viewOf(run(answered, report({ kind: "ready" }), report({ kind: "unsupported" }))).captions).toBe(CAPTIONS);
      const before = viewOf(initialPlayerState()).captions;
      expect([before, Object.isFrozen(before)]).toEqual([[], true]);
      expect(viewOf(initialPlayerState()).captions).toBe(before);
    });

    it("shows the error kind in error, with the video box hidden", () => {
      const errors: ReadonlyArray<readonly [status: number, error: PlayerError]> = [[401, "d"], [429, "c"], [503, "b"], [500, "a"]];
      for (const [status, error] of errors) {
        const overlay: OverlayView = { kind: "error", error };
        expect(viewOf(playerReducer(initialPlayerState(), answer(1, refused(status))))).toMatchObject({ overlay, videoHidden: true });
      }
      // hls.js's errors too, with the player still mounted under the overlay.
      expect(viewOf(run(idle(), report({ kind: "failed", status: null, at: null })))).toMatchObject({
        overlay: { kind: "error", error: "a" }, videoHidden: true, showPlayer: true,
      });
    });

    it("shows nothing over the video in idle and watching", () => {
      for (const state of [idle(), watching(), renewing(), run(watching(), report({ kind: "pause" }))]) {
        expect(viewOf(state)).toMatchObject({ overlay: { kind: "none" }, videoHidden: false, showPlayer: true });
      }
    });

    it("mounts the player once a session exists, with the poster from posterUrl", () => {
      const first = session();
      const answered = viewOf(playerReducer(initialPlayerState(), answer(1, ok(first, SERVER_NOW))));
      expect(answered).toMatchObject({ showPlayer: true, poster: posterUrl(first) });
      expect(answered.poster).toBe(`${POSTER}?v=${EDIT}`);
      // A render with no poster gives none.
      const noPoster = viewOf(playerReducer(initialPlayerState(), answer(1, okAt(OPENED, { poster: null }))));
      expect(noPoster).toMatchObject({ showPlayer: true, poster: undefined });
      // A new version's poster comes with its render's edit: a new video is a new render too.
      const replaced = viewOf(playerReducer(renewing(), answer(2, okAt(DUE, { version: NEW_VERSION, edit: NEW_EDIT }), DUE)));
      expect(replaced.poster).toBe(`${POSTER}?v=${NEW_EDIT}`);
    });

    // Task 4.R-F (4.R's S1): a tutor's edit keeps the version and brings another edit, and each render
    // picks its own poster, so the attribute changes and the browser fetches the new frame (D14). A
    // ?v= of the version would keep the old render's frame, maybe one the tutor cut, on the page.
    it("the same version with a new edit changes the poster", () => {
      const edited = playerReducer(renewing(), answer(2, okAt(DUE, { edit: NEW_EDIT }), DUE));
      expect([edited.session?.version, edited.editedNote]).toEqual([renewing().session?.version, true]);
      expect([viewOf(renewing()).poster, viewOf(edited).poster]).toEqual([`${POSTER}?v=${EDIT}`, `${POSTER}?v=${NEW_EDIT}`]);
    });

    // Every loading look dims (task 4.2.10b), so nothing may come to read a dim again. The check is
    // tsc's, which fails on the noDim line while a loading member names dim; Jest only transpiles
    // (fact 15). WithDim asks each loading member on its own, since keyof a union keeps only the
    // keys every member shares: a second loading member with dim would pass a check of the union.
    it("OverlayView's loading member has no dim", () => {
      type LoadingView = Extract<OverlayView, { readonly kind: "loading" }>;
      type WithDim<Member> = Member extends unknown ? ("dim" extends keyof Member ? Member : never) : never;
      const noDim: [WithDim<LoadingView>] extends [never] ? true : never = true;
      expect(noDim).toBe(true);
    });
  });
});
