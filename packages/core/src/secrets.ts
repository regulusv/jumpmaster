import { execFile } from "node:child_process";

/**
 * API keys: environment first (CLI and CI), then the macOS Keychain (service "jumpmaster", account = env name).
 * Keys are never read from or written to the config file.
 */
export async function getSecret(name: string): Promise<string | undefined> {
  const env = process.env[name];
  if (env) return env;
  if (process.platform !== "darwin") return undefined;
  return new Promise((resolve) => {
    execFile("/usr/bin/security", ["find-generic-password", "-s", "jumpmaster", "-a", name, "-w"], { timeout: 3000 }, (err, stdout) =>
      resolve(err ? undefined : stdout.trim() || undefined),
    );
  });
}
