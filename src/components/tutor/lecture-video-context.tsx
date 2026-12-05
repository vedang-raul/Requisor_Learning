"use client";

// The tutor pages' lecture video signal (plan task 3.2b1, decision 11): the two caps the tutor layout
// read on the server, or null when lecture video is off or refused. A layout hands data to its pages
// only through a provider like this one. Nothing here reads a setting: in the browser a setting reads
// as nothing, so the server's reading is the only one that counts.
import { createContext, useContext, type ReactNode } from "react";
import type { LectureVideoLimits } from "@/lib/uploads/video-file";

const LectureVideoContext = createContext<LectureVideoLimits | null>(null);

export function LectureVideoProvider({ limits, children }: { readonly limits: LectureVideoLimits | null; readonly children: ReactNode }) {
  return <LectureVideoContext.Provider value={limits}>{children}</LectureVideoContext.Provider>;
}

/** The caps when lecture video is on; null when it is off or refused, and outside the tutor pages. */
export function useLectureVideo(): LectureVideoLimits | null {
  return useContext(LectureVideoContext);
}
