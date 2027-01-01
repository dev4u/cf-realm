import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wranglerBin = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const generatedBindings = [
  ["REALM_ID", 16],
  ["REALM_TOKEN", 32],
];

function runWrangler(args, capture = false) {
  return spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: root,
    encoding: "utf8",
    env: process.env,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
}

function parseJsonOutput(text, kind) {
  const start = text.search(kind === "array" ? /\[/ : /\{/);
  if (start < 0) {
    throw new Error(`Unexpected wrangler output: ${text.trim()}`);
  }
  return JSON.parse(text.slice(start));
}

function readExistingBindings() {
  const status = runWrangler(["deployments", "status", "--json"], true);
  if (status.status !== 0) {
    const output = `${status.stdout}\n${status.stderr}`;
    if (/has no deployments|not found|does not exist/i.test(output)) {
      return { bindings: {}, secrets: [] };
    }
    throw new Error(`Failed to read the current deployment:\n${output.trim()}`);
  }

  const deployment = parseJsonOutput(status.stdout, "object");
  const versionIds = (deployment.versions ?? [])
    .map((entry) => entry.version_id ?? entry.id)
    .filter(Boolean);
  const bindings = {};
  for (const versionId of versionIds) {
    const view = runWrangler(["versions", "view", versionId, "--json"], true);
    if (view.status !== 0) {
      throw new Error(`Failed to inspect version ${versionId}:\n${`${view.stdout}\n${view.stderr}`.trim()}`);
    }
    const version = parseJsonOutput(view.stdout, "object");
    for (const binding of version.resources?.bindings ?? []) {
      if (binding.type === "plain_text" && binding.name && typeof binding.text === "string") {
        bindings[binding.name] = binding.text;
      }
    }
  }

  const secretsResult = runWrangler(["secret", "list"], true);
  if (secretsResult.status !== 0) {
    throw new Error(`Failed to list secrets:\n${`${secretsResult.stdout}\n${secretsResult.stderr}`.trim()}`);
  }
  const secrets = parseJsonOutput(secretsResult.stdout, "array").map((entry) => entry.name);
  return { bindings, secrets };
}

function main() {
  const { bindings, secrets } = readExistingBindings();
  const generated = {};
  const varArgs = [];

  for (const [name, byteLength] of generatedBindings) {
    if (bindings[name]) {
      continue;
    }
    if (secrets.includes(name)) {
      throw new Error(
        `${name} is currently configured as a Secret. Secret values cannot be read or converted automatically. ` +
          `Delete the ${name} Secret in the Cloudflare dashboard and redeploy to store it as a plain-text variable.`,
      );
    }
    const value = randomBytes(byteLength).toString("hex");
    generated[name] = value;
    varArgs.push("--var", `${name}:${value}`);
  }

  const deploy = runWrangler(["deploy", ...varArgs, ...process.argv.slice(2)]);
  if (deploy.error) {
    throw deploy.error;
  }
  if (deploy.status !== 0) {
    process.exit(deploy.status ?? 1);
  }

  for (const [name, value] of Object.entries(generated)) {
    console.log(`First deploy generated ${name}=${value}`);
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
