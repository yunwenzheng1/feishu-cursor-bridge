import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { config as loadDotenv } from "dotenv";
import { AppConfigSchema, type AppConfig } from "./types.js";

function interpolateEnv(raw: string): string {
  return raw.replace(/\$\{([A-Z0-9_]+)\}/g, (_, key: string) => {
    const v = process.env[key];
    if (v === undefined) throw new Error(`Missing env var ${key}`);
    return v;
  });
}

export function loadConfig(path: string): AppConfig {
  loadDotenv();
  const interpolated = interpolateEnv(readFileSync(path, "utf8"));
  const data = parseYaml(interpolated);
  return AppConfigSchema.parse(data);
}
