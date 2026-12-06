"use client";

import { useSearchParams } from "next/navigation";
import { VideoRecorder } from "@/components/tutor/video-recorder";

/**
 * The recorder page's client part. It reads the lesson title, the session id and the lesson's
 * id from the address, and passes them on with the voice default the page decided on the server.
 * A link with no lesson gives "", which the recorder reads as a lesson that can't be found.
 */
export function Recorder({ voiceFollowByDefault }: { voiceFollowByDefault: boolean }) {
  const params = useSearchParams();
  return (
    <VideoRecorder
      lessonTitle={params.get("title") ?? ""} sessionId={params.get("rid") ?? ""} lessonId={params.get("lesson") ?? ""}
      voiceFollowByDefault={voiceFollowByDefault}
    />
  );
}
