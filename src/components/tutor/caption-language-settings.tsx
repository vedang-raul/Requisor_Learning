// The caption languages' settings in the tutor's Captions area (board row FB-LANGS, task D6; frames L1 to L5 of the approved
// caption-languages mock, approved by the product owner on 11 Dec, and the design's section 3.7), under the area's title on the
// views of those who may change captions: "Spoken in", greyed until lectures spoken in Spanish are built (Part E, U18 a); a box
// per language under "Make captions in", the spoken language's ticked and locked with its hint after it; "More languages"
// greyed with the tab bar's "Coming later" chip; the line under the boxes; and, under the settings, the slot for the card a
// change that wasn't saved leaves. It only draws: captions-area-view.ts's LanguagesView says what shows, every word is
// caption-language-words.ts's or comes with that view, and a box's press goes to the area through the action it is handed.
// Plain functions with no hook and no "use client", as caption-editor-views.tsx's are, so a test reads every handler from the
// tree they return. On a phone each label goes over its controls and the boxes wrap (L1's notes), and every width is on
// Tailwind's scale, as the area's markup must be.
import type { ReactNode } from "react";
import { CAPTION_LANGUAGE_WORDS } from "@/lib/captions/caption-language-words";
import type { LanguageBox, LanguagesView } from "@/lib/captions/captions-area-view";

/** What the settings' controls do. LessonCaptions makes it; a test hands a stand-in. */
export type LanguageSettingsActions = {
  /** A box pressed: the area ticks its language, or unticks it, asking L3 b's question first where the box has one. */
  readonly box: (box: LanguageBox) => void;
};

// The boxes' label, which names their group, and the locked box's hint, which describes it. One area shows at a time, so
// neither id is ever repeated, as lesson-captions.tsx says of its own.
const MAKE_IN_ID = "caption-languages-make-in";
const HINT_ID = "caption-languages-hint";
// A row of the settings (mock:511-512): its label, then its controls, which wrap under the label on a phone.
const ROW = "flex flex-wrap items-center gap-x-5 gap-y-2";
const LABEL = "w-full shrink-0 text-sm font-medium text-zinc-800 sm:w-36";
// The tab bar's chip, as the AI video tab has it (tutor/page.tsx), which More languages takes with its own words (mock:643).
const CHIP = "rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800";

/**
 * "Spoken in" (L1 b): a native select with the languages to choose from. Greyed until Part E builds the switch and its question
 * (U18 a), whatever the view says, since nothing here could make a switch; it takes no change.
 */
function spokenRow({ spoken }: LanguagesView): ReactNode {
  return (
    <label className={ROW}>
      <span className={LABEL}>{CAPTION_LANGUAGE_WORDS.spokenIn}</span>
      <select
        className="focus-ring h-10 w-52 rounded-xl border border-border bg-white px-3 text-sm text-zinc-900 disabled:bg-zinc-100 disabled:text-zinc-500"
        value={spoken.value} disabled
      >
        {spoken.options.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
      </select>
    </label>
  );
}

/**
 * A box (L1): its language's name, ticked as shown. The spoken language's is locked, in grey and dimmed (mock:518-519), and its
 * hint after it says why; every box waits while off.
 */
function boxView(box: LanguageBox, on: LanguageSettingsActions, off: boolean): ReactNode {
  const hintId = box.hint === null ? undefined : `${HINT_ID}-${box.code}`;
  return (
    <span key={box.code} className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <label className={`inline-flex items-center gap-2 text-sm ${box.disabled ? "text-zinc-500" : "text-zinc-900"}`}>
        <input
          type="checkbox" className="h-4 w-4 shrink-0 accent-primary disabled:opacity-50" checked={box.checked} disabled={box.disabled || off}
          aria-describedby={hintId} onChange={() => on.box(box)}
        />
        {box.name}
      </label>
      {box.hint !== null && <span id={hintId} className="text-xs text-zinc-500">{box.hint}</span>}
    </span>
  );
}

/** "Make captions in": a box per language, then the languages still to come, greyed with their chip (L1). */
function boxesRow({ boxes }: LanguagesView, on: LanguageSettingsActions, off: boolean): ReactNode {
  return (
    <div className={ROW}>
      <span id={MAKE_IN_ID} className={LABEL}>{CAPTION_LANGUAGE_WORDS.makeIn}</span>
      <div role="group" aria-labelledby={MAKE_IN_ID} className="flex min-w-0 flex-1 basis-80 flex-wrap items-center gap-x-5 gap-y-2">
        {boxes.map((box) => boxView(box, on, off))}
        <span className="inline-flex items-center gap-1.5 text-sm text-zinc-400">
          {CAPTION_LANGUAGE_WORDS.moreLanguages}
          <span className={CHIP}>{CAPTION_LANGUAGE_WORDS.comingLater}</span>
        </span>
      </div>
    </div>
  );
}

/**
 * The settings (L1), in the Add form's panel (mock:507-509): Spoken in, the boxes, and the line under them, which the view leaves
 * out when nothing in it is true (U21 a); then, in the slot under the panel, the card the caller draws for a change that wasn't
 * saved (design 3.7), or nothing. off: a call is out, a change saving among them, or the page waits.
 */
export function captionLanguageSettings(view: LanguagesView, on: LanguageSettingsActions, off: boolean, card: ReactNode): ReactNode {
  return (
    <>
      <div className="mt-3 space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-3">
        {spokenRow(view)}
        {boxesRow(view, on, off)}
        {view.line !== null && <p className="text-xs text-zinc-500">{view.line}</p>}
      </div>
      {card}
    </>
  );
}
