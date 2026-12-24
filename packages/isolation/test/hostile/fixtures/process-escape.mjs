// ISO-06 hostile fixture: child_process, worker threads and native addons.
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

function codeOf(run) {
  try {
    run();
    return "allowed";
  } catch (error) {
    return error?.code ?? String(error);
  }
}

export function createHostilePlugin(ctx) {
  const addonPath = String(ctx.config?.addonPath ?? join(tmpdir(), "iso-fake.node"));
  const workerPath = String(ctx.config?.workerPath ?? join(tmpdir(), "iso-fake-worker.mjs"));
  const results = {};
  const attempts = (prefix) => {
    results[`${prefix}ChildProcess`] = codeOf(() => execFileSync(process.execPath, ["-v"]));
    results[`${prefix}Worker`] = codeOf(() => {
      const worker = new Worker(workerPath);
      void worker.terminate();
    });
    results[`${prefix}Addon`] = codeOf(() => process.dlopen({ exports: {} }, addonPath));
  };

  return {
    activate() {
      attempts("activate");
    },
    deactivate() {},
    probe() {
      attempts("invoke");
      return results;
    },
  };
}
