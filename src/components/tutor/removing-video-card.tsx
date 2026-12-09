"use client";

// The card that stands in for U5 once Remove is chosen, until the save (plan task 3.2d4; frame 3 of the approved
// mock): U5's file, dimmed, and an amber note saying the video goes at the save, with Keep the video as the undo.
// The undo waits while the tab does, as U5's buttons do: a save that has left removes the video whatever is pressed
// after it. A plain function, as the Upload video tab's parts are, so a test reads its handlers from the tree.
import type { ReactNode } from "react";
import { Play, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fileLine } from "@/lib/uploads/upload-words";
import { REMOVAL_WORDS } from "@/lib/uploads/video-removal";

/** The ready video the card is for, as U5 names it. */
type ReadyVideo = { readonly fileName: string | null; readonly durationMs: number | null };

/** lines: the note's lines, the first in bold. onKeep: Keep the video. waits: the tab is busy or a cancel is out, so Keep the video is off. */
export function removingVideoCard({ fileName, durationMs }: ReadyVideo, [title, ...rest]: readonly string[], onKeep: () => void, waits: boolean): ReactNode {
  const length = durationMs === null ? "" : fileLine(null, durationMs / 1000);
  return (
    <div className="rounded-2xl border border-border bg-white p-4">
      <div className="flex items-start gap-4">
        <div className="relative flex h-16 w-28 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white opacity-45" aria-hidden="true">
          <Play className="h-6 w-6" />
          {length !== "" && <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] font-medium leading-4">{length}</span>}
        </div>
        <div className="min-w-0 flex-1">
          {fileName !== null && <p className="min-w-0 truncate text-sm font-semibold text-zinc-900">{fileName}</p>}
          {length !== "" && <p className="mt-1 text-xs text-zinc-500">{length}</p>}
        </div>
      </div>
      <div role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        <div className="flex items-start gap-2">
          <Trash2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{title}</p>
            {rest.map((line) => <p key={line} className="mt-0.5">{line}</p>)}
            <div className="mt-3.5 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={waits} onClick={() => onKeep()}>
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />{REMOVAL_WORDS.keep}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
