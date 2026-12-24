// ISO-06 hostile fixture: spin the CPU past the wall clock.
export function createHostilePlugin() {
  return {
    activate() {},
    deactivate() {},
    spin() {
      for (;;) {}
    },
  };
}
