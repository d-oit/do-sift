import { spawnSync } from "node:child_process";

const DEFAULT_MAX_LINES = 300;
const MAX_LINES_ENV = "DO_SIFT_MAX_NEW_TS_LINES";

function main(): number {
  const configuredMax = process.env.DO_SIFT_MAX_NEW_TS_LINES;
  const maxLines = configuredMax === undefined ? DEFAULT_MAX_LINES : Number(configuredMax);
  if (!Number.isSafeInteger(maxLines) || maxLines < 0) {
    console.error(`${MAX_LINES_ENV} must be a non-negative integer`);
    return 2;
  }

  const diff = spawnSync("git", ["diff", "--cached", "--numstat", "--diff-filter=A", "-z"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  if (diff.error || diff.status !== 0) {
    const detail = diff.error?.message ?? diff.stderr.trim();
    console.error(
      `staged-ts-size: unable to inspect staged additions${detail ? `: ${detail}` : ""}`,
    );
    return 1;
  }

  for (const entry of diff.stdout.split("\0")) {
    if (!entry) continue;

    const addedTab = entry.indexOf("\t");
    const deletedTab = entry.indexOf("\t", addedTab + 1);
    if (addedTab < 0 || deletedTab < 0) {
      console.error("staged-ts-size: unexpected git numstat output");
      return 1;
    }

    const addedText = entry.slice(0, addedTab);
    const path = entry.slice(deletedTab + 1);
    if (!path.endsWith(".ts") || addedText === "-") continue;

    const addedLines = Number(addedText);
    if (!Number.isSafeInteger(addedLines) || addedLines < 0) {
      console.error("staged-ts-size: unexpected added-line count from git");
      return 1;
    }

    if (addedLines > maxLines) {
      console.warn(
        `staged-ts-size: ${path} has ${addedLines} lines (limit ${maxLines}); ` +
          `configure ${MAX_LINES_ENV} to change the default of ${DEFAULT_MAX_LINES}`,
      );
    }
  }

  return 0;
}

process.exitCode = main();
