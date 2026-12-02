import { keyPlaceholderUrl } from "@/lib/media/key-url";
import { loose } from "./fixtures/errors";
import { RENDER_ID } from "./fixtures/lecture-v1-expected";
import { refusesField } from "./fixtures/s3";

// The HLS key URL a render's job writes into its playlists (plan step R, K7e). lecture-v1 puts it
// in the job and the playlist rewriter refuses any other, so both import it from here.

describe("keyPlaceholderUrl", () => {
  it("is the render's URL under the reserved .invalid domain, which never resolves", () => {
    expect(keyPlaceholderUrl(RENDER_ID)).toBe(`https://keys.alma41.invalid/${RENDER_ID}`);
    expect(new URL(keyPlaceholderUrl(RENDER_ID)).hostname.endsWith(".invalid")).toBe(true);
  });

  it.each([RENDER_ID.toUpperCase(), `${RENDER_ID}/x`, "", 5])("refuses a render id of %j", (renderId) => {
    expect(refusesField(() => keyPlaceholderUrl(loose<string>(renderId)), "renderId")).toBe(true);
  });
});
