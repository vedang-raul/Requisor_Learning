// The learner's control bar drawn as the view tests of board row FBQ-MID read it (the owner's
// approved mock of 11 Dec, od-mocks-fbqmid-1211): a state played from the real reducer, the facts
// barFacts gives for a look and the phone bar's wrap, the markup playerBox draws from them, as a
// server would, and the element tree it returns, with readers for both, and the bar's height added
// up from its parts' classes. Builders and readers only: a helper that calls Jest's expect stays in a
// test file.
import * as React from "react";
import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { playerBox, type PlayerBoxProps } from "@/components/lesson/player-bar/bar-view";
import type { CaptionChoice } from "@/components/lesson/player-bar/captions-menu";
import type { BarHandlers } from "@/lib/player/bar-handlers";
import { barFacts, barReducer, initialBarState, type BarReading, type BarState, type BarUpdate } from "@/lib/player/bar-state";
import type { BarLook } from "@/lib/player/bar-width";
import { PLAYBACK_SPEEDS } from "@/lib/player/playback-choices";
import type { QualityChoice } from "@/lib/player/quality-port";

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

/** P2 and M1 a: 3:12 into 41:05, playing at 1x, the volume at 70%. */
export const P2_READING: BarReading = Object.freeze({ time: 192, duration: 2465, bufferedEnd: 384, paused: false, volume: 0.7, muted: false, rate: 1 });

/** The video's captions, as M1 and M5 draw a captions button: the automatic English track. */
export const ENGLISH: readonly CaptionChoice[] = Object.freeze([Object.freeze({ language: "en", label: "English" })]);

/** The quality port's reading: the sizes the screen is offered, by height, the choice, and the size Auto plays. */
export const quality = (heights: readonly number[], choice: QualityChoice = "auto", playing: number | null = null): BarUpdate =>
  ({ type: "quality", reading: { heights, choice, playing } });

/** Played at the reading given, with every speed and the browser offering picture in picture, then the updates given. */
export const playedAt = (reading: BarReading, ...updates: readonly BarUpdate[]): BarState => [
  { type: "attached", reading, speeds: PLAYBACK_SPEEDS, pictureInPicture: true } as const,
  { type: "event", event: "play", reading } as const,
  ...updates,
].reduce<BarState>((state, change: BarUpdate) => barReducer(state, change), initialBarState());

/** Played at P2's 3:12, then the updates given. */
export const played = (...updates: readonly BarUpdate[]): BarState => playedAt(P2_READING, ...updates);

/** How a bar is drawn: its look, whether the phone bar's buttons wrap, whether the whole player is in full screen, and the caption tracks. */
export type DrawnAs = { readonly look: BarLook; readonly wrap?: boolean; readonly fullScreen?: boolean; readonly tracks?: readonly CaptionChoice[] };

/** Handlers that do nothing: markup leaves them out, and the tree tests read only where they go. */
const NO_HANDLERS = new Proxy({}, { get: () => () => undefined }) as BarHandlers;
const menuRefs = () => ({ anchor: { current: null }, button: { current: null }, menu: { current: null } });
const VIDEO = createElement("video", { "data-stand-in": "video" });

/** playerBox's props for the state, drawn as given: the facts barFacts gives for the look and the wrap. */
export function boxProps(state: BarState, { look, wrap = false, fullScreen = false, tracks = ENGLISH }: DrawnAs): PlayerBoxProps {
  const refs = { box: { current: null }, speed: menuRefs(), captions: menuRefs(), quality: menuRefs() };
  return { facts: barFacts(state, false, fullScreen, look, wrap), handlers: NO_HANDLERS, refs, tracks, children: VIDEO };
}

/** The element tree playerBox returns for the state, drawn as given. */
export const treeOf = (state: BarState, drawn: DrawnAs): ReactElement => playerBox(boxProps(state, drawn));

/** The markup playerBox draws for the state, drawn as given, as a server renders it. */
export const markupOf = (state: BarState, drawn: DrawnAs): string => renderToStaticMarkup(createElement(Fragment, null, treeOf(state, drawn)));

