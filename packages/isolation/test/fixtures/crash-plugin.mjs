// ISO-05 fixture: a plugin that takes its child process down with it.
export function createCrashPlugin() {
  let calls = 0;
  return {
    activate() {},
    deactivate() {},
    crash() {
      process.exit(7);
    },
    ping() {
      calls += 1;
      return { pong: calls };
    },
  };
}
