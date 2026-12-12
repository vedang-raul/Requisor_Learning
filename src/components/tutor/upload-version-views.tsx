"use client";

// What the Upload video tab's video box draws for a new version of its ready video (plan task E2e): E3's block
// while the version is made, E4's Done card, and U5's Edit video button, in the approved frames' words
// (version-words.ts). Plain functions that call no hooks, as the tab's own parts are, so a test reads every
// handler from the tree. E4's Failed and Daily limit cards are the tab's alert card, so the tab draws them itself.
// The TK design's T13 adds the line under the buttons while Edit video waits for a trimmed take's full-length copy.
import type { ReactNode } from "react";
import { CheckCircle2, Loader2, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PROCESSING_FRAME } from "@/lib/uploads/upload-words";
import { makingLine, EDIT_WAITS_LINE, VERSION_BUTTONS, VERSION_MAKING } from "@/lib/uploads/version-words";

/** E3's block (editor.html:525-530), drawn as the tab draws U4's steps: one step in progress, read out as such, then what learners see meanwhile. */
export function versionProgress(startedAt: number | null, now: number): ReactNode {
  return (
    <div role="status" className="mt-3 space-y-2">
      <ol className="space-y-1.5 text-sm">
        <li className="flex items-center gap-2 text-zinc-900">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
          <span className="sr-only">{PROCESSING_FRAME.inProgress}</span>{VERSION_MAKING.step}
        </li>
      </ol>
      <p className="text-xs text-zinc-500">{makingLine(startedAt, now)}</p>
    </div>
  );
}

/**
 * E4's Done (editor.html:562-570): the app's green status box with its one line. Its captions line ("Captions were
 * moved to match your cuts.") waits for plan task 5.3, which makes captions follow an edit.
 */
export function versionDoneCard(line: string): ReactNode {
  return (
    <div role="status" className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
      <div className="flex items-start gap-3">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-semibold">{line}</p>
        </div>
      </div>
    </div>
  );
}

/**
 * The owner's line under the buttons while Edit video waits for the full-length copy of a take trimmed in the recorder
 * (11 Dec, answer 2a), in the small grey type of the box's other lines, so the Record and Upload video tabs draw it alike.
 */
export function editWaitsLine(): ReactNode {
  return <p className="mt-2 text-xs text-zinc-500">{EDIT_WAITS_LINE}</p>;
}

/** U5's Edit video (upload.html:677): outline and small, with the scissors. */
export function editVideoButton(disabled: boolean, onClick: () => void): ReactNode {
  return (
    <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onClick}>
      <Scissors className="h-3.5 w-3.5" aria-hidden="true" />{VERSION_BUTTONS.edit}
    </Button>
  );
}
