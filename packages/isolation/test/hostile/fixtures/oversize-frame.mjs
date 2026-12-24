// ISO-06 hostile fixture: answer a request with a frame over the size cap.
export function createHostilePlugin(ctx) {
  const bytes = Number(ctx.config?.bytes ?? 2 * 1024 * 1024);
  return {
    activate() {},
    deactivate() {},
    flood() {
      return { payload: "y".repeat(bytes) };
    },
  };
}
