// The tutor pages' layout (plan task 3.2b1, decision 11). It draws nothing: on the server it reads
// whether lecture video is on, with its two caps, and hands that to every tutor page through a client
// context. A layout stays mounted across the routes under it, so the tutor pages share one reading.
import type { ReactNode } from "react";
import { connection } from "next/server";
import { LectureVideoProvider } from "@/components/tutor/lecture-video-context";
import { lectureVideoLimits } from "@/lib/server/media/lecture-video";

export default async function TutorLayout({ children }: { children: ReactNode }) {
  // Read the settings only once the request has arrived, so they are read for each request and never
  // fixed in a prerendered page, as record/page.tsx does for its own setting.
  await connection();
  return <LectureVideoProvider limits={lectureVideoLimits()}>{children}</LectureVideoProvider>;
}
