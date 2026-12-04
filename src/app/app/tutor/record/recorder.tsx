"use client";

import { useSearchParams } from "next/navigation";
import { VideoRecorder } from "@/components/tutor/video-recorder";

/**
 * The recorder page's client part. It reads the lesson title and the session id from the
 * address, and passes them on with the voice default the page decided on the server.
 */
export function Recorder({ voiceFollowByDefault }: { voiceFollowByDefault: boolean }) {
  const params = useSearchParams();
  return <VideoRecorder lessonTitle={params.get("title") ?? ""} sessionId={params.get("rid") ?? ""} voiceFollowByDefault={voiceFollowByDefault} />;
}
