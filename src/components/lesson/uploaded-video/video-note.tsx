// The note under the uploaded video, and above a lesson that changed (plan task 4.2.10, decisions
// D7 and D16): the mock's P5 "This video was updated, so it starts from the beginning.", its P6 b
// "The tutor edited this video, so some parts may have moved." (task E1, decision 24) and its P7
// "This lesson was updated.", each with Dismiss. The outer element and the role="status" element
// stay on the page from mount, empty and taking no space until there is a message, so screen
// readers announce it when it arrives. Dismiss sits outside the status element, so it is not read
// as part of the message; only Dismiss hides the note, and the parent then moves focus (D16). In
// the whole player's full screen it sits over the picture, above the control bar, in P8's dark box
// (the owner's mock of 11 Dec, player-controls.html, option B), since there is no room under the
// video there. No "use client": only client components render it, and it takes a function prop.
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PLAYER_WORDS } from "@/lib/player/player-words";
import { cn } from "@/lib/utils";

type VideoNoteProps = {
  /** What the note says, such as PLAYER_WORDS.videoUpdated or videoEdited; null, or empty, while it has nothing to say. */
  readonly message: string | null;
  /** Dismiss's handler: the parent hides the note and moves focus (D16). */
  readonly onDismiss: () => void;
  /** Spacing from the parent, such as mt-3, used only while the note shows, so an empty note takes no space. */
  readonly className?: string;
  /** P8: over the picture, in the whole player's full screen, rather than under the video. */
  readonly overPicture?: boolean;
};

// The look is the mock's (player.html 132-133 and 307-308), in the theme's primary colour.
const NOTE_LOOK = "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] border border-primary/20 bg-primary/5 px-3 py-2.5 text-sm text-zinc-800";
// P8's (.fsnote): over the picture, above the bar, 24 px from the left and 100 px from the bottom, at
// most 640 px wide and never past the screen's right edge, white on black at 88%. It carries the
// on-dark marker, as the bar and the overlay do, for the high-contrast rules (globals.css).
const OVER_PICTURE_LOOK = "absolute bottom-[100px] left-6 z-10 flex max-w-[min(640px,calc(100%-48px))] items-center gap-2.5"
  + " rounded-[14px] bg-zinc-950/[.88] py-1.5 pl-3.5 pr-1.5 text-sm text-white on-dark";
// P8's Dismiss: white, with a light edge, over the dark box. Button's own classes give way to these.
const OVER_PICTURE_BUTTON = "ml-auto border border-white/35 text-white hover:bg-white/10 hover:text-white";

export function VideoNote({ message, onDismiss, className, overPicture = false }: VideoNoteProps) {
  const shown = Boolean(message);
  const look = overPicture ? OVER_PICTURE_LOOK : NOTE_LOOK;
  // Three places with or without a message, the icon's and the button's held even while empty, so
  // React keeps the status element as it is and only its words change.
  return (
    <div className={shown ? cn(look, className) : undefined}>
      {shown && <Info className="h-4 w-4 flex-none text-primary" aria-hidden="true" />}
      <p role="status" className={shown ? "flex-[1_1_140px]" : undefined}>
        {message}
      </p>
      {shown && (
        <Button type="button" variant="ghost" size="sm" className={overPicture ? OVER_PICTURE_BUTTON : "ml-auto"} onClick={() => onDismiss()}>
          {PLAYER_WORDS.dismiss}
        </Button>
      )}
    </div>
  );
}
