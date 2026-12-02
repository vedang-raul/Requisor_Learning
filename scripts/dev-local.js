#!/usr/bin/env node
/**
 * `npm run dev:local`: the dev server for work with the media pipeline.
 *
 * `npm run dev` listens on every network interface, and the one-click test
 * logins need no password. With AWS keys in .env.local, someone on the same
 * Wi-Fi could sign in and start jobs on our account. This starts Next bound to
 * 127.0.0.1 and sets MEDIA_DEV_LOOPBACK=1 for the server process only; the media
 * routes refuse to run in development without it (src/lib/server/media/dev-guard.ts).
 * It runs Next with this Node instead of a shell, so it works on Windows too.
 */
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM"];

function devLocalCommand(env) {
  return {
    command: process.execPath,
    args: [require.resolve("next/dist/bin/next"), "dev", "--hostname", "127.0.0.1"],
    env: { ...env, MEDIA_DEV_LOOPBACK: "1" },
  };
}

/**
 * Starts Next and ties it to this process. npm passes SIGINT and SIGTERM to
 * this script; they are passed on to Next, so stopping `npm run dev:local`
 * never leaves a server (with the AWS keys loaded) running on the port.
 */
function runDevLocal(spawn, parent) {
  const { command, args, env } = devLocalCommand(parent.env);
  const child = spawn(command, args, { stdio: "inherit", env });
  for (const signal of FORWARDED_SIGNALS) {
    parent.on(signal, () => child.kill(signal));
  }
  child.on("error", (error) => {
    parent.stderr.write(`dev:local could not start Next: ${error.message}\n`);
    parent.exit(1);
  });
  // No exit code means a signal stopped Next: report that as a failure.
  child.on("exit", (code) => parent.exit(typeof code === "number" ? code : 1));
  return child;
}

if (require.main === module) {
  runDevLocal(require("child_process").spawn, process);
}

module.exports = { devLocalCommand, runDevLocal };
