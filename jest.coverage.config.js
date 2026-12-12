// Settings for full coverage runs only (npm run test:coverage): the everyday Jest settings from
// package.json plus an 80% floor on each media file, both in the core (src/lib/media) and on the
// app side (src/lib/server/media), on each of the lesson player's helpers (src/lib/player), on its
// two components (hls-player.tsx and lazy-hls-player.tsx), whose effect and loader the tests run
// by hand, since a server render in node runs neither, and on each file in the uploaded video's
// folder (src/components/lesson/uploaded-video, from plan task 4.2.10): Jest's glob expands the
// braces in *.{ts,tsx}, so a .ts file there, such as the hook task 4.2.16 adds, is held as well as
// the components. The learner's control bar's folder (src/components/lesson/player-bar, the
// owner's mock of 11 Dec, option B) is held the same way. Each key is a glob because Jest checks a
// glob's floor against every file it matches, but a folder's floor only once, against the
// folder's total, where a weak file can hide behind strong ones. A file of types only, such as
// types.ts, compiles to no code that maps back to it, so the report leaves it out and the floor
// never checks it. The floors live here rather than in package.json because Jest fails any
// --coverage run that loads no file a key matches, which would break a coverage run of a single
// unrelated test.
//
// The captions code has floors of its own (plan Q9, decision 32), set a little under today's
// numbers so it cannot quietly lose its tests: 98% on each captions helper (src/lib/captions) and
// on each of the tutor's caption components (src/components/tutor/*caption*.tsx: caption-editor,
// caption-editor-views, caption-language-settings, lazy-caption-editor and lesson-captions), except
// 95% on the components' functions, since caption-editor.tsx's stood at 96.42% on 10 Dec 2026.
// core-boundary.test.ts pins the five components, so a new caption component joins the floor on
// purpose, not by its name.
const base = require("./package.json").jest;

const FLOOR = { branches: 80, functions: 80, lines: 80, statements: 80 };
const CAPTIONS_FLOOR = { branches: 98, functions: 98, lines: 98, statements: 98 };
const CAPTION_COMPONENTS_FLOOR = { branches: 98, functions: 95, lines: 98, statements: 98 };

module.exports = {
  ...base,
  coverageThreshold: {
    "./src/lib/media/**/*.ts": FLOOR,
    "./src/lib/server/media/**/*.ts": FLOOR,
    "./src/lib/player/**/*.ts": FLOOR,
    "./src/components/lesson/*hls-player.tsx": FLOOR,
    "./src/components/lesson/uploaded-video/*.{ts,tsx}": FLOOR,
    "./src/components/lesson/player-bar/*.{ts,tsx}": FLOOR,
    "./src/lib/captions/**/*.ts": CAPTIONS_FLOOR,
    "./src/components/tutor/*caption*.tsx": CAPTION_COMPONENTS_FLOOR,
  },
};
