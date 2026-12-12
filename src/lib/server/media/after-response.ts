// Work a media route schedules after its answer (FB-LANGS design 3.4 and 3.6): the translation step's source
// read and its locked transactions, and a translation's run, so no answer waits for S3 or Translate (L2's
// note: the step runs "after its answer is sent"). next/server's after() runs it once the response is sent,
// for the route's max duration (node_modules/next/dist/docs/01-app/03-api-reference/04-functions/after.md).
// Outside a request, where after() throws, the task runs at once, as src/lib/ai/usage.ts's later() does. A
// task that fails is logged by its error's name alone, never its message: Next would log the whole error, and
// an AWS error's message can name the account and the IAM user.
import { after } from "next/server";
import { errorNameOf } from "./route-gates";

/** Schedules the task to run after the answer is sent, or at once outside a request; a failure is logged by name. */
export function afterResponse(task: () => Promise<void>): void {
  if (typeof task !== "function") throw new TypeError("task must be a function");
  const run = async (): Promise<void> => {
    try {
      await task();
    } catch (error) {
      console.error(JSON.stringify({ event: "media_after_response_failed", error: errorNameOf(error) }));
    }
  };
  try {
    after(run);
  } catch {
    void run();
  }
}
