// ISO-05 fixture: a plugin that never yields, to prove the wall clock kills it.
export function createSpinPlugin() {
  return {
    activate() {},
    deactivate() {},
    spin() {
      for (;;) {}
    },
  };
}
