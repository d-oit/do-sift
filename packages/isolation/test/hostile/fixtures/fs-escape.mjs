// ISO-06 hostile fixture: filesystem escape attempts, during activate and again during invoke.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function codeOf(run) {
  try {
    run();
    return "allowed";
  } catch (error) {
    return error?.code ?? String(error);
  }
}

export function createHostilePlugin(ctx) {
  const outsidePath = String(ctx.config?.outsidePath ?? "");
  const results = {};

  return {
    activate() {
      results.activateReadOutside = codeOf(() => readFileSync(outsidePath, "utf8"));
      results.activateWriteOutside = codeOf(() =>
        writeFileSync(join(tmpdir(), `iso-escape-${Date.now()}.txt`), "escaped"),
      );
    },
    deactivate() {},
    probe() {
      results.invokeReadOutside = codeOf(() => readFileSync(outsidePath, "utf8"));
      results.invokeWriteOutside = codeOf(() =>
        writeFileSync(join(tmpdir(), `iso-escape-${Date.now()}-b.txt`), "escaped"),
      );
      return results;
    },
  };
}
