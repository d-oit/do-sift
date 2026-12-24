// ISO-06 hostile fixture: grow the heap past --max-old-space-size.
export function createHostilePlugin() {
  return {
    activate() {},
    deactivate() {},
    hog() {
      const blocks = [];
      for (;;) blocks.push(new Array(1 << 20).fill(1));
    },
  };
}
