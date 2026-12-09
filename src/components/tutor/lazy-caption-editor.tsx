"use client";

// The only way to load the caption editor (plan task 5.2c). next/dynamic with ssr: false, which Next.js
// allows only in a Client Component, keeps the editor, and with it the player's container and the editor's
// views, reducer and preview, out of the tutor page's first bundle: the browser fetches them when a tutor
// first presses Edit on a language's row (the captions area already brings editTargetOf's module).
// tests/unit/lazy-caption-editor.test.ts holds this file to that form.
// While the chunk loads, a blank panel holds the dialog's place: no approved frame draws that moment, so
// it says nothing. !mt-0 undoes the wizard root's space-y-4, which would push a fixed box 16 px down.
import dynamic from "next/dynamic";

export const LazyCaptionEditor = dynamic(
  () => import("@/components/tutor/caption-editor").then((m) => m.CaptionEditor),
  {
    ssr: false,
    loading: () => <div aria-hidden="true" className="fixed inset-0 z-[100] !mt-0 bg-background" />,
  },
);
