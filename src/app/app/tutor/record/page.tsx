import { Suspense } from "react";
import { connection } from "next/server";
import { residencyAllows } from "@/lib/server/media/residency";
import { Recorder } from "./recorder";

/**
 * The full-screen lesson recorder. Opened in its own tab from the lesson
 * wizard's Record tab, which passes the lesson title and a session id used to
 * hand the finished recording back (see record-studio.tsx and video-recorder.tsx
 * in src/components/tutor).
 * The server decides the teleprompter's voice default on each request.
 */
export default async function RecordPage() {
  // Read the setting only after the request has arrived, so it is read for each request and never
  // fixed in a prerendered page. The root layout's headers() call has the same effect today, but
  // this page doesn't rely on it.
  await connection();
  return <Suspense fallback={null}><Recorder voiceFollowByDefault={residencyAllows("teleprompter_speech")} /></Suspense>;
}
