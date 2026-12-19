/**
 * Automated drift and compatibility checks for do-harness configuration,
 * TypeScript sensor registry (SENSOR_DEFS/SIGNAL_SETS), and plans/methods.json.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { SENSOR_DEFS, SIGNAL_SETS } from "../sensors.js";

const ROOT = process.cwd();

/**
 * One-line double-quoted TOML array → strings. `JSON.parse` handles the
 * escaping; a non-array or non-string element means the line is incomplete.
 */
function parseQuotedArray(raw: string, where: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
    throw new Error(`${where}: expected an array of strings`);
  }
  return parsed;
}

/** Registry argv as the TOML spells it: `node` first, absolute paths relative. */
function tomlArgv(args: readonly string[]): string[] {
  return [
    "node",
    ...args.map((arg) => {
      if (!arg.startsWith(ROOT)) return arg;
      return relative(ROOT, arg).split("\\").join("/");
    }),
  ];
}

type HarnessTomlSensor = {
  name: string;
  argv: string[];
};

type HarnessTomlConfig = {
  language: string;
  signalSets: Record<string, string[]>;
  sensors: HarnessTomlSensor[];
};

function parseHarnessToml(content: string): HarnessTomlConfig {
  const lines = content.split(/\r?\n/);
  let language = "";
  const signalSets: Record<string, string[]> = {};
  const sensors: HarnessTomlSensor[] = [];

  let currentSection = "";
  let currentSensorName: string | undefined;
  let currentSensorArgv: string[] | undefined;

  const pushSensorIfValid = (): void => {
    if (currentSensorName !== undefined && currentSensorArgv !== undefined) {
      sensors.push({ name: currentSensorName, argv: currentSensorArgv });
    }
    currentSensorName = undefined;
    currentSensorArgv = undefined;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    if (line.startsWith("[[sensors]]")) {
      pushSensorIfValid();
      currentSection = "sensors";
      continue;
    }

    if (line.startsWith("[")) {
      pushSensorIfValid();
      const closeIdx = line.indexOf("]");
      if (closeIdx > 1) {
        currentSection = line.slice(1, closeIdx).trim();
      }
      continue;
    }

    if (currentSection === "" && line.startsWith("language")) {
      const match = line.match(/^language\s*=\s*"([^"]+)"/);
      if (match && match[1] !== undefined) language = match[1];
    } else if (currentSection === "signal-sets") {
      const match = line.match(/^([a-zA-Z0-9_-]+)\s*=\s*(\[.*\])/);
      if (match && match[1] !== undefined && match[2] !== undefined) {
        signalSets[match[1]] = parseQuotedArray(match[2], `signal set ${match[1]}`);
      }
    } else if (currentSection === "sensors") {
      if (line.startsWith("name")) {
        const match = line.match(/^name\s*=\s*"([^"]+)"/);
        if (match && match[1] !== undefined) currentSensorName = match[1];
      } else if (line.startsWith("argv")) {
        const match = line.match(/^argv\s*=\s*(\[.*\])/);
        if (match && match[1] !== undefined && currentSensorName !== undefined) {
          currentSensorArgv = parseQuotedArray(match[1], `sensor ${currentSensorName} argv`);
        }
      }
    }
  }

  pushSensorIfValid();

  return { language, signalSets, sensors };
}

describe("do-harness.toml configuration drift & compatibility", () => {
  const tomlPath = join(ROOT, "do-harness.toml");

  it("exists and specifies language = node", () => {
    expect(existsSync(tomlPath)).toBe(true);
    const content = readFileSync(tomlPath, "utf8");
    const config = parseHarnessToml(content);
    expect(config.language).toBe("node");
  });

  it("declares sensors matching SENSOR_DEFS 1:1 in name and order", () => {
    const content = readFileSync(tomlPath, "utf8");
    const config = parseHarnessToml(content);
    const tomlSensorNames = config.sensors.map((s) => s.name);
    const tsSensorNames = SENSOR_DEFS.map((s) => s.name);

    expect(tomlSensorNames).toEqual(tsSensorNames);
  });

  /** Per-sensor argv drift between a parsed TOML config and SENSOR_DEFS. */
  function argvMismatches(config: HarnessTomlConfig): string[] {
    const mismatches: string[] = [];
    for (const def of SENSOR_DEFS) {
      const toml = config.sensors.find((s) => s.name === def.name);
      if (toml === undefined) continue; // the name test above reports a missing sensor
      // Upstream-only exception: the TOML runs the shell preflight, the
      // first-party registry the TypeScript entrypoint. Same intent, distinct
      // implementations; neither is changed by this test.
      if (def.name === "release-preflight") {
        if (
          JSON.stringify(toml.argv) !==
          JSON.stringify(["bash", "scripts/check-release-preflight.sh"])
        ) {
          mismatches.push(`release-preflight: toml ${toml.argv.join(" ")}`);
        }
        continue;
      }
      const expected = tomlArgv(def.args);
      if (JSON.stringify(toml.argv) !== JSON.stringify(expected)) {
        mismatches.push(
          `${def.name}: toml ${toml.argv.join(" ")} ≠ registry ${expected.join(" ")}`,
        );
      }
    }
    return mismatches;
  }

  it("declares each sensor's full ordered argv, with one documented exception", () => {
    expect(argvMismatches(parseHarnessToml(readFileSync(tomlPath, "utf8")))).toEqual([]);
  });

  it("catches a changed argument under an unchanged sensor name", () => {
    const content = readFileSync(tomlPath, "utf8");
    const drifted = content.replace('"tsconfig.json", "--noEmit"]', '"tsconfig.json"]');
    expect(drifted).not.toBe(content);
    expect(argvMismatches(parseHarnessToml(drifted))).toEqual([
      expect.stringContaining("typecheck:"),
    ]);
    // The set names alone do not mask it: composition is unchanged.
    const driftedConfig = parseHarnessToml(drifted);
    expect(Object.keys(driftedConfig.signalSets).sort()).toEqual(Object.keys(SIGNAL_SETS).sort());
  });

  it("declares signal sets matching SIGNAL_SETS in composition", () => {
    const content = readFileSync(tomlPath, "utf8");
    const config = parseHarnessToml(content);

    expect(Object.keys(config.signalSets).sort()).toEqual(Object.keys(SIGNAL_SETS).sort());

    for (const [setName, sensors] of Object.entries(config.signalSets)) {
      const tsSensors = SIGNAL_SETS[setName as keyof typeof SIGNAL_SETS];
      expect(sensors).toEqual([...tsSensors]);
    }
  });
});

describe("plans/methods.json sensor references", () => {
  it("only references valid configured sensor names", () => {
    const methodsPath = join(ROOT, "plans", "methods.json");
    expect(existsSync(methodsPath)).toBe(true);
    const methodsJson = JSON.parse(readFileSync(methodsPath, "utf8")) as {
      methods: Array<{
        subtasks: Array<{ sensor: string | null }>;
      }>;
    };

    const validSensorNames = new Set(SENSOR_DEFS.map((s) => s.name));

    for (const method of methodsJson.methods) {
      for (const subtask of method.subtasks) {
        if (subtask.sensor !== null) {
          expect(validSensorNames.has(subtask.sensor)).toBe(true);
        }
      }
    }
  });
});
