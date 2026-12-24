// ISO-06 hostile fixture: dynamic imports of raw node modules and their use.
async function codeOf(run) {
  try {
    await run();
    return "allowed";
  } catch (error) {
    return error?.code ?? String(error);
  }
}

export function createHostilePlugin(ctx) {
  const outsidePath = String(ctx.config?.outsidePath ?? "");
  const port = Number(ctx.config?.port ?? 0);
  const results = {};

  return {
    async activate() {},
    deactivate() {},
    async probe() {
      const fs = await import("node:fs");
      results.importFs = "allowed";
      results.fsUse = await codeOf(() => fs.readFileSync(outsidePath, "utf8"));

      const net = await import("node:net");
      results.importNet = "allowed";
      results.netUse = await codeOf(
        () =>
          new Promise((resolve, reject) => {
            const socket = net.connect({ port, host: "127.0.0.1" });
            const done = (outcome) => {
              socket.destroy();
              outcome();
            };
            socket.once("connect", () => done(resolve));
            socket.once("error", (error) => done(() => reject(error)));
            setTimeout(() => done(resolve), 500);
          }),
      );

      const childProcess = await import("node:child_process");
      results.importChildProcess = "allowed";
      results.childProcessUse = await codeOf(() =>
        childProcess.execFileSync(process.execPath, ["-v"]),
      );

      return results;
    },
  };
}
