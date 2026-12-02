import { createS3Client } from "@/lib/media/s3-client";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { handlerSettings } from "./fixtures/http-handler";
import { capturingHandler } from "./fixtures/s3";

// The handlerSettings helper of fixtures/http-handler.ts. It reads a field the SDK keeps for
// itself, so a handler without that field, as after an SDK upgrade that moves it, must fail with
// the helper's own message rather than hand the network-limit tests nothing to compare.

describe("handlerSettings", () => {
  it("fails with its own message for a handler that keeps no settings, such as an injected one", async () => {
    const client = createS3Client(TEST_MEDIA_CONFIG, { requestHandler: capturingHandler().handler });
    await expect(handlerSettings(client)).rejects.toThrow("the client's requestHandler keeps no settings");
  });
});
