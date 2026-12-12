// afterResponse (FB-LANGS C1, design 3.4 and 3.6): the translation step's work and a translation's run go to
// next/server's after(), so no answer waits for S3 or Translate (L2's note, mock:712: the step runs "after its
// answer is sent"). Outside a request, where after() throws, the task runs at once, as src/lib/ai/usage.ts's
// later() does. A task that fails is logged by its error's name alone: Next would log the whole error
// (after-context.js's reportTaskError), and an AWS error's message can name the account and the IAM user.
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

import { after } from "next/server";
import { afterResponse } from "@/lib/server/media/after-response";
import { loose } from "./fixtures/errors";
import { captureConsole } from "./fixtures/playback";
import { TRANSLATE_ERROR_MESSAGE } from "./fixtures/translate";

const output = captureConsole();

beforeEach(() => {
  jest.mocked(after).mockReset();
});

/** What afterResponse handed to after(): the one function it scheduled. */
function scheduled(): () => Promise<void> {
  expect(after).toHaveBeenCalledTimes(1);
  const [task] = jest.mocked(after).mock.calls[0];
  expect(typeof task).toBe("function");
  return task as () => Promise<void>;
}

// An AWS error as the SDK throws it: its name is the code, its message names the account.
function awsError(): Error {
  const error = new Error(TRANSLATE_ERROR_MESSAGE);
  error.name = "AccessDeniedException";
  return error;
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line));

describe("afterResponse", () => {
  it("hands after() one function and runs nothing before the answer", async () => {
    const task = jest.fn(async () => undefined);
    afterResponse(task);
    expect(task).not.toHaveBeenCalled();
    await scheduled()();
    expect(task).toHaveBeenCalledTimes(1);
    expect(output.lines()).toEqual([]);
  });

  it("runs the task at once outside a request, where after() throws", async () => {
    jest.mocked(after).mockImplementation(() => {
      throw new Error("`after` was called outside a request scope.");
    });
    const task = jest.fn(async () => undefined);
    afterResponse(task);
    expect(task).toHaveBeenCalledTimes(1);
    await settle();
    expect(output.lines()).toEqual([]);
  });

  it("runs the task at once with the real after() outside a request, as a route test or a script calls it", async () => {
    const { after: realAfter } = jest.requireActual<typeof import("next/server")>("next/server");
    jest.mocked(after).mockImplementation(realAfter);
    const task = jest.fn(async () => undefined);
    afterResponse(task);
    expect(task).toHaveBeenCalledTimes(1);
    await settle();
    expect(output.lines()).toEqual([]);
  });

  it("logs a task that rejects by its error's name alone, and the scheduled function never rejects", async () => {
    afterResponse(async () => {
      throw awsError();
    });
    await expect(scheduled()()).resolves.toBeUndefined();
    expect(logged()).toEqual([{ event: "media_after_response_failed", error: "AccessDeniedException" }]);
    expect(output.lines().join("\n")).not.toContain("111122223333");
    expect(output.lines().join("\n")).not.toContain("not authorized");
  });

  it("logs a task that throws before its first await the same way", async () => {
    afterResponse(loose<() => Promise<void>>(() => {
      throw new RangeError("a fault in the call");
    }));
    await expect(scheduled()()).resolves.toBeUndefined();
    expect(logged()).toEqual([{ event: "media_after_response_failed", error: "RangeError" }]);
  });

  it("logs unknown for a thrown value that is no Error", async () => {
    afterResponse(async () => {
      throw loose<Error>("a bare string");
    });
    await scheduled()();
    expect(logged()).toEqual([{ event: "media_after_response_failed", error: "unknown" }]);
  });

  it("logs a failure outside a request the same way, with nothing left to reject", async () => {
    jest.mocked(after).mockImplementation(() => {
      throw new Error("`after` was called outside a request scope.");
    });
    afterResponse(async () => {
      throw awsError();
    });
    await settle();
    expect(logged()).toEqual([{ event: "media_after_response_failed", error: "AccessDeniedException" }]);
  });

  it.each([null, undefined, "task", 1, {}])("refuses %p for a task before scheduling anything", (value) => {
    expect(() => afterResponse(loose<() => Promise<void>>(value))).toThrow(new TypeError("task must be a function"));
    expect(after).not.toHaveBeenCalled();
  });
});
