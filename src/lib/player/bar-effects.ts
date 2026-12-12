// What the learner's control bar does from its effects (the owner's approved mock of 11 Dec,
// player-controls.html, option B), each handing back the cleanup React runs, so the bar's own
// effects are one line each, as the container's are (player-effects.ts). The bar watches its
// element from the moment it has it, which is before the player's controller starts on it, since
// React runs a child's effects before its parent's: it applies the kept speed then, once for each
// new bar, that is each lesson's video (Q5), through the controllers' setSpeed, which makes it the
// default speed too, so the controller's attach keeps it and the speed button shows it before the
// first play. A replaced video keeps whatever speed the learner had, as the controllers make sure
// (hls-controller.ts's stop), and a renewal carries its own. It notes each new playback with
// where the carry stood, and while a menu is open it puts the focus in it and closes it on a click
// outside. With the element it also reads which captions show, at once and on each change of its
// text tracks (P6), and whether the browser offers picture in picture for it (Q3). It keeps the
// focus in the player box when the control that had it goes (D16): a new video's start and the
// bar hiding in full screen move a focus in the bar to the video, and a new playback puts one that
// fell to the page with the control that had it on the video. Since step 2 it also watches the
// quality port on the player's link for the bar's life, taking its reading at once and then each
// new one (P4, P5). Whether the bar is the compact one (P7 a) is not watched here: since the
// board's review of step 2 the container reads the player's own width and tells the bar
// (bar-width.ts). Since the verify of that fix, as the bar turns compact, a focus that fell to the
// page with Mute, the volume or picture in picture goes to the video (D16), and since board row
// FBQ-MID, with the bar's three looks, at every change of look that takes a control away (noteLook).
// Nothing here logs.
import { showingCaptions, TRACK_EVENTS, type CaptionTracks } from "./bar-captions";
import { focusChosen, type MenuElement } from "./bar-menu";
import { BAR_EVENTS, pictureInPictureOffered, readBar, type BarMedia, type PictureDocument, type PictureVideo } from "./bar-media";
import { speedChoices } from "./bar-speeds";
import type { BarUpdate } from "./bar-state";
import { controlsLeaving, type BarLook } from "./bar-width";
import { setSpeed, type Playback, type PlayerLink } from "./hls-controller";
import { readKeptSpeed, type StorageView } from "./kept-speed";
import { focusQuietly } from "./page-actions";
import type { QualityPort } from "./quality-port";

export type BarDispatch = (change: BarUpdate) => void;
export type Cleanup = () => void;

const NOTHING: Cleanup = () => undefined;

/** The element's text tracks as the bar watches them. A TextTrackList fits it. */
export type WatchedTracks = CaptionTracks & Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** The element as the bar watches it. An HTMLVideoElement fits it; a stand-in may have no text tracks. */
export type WatchedMedia = BarMedia & Pick<HTMLMediaElement, "addEventListener" | "removeEventListener" | "canPlayType"> & PictureVideo & {
  readonly textTracks?: WatchedTracks;
};

export type MediaWatchInput = {
  /** The video element, or null before React has attached it. */
  readonly media: WatchedMedia | null;
  /** Whether Safari's own HLS plays the element (usesNativeHls), asked through the player, which alone names hls.js. */
  readonly nativeHls: (media: Pick<HTMLMediaElement, "canPlayType">) => boolean;
  /** Where the kept speed is read from: the window. */
  readonly view: StorageView | null | undefined;
  /** The page's document, which says whether the browser offers picture in picture; without it, none is offered. */
  readonly doc?: PictureDocument | null;
  readonly dispatch: BarDispatch;
};

/**
 * Hands the bar the captions the element's text tracks show now, and again on each change of them,
 * a mode set or a track that comes or goes, until the cleanup. An element without a list shows none.
 */
function watchCaptions(tracks: WatchedTracks | undefined, dispatch: BarDispatch): Cleanup {
  const onTracks = (): void => dispatch({ type: "captions", showing: showingCaptions(tracks) });
  onTracks();
  if (tracks === undefined) return NOTHING;
  TRACK_EVENTS.forEach((event) => tracks.addEventListener(event, onTracks));
  return () => TRACK_EVENTS.forEach((event) => tracks.removeEventListener(event, onTracks));
}

/**
 * Applies the kept speed to the element, among the speeds it offers, then hands the bar its first
 * reading, those speeds and whether the browser offers picture in picture for it, the captions it
 * shows, and a fresh reading on each of its events until the cleanup. An element that refuses the
 * speed plays on at its own. Without the element, nothing.
 */
