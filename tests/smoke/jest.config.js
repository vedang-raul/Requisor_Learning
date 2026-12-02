const path = require("node:path");
const { jest: root } = require("../../package.json");

// The smoke run's own Jest config (plan task 1.13), used only by npm run test:media-smoke. The
// root config matches tests/unit alone, so npm test never starts a paid run. This one matches
// tests/smoke alone, and borrows the root's transform and @/ mapping so both compile alike.
module.exports = {
  rootDir: path.join(__dirname, "..", ".."),
  testEnvironment: "node",
  transform: root.transform,
  moduleNameMapper: root.moduleNameMapper,
  testMatch: ["<rootDir>/tests/smoke/**/*.test.ts"],
};
