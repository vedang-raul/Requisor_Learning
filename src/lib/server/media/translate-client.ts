// The app's Translate client (FB-LANGS design 3.5). Built lazily, once per settings object, only while
// translation is on, and kept out of clients.ts, which builds every other client for every route that loads
// it: so the learner's playback and upload routes never load the Translate package. Only the translation run
// sends with it. The core pins the client to Translate's one Region (translate.ts).
import { createTranslateClient, type TranslateSender } from "@/lib/media/translate";
import { getMediaSettings, type MediaSettings } from "./settings";

let built: { readonly settings: MediaSettings; readonly client: TranslateSender } | undefined;

/**
 * The Translate client from the core's createTranslateClient, as a frozen object with send alone, so no
 * caller can change its middleware. Refused while translation is off, including while a setting that
 * conflicts with it reads it as off (design 3.5), even after a client was built.
 */
export function translateClient(): TranslateSender {
  const settings = getMediaSettings();
  if (settings === null || !settings.media.translateCaptions) throw new Error("The Translate client needs MEDIA_CAPTION_TRANSLATE=on");
  // getMediaSettings keeps its first settings for the process, so in a running server this builds once.
  if (built === undefined || built.settings !== settings) {
    const client = createTranslateClient(settings.media);
    built = { settings, client: Object.freeze({ send: client.send.bind(client) }) };
  }
  return built.client;
}
