// The trim's handlers (the save mock of 11 Dec, Open Design project requisor-feedback-1211, editor-save.html, frame
// S3, "A better trim"), moved out of the lesson video editor so the recorder's trim (board row TK, D13) shares them,
// and the rules of the review of 11 Dec exist once: a time committed by leaving its box leaves the video where it
// stands, a typed time drops the draft, and Set start here and Set end here read the standing video. Every move is
// trim-input.ts's. Each shell hands in its own calls: its change, which steps from its newest edit, the video as it
// stands, and the draft's setter. No React and no words, so a node test drives it with fakes.
import type { TrimDraft, TrimHandlers } from "@/components/tutor/trim-controls";
import type { Edit } from "@/lib/video/edit-cuts";
import { moveTrim, nudgeTrim, trimAt, trimKey, typeTrim, type TrimSide } from "@/lib/video/trim-input";

/** What the trim's handlers call in the shell. */
export type TrimCalls = {
  /**
   * A step from the shell's newest edit, which a step from an old tree would otherwise undo: the new edit, or null when
   * the step changes nothing or there is no edit yet.
   */
  readonly change: (step: (current: Edit) => Edit) => Edit | null;
  /** The video as it stands, or null while there is none. */
  readonly standing: () => { currentTime: number } | null;
  /** The text being typed in one of the Trim group's time boxes, or null to drop it. */
  readonly setDraft: (draft: TrimDraft | null) => void;
};

/**
 * A move of one end of the trim, from the newest edit. The video then shows the new start or end, so the tutor sees
 * where the new version starts or ends, as the sliders' moves did (S3's notes); a move that changes nothing leaves it.
 */
function trimTo(calls: TrimCalls, side: TrimSide, step: (current: Edit) => Edit): void {
  const next = calls.change(step);
  const element = calls.standing();
  if (next !== null && element !== null) element.currentTime = trimAt(next, side);
}

/**
 * The trim's inputs (the save mock's S3), each through trim-input.ts, which holds every move as edit-cuts.ts does: to
 * the video, and the start half a second before the end. A drag, a key, a nudge and a time typed with Enter show the
 * new end in the video. A time committed by leaving its box leaves the video where it stands: the click that left the
 * box may be Set ... here or a mark, which reads where the video stands (the review of 11 Dec). A typed time drops the
 * draft whatever it was, so a refused one shows the last good time again. Set start here and Set end here take where
 * the video stands, as Mark start and Mark end do, and leave it there; with no video standing they do nothing. A click
 * on the timeline moves the video alone.
 */
export function trimHandlersOf(calls: TrimCalls): TrimHandlers {
  const { change, standing, setDraft } = calls;
  return {
    move: (side, seconds) => trimTo(calls, side, (current) => moveTrim(current, side, seconds)),
    key: (side, key) => trimTo(calls, side, (current) => trimKey(current, side, key) ?? current),
    nudge: (side, step) => trimTo(calls, side, (current) => nudgeTrim(current, side, step)),
    type: (side, text) => {
      setDraft(null);
      trimTo(calls, side, (current) => typeTrim(current, side, text));
    },
    leave: (side, text) => {
      setDraft(null);
      change((current) => typeTrim(current, side, text));
    },
    here: (side) => {
      const element = standing();
      if (element !== null) change((current) => moveTrim(current, side, element.currentTime));
    },
    draft: setDraft,
    seek: (seconds) => {
      const element = standing();
      if (element !== null) element.currentTime = seconds;
    },
  };
}
