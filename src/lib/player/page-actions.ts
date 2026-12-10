// What the lesson player does to the page around the video (plan task 4.2.9): it leaves full
// screen for a new version (D7), moves focus without scrolling (D16), reloads the page after an
// error the boundary caught (D9), signs in again with a full page load (D13) and adds the render's
// edit to the poster's path (D14). Each helper takes the document, element or window it acts on,
// so the tests hand it stand-ins: Jest runs in node, with no DOM. No React here, and nothing logs (D14).
import { rememberAfterSignIn } from "@/lib/navigation/after-sign-in";
import type { PlaybackSession } from "./playback-session";

// WebKit's full screen names, which lib.dom leaves out. Safari before 16.4 has only the document's
// pair, and iPhone's own video full screen answers only to the element's (D7). An exit is called
// only once its own name reports full screen, and inside quietly, which also absorbs the TypeError
// of a browser that reports full screen without the matching exit.
type WebkitDocument = Document & { readonly webkitFullscreenElement?: Element | null; webkitExitFullscreen(): void };
type WebkitVideo = HTMLMediaElement & {
  readonly webkitDisplayingFullscreen?: boolean;
  readonly webkitPresentationMode?: string;
  webkitExitFullscreen(): void;
};

// WebKit's video flag is also true in picture-in-picture: it is the element's isFullscreen(), which
// counts that window as a full screen mode, and the element's exit closes it too (WebKit's
// HTMLVideoElement.cpp and HTMLMediaElement.cpp). Only webkitPresentationMode tells the two apart;
// where it is missing, the flag alone decides.
const inPictureInPicture = (video: WebkitVideo): boolean => video.webkitPresentationMode === "picture-in-picture";

/** The part of the window reloadPage uses. The page's window fits it. */
type ReloadWindow = { readonly location: Pick<Location, "reload"> };

/** The parts of the window signInAgain uses. The page's window fits it. */
type SignInWindow = { readonly location: Pick<Location, "pathname" | "search" | "assign"> };

// With the trailing slash every route here has (trailingSlash, next.config.mjs:6).
const SIGN_IN_PAGE = "/login/";

const ignore = (): void => undefined;

// Runs something the browser may refuse: by throwing or, for the standard exit, by rejecting the
// promise it returns. A refusal leaves the page as it is, and the rejection is handled here, so it
// never surfaces as unhandled. Promise.resolve also takes the undefined the other calls return.
function quietly(act: () => unknown): void {
  try {
    void Promise.resolve(act()).catch(ignore);
  } catch {
    // Refused at once: the same as a rejection.
  }
}

/**
 * Takes the page out of full screen before a new version starts (D7): in the browser's full screen
 * only the video shows, so the note under it would go unseen. It leaves the first full screen it
 * finds: the document's, through the standard call, or through WebKit's where only WebKit's name
 * reports it; otherwise the video's own. Browsers that have both names report the same element
 * through each, so one exit is enough. It leaves picture-in-picture alone: closing that window never
 * brings the note into view, so it would only take the learner's window away. Does nothing outside
 * full screen, and never throws. Returns whether it called an exit, since only a real exit can drop
 * focus to the page (D16, task 4.2.13a). A refused exit still counts: quietly absorbs the refusal,
 * and the standard exit's comes only later, as a rejection. It returns false when it called none:
 * outside full screen, with no video while the document isn't in full screen, and in
 * picture-in-picture.
 */
export function leaveFullscreen(doc: Document, media: HTMLMediaElement | null): boolean {
  const page = doc as WebkitDocument;
  const video = media as WebkitVideo | null;
  if (page.fullscreenElement) quietly(() => page.exitFullscreen());
  else if (page.webkitFullscreenElement) quietly(() => page.webkitExitFullscreen());
  else if (video?.webkitDisplayingFullscreen && !inPictureInPicture(video)) quietly(() => video.webkitExitFullscreen());
  else return false;
  return true;
}

/**
 * Moves focus to the element (D16) without scrolling: focus() would otherwise scroll the element
 * into view and move the page under the learner. Does nothing without an element. Never throws,
 * since a failed focus mustn't break the handler or effect that asked for it.
 */
export function focusQuietly(element: Pick<HTMLElement, "focus"> | null | undefined): void {
  if (element) quietly(() => element.focus({ preventScroll: true }));
}

/**
 * Reloads the page, for Try again after an error the boundary caught (D9): React keeps a failed
 * chunk load and throws it again on every render, so only a page load can retry it.
 */
export function reloadPage(win: ReloadWindow): void {
  win.location.reload();
}

/**
 * The poster's URL, with the session's edit in the query (D14): the poster follows the render, not
 * the version (task 4.R-F). Each render picks its own poster, and a tutor's edit keeps the version
 * and changes only the edit, so another render changes the attribute and the browser fetches its
 * poster instead of keeping the old render's frame, which may be one the tutor cut. The video element
 * stays across rebuilds, so the old frame would show before play and during each renewal. The poster
 * route reads only its path, so the query changes nothing there (fact 8). No poster gives undefined,
 * which HlsPlayer's optional poster prop takes as none. readPlaybackSession lets through only a
 * poster path with no query and an edit of 16 lowercase hex characters, so nothing needs encoding.
 */
export function posterUrl(session: Pick<PlaybackSession, "poster" | "edit">): string | undefined {
  return session.poster === null ? undefined : `${session.poster}?v=${session.edit}`;
}

/**
 * The Sign in button, once the learner was signed out (D13): remembers this page, then opens the
 * sign-in page with a full page load. A client-side push would keep the store's stale user, and the
 * sign-in page would send it straight back (fact 18). The video starts again from the beginning.
 */
export function signInAgain(win: SignInWindow): void {
  rememberAfterSignIn(win.location.pathname + win.location.search);
  win.location.assign(SIGN_IN_PAGE);
}
