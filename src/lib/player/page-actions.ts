// What the lesson player does to the page around the video (plan task 4.2.9): it leaves full
// screen for a new version (D7), puts the whole player in full screen and takes it out again for
// the learner's control bar (option B of the owner's mock of 11 Dec, P8), moves focus without
// scrolling (D16), reloads the page after an error the boundary caught (D9), signs in again with a
// full page load (D13) and adds the render's edit to the poster's path (D14). Each helper takes the
// document, element or window it acts on,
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

// The names for putting an element in full screen (option B of the owner's mock of 11 Dec, P8):
// Safari before 16.4, and iPads, have only WebKit's call on an element, and an iPhone has neither,
// only its video's own full screen, with the phone's own controls (P7's notes). Optional, since
// browsers differ in which they have; an HTMLElement and an HTMLVideoElement fit them.
type FullScreenFrame = { readonly requestFullscreen?: () => unknown; readonly webkitRequestFullscreen?: () => unknown };
type PhoneVideo = { readonly webkitEnterFullscreen?: () => unknown };

/** The parts of the document that say what is in full screen. The page's document fits it. */
export type FullScreenDocument = Pick<Document, "fullscreenElement"> & { readonly webkitFullscreenElement?: Element | null };

/** Where enterFullScreen asked for full screen: the whole player's frame, the video's own, or nowhere. */
export type FullScreenEntry = "frame" | "video" | null;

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

/** The element the document shows in full screen: the standard name's, else WebKit's, which Safari before 16.4 alone has, else none. */
export function fullScreenElement(doc: FullScreenDocument): Element | null {
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

/** Whether the very element given is the one the document shows in full screen; never for no element. */
export function isFullScreen(doc: FullScreenDocument, element: unknown): boolean {
  return element !== null && element !== undefined && fullScreenElement(doc) === element;
}

/**
 * Puts the whole player in full screen (option B, P8): its frame, not the video, so our bar and our
 * note show there, through the standard call or WebKit's. Where the frame can't go full screen, as
 * on an iPhone, it opens the video's own full screen instead, which shows the phone's own controls.
 * Each call is made on its own element, inside quietly, so a refusal, thrown or rejected, leaves the
 * page as it is. Says where it asked, or null where it could ask nowhere.
 */
export function enterFullScreen(frame: FullScreenFrame | null, video: PhoneVideo | null): FullScreenEntry {
  const request = frame?.requestFullscreen ?? frame?.webkitRequestFullscreen;
  if (typeof request === "function") {
    quietly(() => request.call(frame));
    return "frame";
  }
  const own = video?.webkitEnterFullscreen;
  if (typeof own !== "function") return null;
  quietly(() => own.call(video));
  return "video";
}

/**
 * The bar's full-screen button and the F key (P8): leaves full screen while the whole player's
 * frame is in it, through the name that reports it, and otherwise puts the player there. The video's
 * own full screen on an iPhone shows the phone's own controls, which leave it themselves.
 */
export function toggleFullScreen(doc: Document, frame: FullScreenFrame | null, video: PhoneVideo | null): void {
  if (isFullScreen(doc, frame)) leaveFullscreen(doc, null);
  else enterFullScreen(frame, video);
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