/** An attribute's value in a tag's attributes, or null without it. */
export const attr = (attrs: string, name: string): string | null => new RegExp(` ${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
export const classesOf = (attrs: string): readonly string[] => (attr(attrs, "class") ?? "").split(" ").filter((cls) => cls !== "");
export const textOf = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

/** A control in the markup: a button or a slider, its name (its aria-label, or its text), its attributes and what it holds. */
export type DrawnControl = { readonly tag: "button" | "input"; readonly name: string; readonly attrs: string; readonly inner: string };

/** Every button and input in the markup, in document order, the order Tab takes them in. */
export const controlsIn = (html: string): readonly DrawnControl[] =>
  [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>|<input([^>]*?)\/?>/g)].map(([, buttonAttrs, inner, inputAttrs]) => (buttonAttrs === undefined
    ? { tag: "input", name: attr(inputAttrs, "aria-label") ?? "", attrs: inputAttrs, inner: "" }
    : { tag: "button", name: attr(buttonAttrs, "aria-label") ?? textOf(inner), attrs: buttonAttrs, inner }));

const isMenuItem = ({ attrs }: DrawnControl): boolean => attr(attrs, "role") === "menuitemradio";

/** The bar's controls, menu items left out, by name, in document order: the seek bar, the row's buttons and the volume slider. */
export const barControlsIn = (html: string): readonly string[] => controlsIn(html).filter((control) => !isMenuItem(control)).map(({ name }) => name);

/** The bar's buttons alone, menu items left out, by name. */
export const barButtonsIn = (html: string): readonly string[] =>
  controlsIn(html).filter((control) => control.tag === "button" && !isMenuItem(control)).map(({ name }) => name);

/** The open menu's items. */
export const menuItemsIn = (html: string): readonly DrawnControl[] => controlsIn(html).filter(isMenuItem);

/** The one control of the name given, or undefined. */
export const controlNamed = (html: string, name: string): DrawnControl | undefined => controlsIn(html).find((control) => control.name === name);

/** The attributes of each tag of the kind given. */
export const tagsIn = (html: string, tag: string): readonly string[] => [...html.matchAll(new RegExp(`<${tag}([^>]*)>`, "g"))].map(([, attrs]) => attrs);

/** The bar's classes: the div carrying the on-dark marker. */
export const barClassesIn = (html: string): readonly string[] => classesOf(tagsIn(html, "div").find((attrs) => classesOf(attrs).includes("on-dark")) ?? "");

/** The open menu's classes, or none. */
export const menuClassesIn = (html: string): readonly string[] => classesOf(tagsIn(html, "div").find((attrs) => attr(attrs, "role") === "menu") ?? "");

/** Whether the markup holds the times under the seek bar: the div laying two times out at its ends. */
export const hasPhoneTimes = (html: string): boolean => tagsIn(html, "div").some((attrs) => classesOf(attrs).includes("justify-between"));

/** Any element of the drawn tree, its props read as unknowns. */
export type AnyElement = ReactElement<{ readonly [prop: string]: unknown; readonly children?: ReactNode }>;

/** Every element in a tree, depth first. */
export function elementsOf(node: ReactNode): readonly AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsOf);
  if (!isValidElement<AnyElement["props"]>(node)) return [];
  return [node, ...elementsOf(node.props.children)];
}

/** An element's classes, as the view sets them. */
export const classNameOf = (element: AnyElement): readonly string[] => String(element.props.className ?? "").split(" ").filter((cls) => cls !== "");

/** An element's children as React lists them, holes included: each slot a child, or null where the view drew nothing. */
export const slotsOf = (element: AnyElement): readonly ReactNode[] => ([] as ReactNode[]).concat(element.props.children ?? []);

/** The bar's element: the one carrying the on-dark marker. */
export const barOf = (tree: ReactNode): AnyElement | undefined => elementsOf(tree).find((element) => classNameOf(element).includes("on-dark"));

/** The row of buttons: the element whose own slots hold the play button. */
export const rowOf = (tree: ReactNode): AnyElement | undefined => elementsOf(tree).find((element) => slotsOf(element)
  .some((slot) => isValidElement<AnyElement["props"]>(slot) && ["Play", "Pause"].includes(String(slot.props["aria-label"]))));

/**
 * A length class's value in CSS px at a root font size: Tailwind's spacing scale, a quarter rem a
 * step (h-4 is 1 rem), a px value in brackets, or a calc of rem and px; NaN for anything else.
 */
export function lengthOf(value: string, rootPx: number): number {
  if (/^\d+(?:\.\d+)?$/.test(value)) return (Number(value) / 4) * rootPx;
  const px = /^\[(\d+(?:\.\d+)?)px\]$/.exec(value);
  if (px !== null) return Number(px[1]);
  const calc = /^\[calc\((\d+(?:\.\d+)?)rem\+(\d+(?:\.\d+)?)px\)\]$/.exec(value);
  return calc === null ? Number.NaN : Number(calc[1]) * rootPx + Number(calc[2]);
}

/** The length the classes given set with the prefix given (as "h-" or "-mt-"), in CSS px, or 0 where none does. */
function setBy(classes: readonly string[], prefix: string, rootPx: number): number {
  const found = classes.filter((cls) => cls.startsWith(prefix));
  return found.length === 0 ? 0 : lengthOf(found[0].slice(prefix.length), rootPx);
}

/**
 * The bar's height as its parts lay it out from top to bottom, from their classes, in CSS px at a
 * root font size: the bar's top and bottom padding, and each part under it, as high as its own
 * class sets it, or as its line where none does (the times under the seek bar), less what a
 * negative top margin pulls it up by.
 */
export function partsHeight(tree: ReactNode, rootPx: number): number {
  const bar = barOf(tree);
  if (bar === undefined) return Number.NaN;
  const own = classNameOf(bar);
  const parts = slotsOf(bar).filter((slot): slot is AnyElement => isValidElement(slot)).map((part) => {
    const classes = classNameOf(part);
    const height = classes.some((cls) => cls.startsWith("h-")) ? setBy(classes, "h-", rootPx) : setBy(classes, "leading-", rootPx);
    return height - setBy(classes, "-mt-", rootPx);
  });
  return parts.reduce((sum, part) => sum + part, setBy(own, "pt-", rootPx) + setBy(own, "pb-", rootPx));
}
