/**
 * Offline release pin agreement (first-party sensor entrypoint).
 * Mirrors scripts/check-release-preflight.sh (upstream rust-pack scaffold,
 * Node-adapted): VERSION == package.json version == CHANGELOG entry, tag
 * absent. Never tags, pushes, publishes, or touches the network.
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const ROOT = process.cwd();

function main(): number {
  const errors: string[] = [];
  let pinned = "";
  try {
    pinned = readFileSync(join(ROOT, "VERSION"), "utf8").trim();
  } catch {
    errors.push("VERSION file missing");
  }
  if (!/^\d+\.\d+\.\d+$/.test(pinned))
    errors.push(`VERSION "${pinned}" is not plain MAJOR.MINOR.PATCH`);

  let pkgVersion = "";
  try {
    pkgVersion = (
      JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version?: unknown }
    ).version as string;
  } catch {
    // reported below: a missing or unparsable manifest is the same failure
  }
  if (typeof pkgVersion !== "string" || pkgVersion === "") {
    errors.push("package.json version unreadable");
  } else if (pinned && pkgVersion !== pinned) {
    errors.push(`VERSION "${pinned}" != package.json "${pkgVersion}"`);
  }

  try {
    const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
    if (pinned && !changelog.includes(`## [${pinned}]`)) {
      errors.push(`CHANGELOG.md has no "## [${pinned}]" entry`);
    }
  } catch {
    errors.push("CHANGELOG.md unreadable");
  }

  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/v${pinned}`], {
      cwd: ROOT,
      stdio: "ignore",
    });
    errors.push(`tag v${pinned} already exists locally`);
  } catch {
    // absent tag = expected; execFileSync throws on non-zero exit
  }

  if (errors.length > 0) {
    console.error(`release-preflight: FAIL (${errors.length})`);
    for (const e of errors) console.error(`  ${e}`);
    return 1;
  }
  console.log(`release-preflight: PASS (VERSION ${pinned} pins agree)`);
  return 0;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("release-preflight.ts") ||
    process.argv[1].endsWith("release-preflight.js"));

if (isEntrypoint) process.exit(main());
