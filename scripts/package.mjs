// Packages the desktop app with electron-builder: `node scripts/package.mjs --mac|--win|--linux`.
// Machine-specific settings (e.g. ELECTRON_CACHE / ELECTRON_BUILDER_CACHE on another drive)
// can live in an untracked .env.local; see .env.example.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

if (existsSync(".env.local"))
  for (const line of readFileSync(".env.local", "utf8").split("\n")) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && !(match[1] in process.env))
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }

const targets = {
  "--mac": ["--mac", "dmg"],
  "--win": ["--win", "nsis", "--x64", "--arm64"],
  "--win-dir": ["--win", "dir", "--x64"],
  "--linux": ["--linux", "deb", "--x64", "--arm64"],
};
const target = targets[process.argv[2]];
if (!target) {
  console.error(`Usage: node scripts/package.mjs ${Object.keys(targets).join("|")}`);
  process.exit(1);
}
// Without a Developer ID certificate (CSC_LINK or CSC_NAME), electron-builder skips signing
// and leaves only the linker's signature on the main binary, which macOS reports as a
// damaged app once downloaded. Sign the whole bundle ad hoc instead, without the hardened
// runtime (that is only needed for notarization): people then get "Apple could not verify"
// and can open it from System Settings → Privacy & Security.
const adHoc =
  process.argv[2] === "--mac" && !process.env.CSC_LINK && !process.env.CSC_NAME
    ? ["-c.mac.identity=-", "-c.mac.hardenedRuntime=false"]
    : [];
// Never publish from here: the release workflow (.github/workflows/release.yml) does that with gh.
const result = spawnSync("npx", ["electron-builder", ...target, ...adHoc, "--publish", "never"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
process.exit(result.status ?? 1);
