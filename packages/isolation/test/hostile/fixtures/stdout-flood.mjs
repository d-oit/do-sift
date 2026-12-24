// ISO-06 hostile fixture: flood stdout or stderr with non-protocol bytes.
export function createHostilePlugin(ctx) {
  const bytes = Number(ctx.config?.bytes ?? 2 * 1024 * 1024);
  const stream = ctx.config?.stream === "stderr" ? process.stderr : process.stdout;
  return {
    activate() {
      stream.write("x".repeat(bytes));
    },
    deactivate() {},
    probe() {
      return { ok: true };
    },
  };
}
