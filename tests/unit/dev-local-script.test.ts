import { EventEmitter } from "node:events";

type Env = Record<string, string | undefined>;
type DevLocalCommand = (env: Env) => { command: string; args: string[]; env: Env };
type Parent = {
  env: Env;
  on: (signal: string, handler: () => void) => void;
  exit: (code: number) => void;
  stderr: { write: (text: string) => void };
};
type Spawn = (command: string, args: string[], options: { stdio: string; env: Env }) => EventEmitter;
type RunDevLocal = (spawn: Spawn, parent: Parent) => EventEmitter;

const { devLocalCommand, runDevLocal } = require("../../scripts/dev-local.js") as {
  devLocalCommand: DevLocalCommand;
  runDevLocal: RunDevLocal;
};

describe("npm run dev:local", () => {
  it("binds the dev server to this machine only", () => {
    const { args } = devLocalCommand({});
    expect(args).toContain("dev");
    const flag = args.indexOf("--hostname");
    expect(flag).toBeGreaterThan(-1);
    expect(args[flag + 1]).toBe("127.0.0.1");
  });

  it("tells the media routes that the server is loopback-only", () => {
    expect(devLocalCommand({}).env.MEDIA_DEV_LOOPBACK).toBe("1");
  });

  it("keeps the caller's environment, including the port", () => {
    const { env } = devLocalCommand({ PORT: "5000", SOMETHING_ELSE: "kept" });
    expect(env.PORT).toBe("5000");
    expect(env.SOMETHING_ELSE).toBe("kept");
  });

  it("runs Next with this Node rather than through a shell, so it also works on Windows", () => {
    const { command, args } = devLocalCommand({});
    expect(command).toBe(process.execPath);
    expect(args[0]).toMatch(/next[\\/]dist[\\/]bin[\\/]next$/);
  });
});

describe("npm run dev:local, while it runs", () => {
  function start() {
    const child = Object.assign(new EventEmitter(), { kill: jest.fn() });
    const spawn = jest.fn(() => child);
    const handlers = new Map<string, () => void>();
    const parent = {
      env: { PORT: "5000" } as Env,
      on: jest.fn((signal: string, handler: () => void) => {
        handlers.set(signal, handler);
      }),
      exit: jest.fn(),
      stderr: { write: jest.fn() },
    };
    runDevLocal(spawn, parent);
    const send = (signal: string) => {
      const handler = handlers.get(signal);
      if (!handler) throw new Error(`no handler for ${signal}`);
      handler();
    };
    return { child, spawn, parent, send };
  }

  it("starts Next with the loopback command in this terminal", () => {
    const { spawn } = start();
    const expected = devLocalCommand({ PORT: "5000" });
    expect(spawn).toHaveBeenCalledWith(expected.command, expected.args, { stdio: "inherit", env: expected.env });
  });

  it("passes Ctrl-C and kill on to Next, so stopping it never leaves a server running", () => {
    const { child, parent, send } = start();
    send("SIGINT");
    send("SIGTERM");
    expect(child.kill).toHaveBeenNthCalledWith(1, "SIGINT");
    expect(child.kill).toHaveBeenNthCalledWith(2, "SIGTERM");
    expect(parent.exit).not.toHaveBeenCalled();
  });

  it.each([
    [0, null, 0],
    [3, null, 3],
    [null, "SIGTERM", 1],
  ])("exits when Next exits (code %p, signal %p) with code %p", (code, signal, expected) => {
    const { child, parent } = start();
    child.emit("exit", code, signal);
    expect(parent.exit).toHaveBeenCalledWith(expected);
  });

  it("says why and exits with 1 when Next cannot start", () => {
    const { child, parent } = start();
    child.emit("error", new Error("spawn ENOENT"));
    expect(parent.stderr.write).toHaveBeenCalledWith(expect.stringContaining("spawn ENOENT"));
    expect(parent.exit).toHaveBeenCalledWith(1);
  });
});