export function watchBarMedia({ media, nativeHls, view, doc, dispatch }: MediaWatchInput): Cleanup {
  if (media === null) return NOTHING;
  const speeds = speedChoices(nativeHls(media));
  try {
    setSpeed(media, readKeptSpeed(view, speeds));
  } catch {
    // Refused: the element plays on at its own speed, which the bar reads.
  }
  dispatch({ type: "attached", reading: readBar(media), speeds, pictureInPicture: pictureInPictureOffered(doc, media) });
  const stopCaptions = watchCaptions(media.textTracks, dispatch);
  const listening = BAR_EVENTS.map((event) => [event, (): void => dispatch({ type: "event", event, reading: readBar(media) })] as const);
  listening.forEach(([event, listener]) => media.addEventListener(event, listener));
  return () => {
    listening.forEach(([event, listener]) => media.removeEventListener(event, listener));
    stopCaptions();
  };
}

/** The page's focus as the bar reads it, and its body, where a focus falls when its element goes. The page's document fits it. */
export type FocusDocument = Pick<Document, "activeElement"> & { readonly body?: Element | null };

/** Where the bar's focus rule looks: the page's document, the player box, and the video, which takes the focus. */
export type BarFocusPlaces = {
  /** The page's document, or null without one, as on a server. */
  readonly doc?: FocusDocument | null;
  /** The player box, or null before React has attached it. */
  readonly box?: Pick<Node, "contains"> | null;
  /** The video element, focusable but out of the tab order, or null before React has attached it. */
  readonly media?: Pick<HTMLElement, "focus"> | null;
};

/**
 * Moves a focus in the player box to the video, without scrolling (D16): when the control that had
 * it goes, or can't be seen, the video keeps it in the box, so the player's keys go on working
 * there. A focus on the video, outside the box or nowhere stays where it is.
 */
function focusVideoFromBar({ doc, box, media }: BarFocusPlaces): void {
  const focused = doc?.activeElement ?? null;
  if (focused === null || Object.is(focused, media) || box?.contains(focused) !== true) return;
  focusQuietly(media);
}

export type PlaybackNoteInput = BarFocusPlaces & {
  readonly playback: Playback | null;
  /** The container's link, whose carry the last instance's cleanup has written by the time this runs. */
  readonly link: Pick<PlayerLink, "carry">;
  readonly dispatch: BarDispatch;
  /** Whether the player box had the focus, as its focus events last said before this render (the bar's focusInBox). */
  readonly boxHadFocus?: boolean;
};

/** Whether the page's focus fell to its body, or to nothing, as when the element that had it went. */
function fellToPage(doc: FocusDocument | null | undefined): boolean {
  if (doc === null || doc === undefined) return false;
  return doc.activeElement === null || Object.is(doc.activeElement, doc.body);
}

/**
 * Hands the bar a new playback's mode and where the carry stood. React runs every cleanup before
 * any effect, so the replaced instance has written the carry by now, and the new one has yet to
 * start from it. A new video starts over as P1: the seek bar goes, and back, forward and picture in
 * picture wait again, so a focus in the bar would fall to the page with them. It goes to the video
 * first, while React still draws the bar as it was (D16). The captions come with the session, so a
 * new version without captions, or a caption edit's carry, takes the captions button, or an open
 * captions menu's items, away in the very render that brings the playback, before this runs, and
 * the page drops the focus on them to the body. React hears no blur while it commits, so the box's
 * note still says it had the focus: then the focus goes to the video too, and the bar, which heard
 * no blur either, is told the focus left it, or in full screen it would stay over the picture.
 */
export function notePlayback({ playback, link, dispatch, boxHadFocus = false, ...places }: PlaybackNoteInput): Cleanup {
  if (playback !== null && boxHadFocus && fellToPage(places.doc)) {
    focusQuietly(places.media);
    dispatch({ type: "focus", inside: false });
  } else if (playback !== null && playback.resume === "start") focusVideoFromBar(places);
  dispatch({ type: "playback", resume: playback === null ? null : playback.resume, carried: link.carry === null ? null : link.carry.time });
  return NOTHING;
}

export type LookNoteInput = Pick<BarFocusPlaces, "doc" | "media"> & {
  /** The bar's look, as this render draws it (bar-width.ts). */
  readonly look: BarLook;
  /** The look the bar last drew, kept between renders as useRef keeps it; this notes the new one there. */
  readonly drawn: { current: BarLook };
  readonly dispatch: BarDispatch;
  /** Whether the player box had the focus, as its focus events last said before this render (the bar's focusInBox). */
  readonly boxHadFocus?: boolean;
};

