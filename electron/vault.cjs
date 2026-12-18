// The user's Obsidian vault, for "Add to knowledge base" in the desktop app. The window decides
// what to write, so every path is checked again here: only Markdown files, only inside the
// vault, never in hidden folders (.obsidian holds the plugins and settings Obsidian runs), and
// a page that changed since the window read it is not overwritten.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_FILES = 20000;
const MAX_SIZE = 4 * 1024 * 1024;
const MAX_DEPTH = 16;

// Where Obsidian keeps its list of vaults on each system.
function obsidianConfigs({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  if (platform === "darwin")
    return [path.join(home, "Library", "Application Support", "obsidian", "obsidian.json")];
  if (platform === "win32")
    return [path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "obsidian", "obsidian.json")];
  return [
    path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "obsidian", "obsidian.json"),
    path.join(home, ".var", "app", "md.obsidian.Obsidian", "config", "obsidian", "obsidian.json"),
    path.join(home, "snap", "obsidian", "current", ".config", "obsidian", "obsidian.json"),
  ];
}
// The vaults Obsidian knows on this computer, the open one first.
async function knownVaults(options) {
  const found = [];
  for (const config of obsidianConfigs(options)) {
    let data;
    try {
      data = JSON.parse(await fs.readFile(config, "utf8"));
    } catch {
      continue;
    }
    for (const vault of Object.values(data?.vaults || {})) {
      if (typeof vault?.path !== "string" || !path.isAbsolute(vault.path)) continue;
      if (found.some((f) => f.path === vault.path)) continue;
      try {
        if (!(await fs.stat(vault.path)).isDirectory()) continue;
      } catch {
        continue;
      }
      found.push({ path: vault.path, name: path.basename(vault.path), open: !!vault.open, ts: Number(vault.ts) || 0 });
    }
  }
  return found
    .sort((a, b) => Number(b.open) - Number(a.open) || b.ts - a.ts)
    .map(({ path: where, name, open }) => ({ path: where, name, open }));
}
// A vault-relative path the window may use: "folder/Page.md", no hidden or parent parts.
function parts(relative) {
  if (
    typeof relative !== "string" ||
    relative.length > 1000 ||
    /[\\\0]/.test(relative) ||
    !relative.toLowerCase().endsWith(".md")
  )
    throw new Error("That isn't a page in the vault.");
  const list = relative.split("/");
  if (list.some((p) => !p || p === "." || p === ".." || p.startsWith(".") || p.length > 255))
    throw new Error("That isn't a page in the vault.");
  return list;
}
class Changed extends Error {}
// Reading and writing pages in one vault folder.
function vaultFiles(root) {
  let real = null;
  const realRoot = async () => (real ||= await fs.realpath(root));
  const within = async (target) => {
    const top = await realRoot();
    const resolved = await fs.realpath(target);
    if (resolved !== top && !resolved.startsWith(top + path.sep))
      throw new Error("That page is outside the vault.");
    return resolved;
  };
  // The deepest folder of `relative` that exists already must be inside the vault.
  const checkFolders = async (list) => {
    let folder = root;
    await within(folder);
    for (const part of list.slice(0, -1)) {
      const next = path.join(folder, part);
      try {
        await within(next);
      } catch (error) {
        if (error.code === "ENOENT") return;
        throw error;
      }
      folder = next;
    }
  };
  return {
    name: path.basename(root),
    root,
    // Every Markdown page, skipping hidden folders and links that lead elsewhere.
    async list() {
      const found = [];
      const walk = async (folder, prefix, depth) => {
        if (depth > MAX_DEPTH || found.length >= MAX_FILES) return;
        let entries;
        try {
          entries = await fs.readdir(folder, { withFileTypes: true });
        } catch {
          return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (found.length >= MAX_FILES) return;
          if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.isSymbolicLink()) continue;
          const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) await walk(path.join(folder, entry.name), relative, depth + 1);
          else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) found.push(relative);
        }
      };
      await walk(await realRoot(), "", 0);
      return found;
    },
    async read(relative) {
      const full = await within(path.join(root, ...parts(relative)));
      const stat = await fs.stat(full);
      if (!stat.isFile()) throw new Error("That isn't a page in the vault.");
      if (stat.size > MAX_SIZE) throw new Error(`${relative} is too large to read.`);
      return fs.readFile(full, "utf8");
    },
    // `expected`: the text the window read, or null for a page that must not exist yet.
    async write(relative, text, expected) {
      const list = parts(relative);
      if (typeof text !== "string" || text.length > MAX_SIZE) throw new Error("That page is too large.");
      await checkFolders(list);
      const full = path.join(root, ...list);
      const folder = path.dirname(full);
      await fs.mkdir(folder, { recursive: true });
      await within(folder);
      if (expected === null) {
        try {
          await fs.writeFile(full, text, { flag: "wx" });
        } catch (error) {
          if (error.code === "EEXIST") throw new Changed(`${relative} was created meanwhile.`);
          throw error;
        }
        return;
      }
      if (typeof expected !== "string") throw new Error("Invalid change.");
      const current = await fs.readFile(await within(full), "utf8");
      if (current !== expected) throw new Changed(`${relative} changed after Voices read it.`);
      const temporary = path.join(folder, `.voices-${crypto.randomBytes(6).toString("hex")}.tmp`);
      try {
        await fs.writeFile(temporary, text, { flag: "wx" });
        await fs.rename(temporary, full);
      } finally {
        await fs.rm(temporary, { force: true });
      }
    },
  };
}
// The link that opens a page in Obsidian (the vault's name is its folder's name).
const obsidianLink = (vaultName, relative) =>
  `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(parts(relative).join("/").replace(/\.md$/i, ""))}`;
module.exports = { knownVaults, obsidianConfigs, vaultFiles, obsidianLink, Changed };
