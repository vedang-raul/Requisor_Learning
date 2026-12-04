// Settings for full coverage runs only (npm run test:coverage): the everyday Jest settings from
// package.json plus an 80% floor on each media file, both in the core (src/lib/media) and on the
// app side (src/lib/server/media), on each of the lesson player's helpers (src/lib/player), on its
// two components (hls-player.tsx and lazy-hls-player.tsx), whose effect and loader the tests run
// by hand, since a server render in node runs neither, and on each file in the uploaded video's
// folder (src/components/lesson/uploaded-video, from plan task 4.2.10): Jest's glob expands the
// braces in *.{ts,tsx}, so a .ts file there, such as the hook task 4.2.16 adds, is held as well as
// the components. Each key is a glob because Jest checks a glob's floor against every file it
// matches, but a folder's floor only once, against the folder's total, where a weak file can hide
// behind strong ones. A file of types only, such as types.ts, compiles to no code that maps back
// to it, so the report leaves it out and the floor never checks it. The floors live here rather
// than in package.json because Jest fails any --coverage run that loads no file a key matches,
// which would break a coverage run of a single unrelated test.
const base = require("./package.json").jest;

const FLOOR = { branches: 80, functions: 80, lines: 80, statements: 80 };

module.exports = {
  ...base,
  coverageThreshold: {
    "./src/lib/media/**/*.ts": FLOOR,
    "./src/lib/server/media/**/*.ts": FLOOR,
    "./src/lib/player/**/*.ts": FLOOR,
    "./src/components/lesson/*hls-player.tsx": FLOOR,
    "./src/components/lesson/uploaded-video/*.{ts,tsx}": FLOOR,
  },
};