/**
 * Notes the bar's new look, for the next change, and moves a focus the change left nowhere. A change
 * that takes a control away (controlsLeaving: picture in picture from the wide bar to the middle one,
 * Mute and the volume slider from the middle bar to the phone one, all three from the wide bar to the
 * phone one), as when a mid-size player leaves full screen, where it was the whole screen, a window
 * narrows or a tablet turns, drops a focus on that control to the page's body, where Space scrolls
 * the lesson and the player's keys stop: the drop D16 guards against. React hears no blur while it
 * commits, so the box's note still says it had the focus: then the video takes it, without
 * scrolling, and the bar, which heard no blur either, is told the focus left it, or in full screen it
 * would stay over the picture, as a new playback does (notePlayback). A focus anywhere else stays
 * where it is; a wider look, or the same one, as at the bar's first run, takes nothing away that can
 * hold it. The phone bar's wrap moves its buttons and takes none away (M5 c): it is no change of
 * look, and the focus stays on its control.
 */
export function noteLook({ look, drawn, boxHadFocus = false, dispatch, ...places }: LookNoteInput): Cleanup {
  const taken = controlsLeaving(drawn.current, look);
  drawn.current = look;
  if (taken.length > 0 && boxHadFocus && fellToPage(places.doc)) {
    focusQuietly(places.media);
    dispatch({ type: "focus", inside: false });
  }
  return NOTHING;
}

export type BarShownInput = BarFocusPlaces & {
  /** Whether the bar shows, as this render draws it: always in the page; in full screen, by fullScreenBarShown (Q6). */
  readonly shown: boolean;
  /** Where the last bar drawn is noted, which the activity watcher reads (watchActivity's shown). */
  readonly seen: { current: boolean };
};

/**
 * Notes whether the bar shows, for a tap that finds it hidden (watchActivity), and as it hides in
 * the whole player's full screen, moves a focus left in it to the video (D16). The keyboard's focus
 * in the bar keeps it shown, so the focus it finds there as it hides is one a mouse click left
 * (Chrome, Edge, Firefox on Windows): Space would press a button the learner can't see, as Full
 * screen, which leaves full screen. On the video, Space plays and pauses. Outside full screen the bar
 * always shows, so nothing moves there.
 */
export function noteBarShown({ shown, seen, ...places }: BarShownInput): Cleanup {
  seen.current = shown;
  if (!shown) focusVideoFromBar(places);
  return NOTHING;
}

export type MenuWatchInput = {
  readonly open: boolean;
  readonly doc: Pick<Document, "addEventListener" | "removeEventListener">;
  /** The player box: a click in it that closes the menu does nothing more there. */
  readonly box: Pick<Node, "contains"> | null;
  /** The menu's button and the menu, together: a click inside leaves it to them. */
  readonly anchor: Pick<Node, "contains"> | null;
  readonly menu: MenuElement | null;
  readonly dispatch: BarDispatch;
};

/**
 * While a menu is open: puts the focus on its chosen item, and closes it on a click anywhere outside
 * its button and itself, heard on the way down, before any handler on the page. React may draw the
 * menu closed before the player's own click handler runs, so a click in the player box that closed
 * the menu is marked handled (preventDefault), and the picture's click does nothing more with it
 * (bar-handlers.ts); a video without controls has no default for a click to stop. A click anywhere
 * else on the page goes on as it would. The focus stays where the click put it.
 */
export function watchMenu({ open, doc, box, anchor, menu, dispatch }: MenuWatchInput): Cleanup {
  if (!open) return NOTHING;
  focusChosen(menu);
  const onClick = (event: Event): void => {
    const target = event.target as Node | null;
    if (anchor?.contains(target) === true) return;
    dispatch({ type: "menu", menu: null });
    if (box?.contains(target) === true) event.preventDefault();
  };
  doc.addEventListener("click", onClick, true);
  return () => doc.removeEventListener("click", onClick, true);
}

export type QualityWatchInput = {
  /** The quality port on the player's link (qualityPortOf), the same for the link's life. */
  readonly port: QualityPort;
  readonly dispatch: BarDispatch;
};

/**
 * Hands the bar the quality port's reading at once, then each new one, until the cleanup. The bar
 * subscribes once for its life: the link, and the hub on it, outlive every hls.js instance, so the
 * button doesn't blink out at a renewal. The bar keeps the readings, plain numbers, never the port.
 */
export function watchQuality({ port, dispatch }: QualityWatchInput): Cleanup {
  dispatch({ type: "quality", reading: port.read() });
  return port.watch((reading) => dispatch({ type: "quality", reading }));
}
