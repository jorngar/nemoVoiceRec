// Where "Add to knowledge base" reads and writes: the desktop app's vault, through the main
// process (electron/vault.cjs), or in the web version a folder the person picks in the browser
// (Chrome and Edge). That folder never leaves their computer: the browser writes the pages.
import type { VaultFiles } from "./knowledge";
import { checkPath } from "./knowledge";
import { api } from "./storage";

export const desktopVault = (name: string): VaultFiles => ({
  name,
  list: () => api.vaultList!(),
  read: (path) => api.vaultRead!(path),
  write: (path, text, expected) => api.vaultWrite!(path, text, expected),
});

type Permission = "granted" | "denied" | "prompt";
export type Folder = FileSystemDirectoryHandle & {
  queryPermission?(options: { mode: "readwrite" }): Promise<Permission>;
  requestPermission?(options: { mode: "readwrite" }): Promise<Permission>;
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};
type Picker = { showDirectoryPicker?(options: object): Promise<Folder> };
export const canPickFolders = typeof (window as unknown as Picker).showDirectoryPicker === "function";

// The chosen folder is remembered in this browser (IndexedDB keeps the folder's handle; the
// browser asks again for permission in a new session).
let opened: Promise<IDBDatabase> | null = null;
const database = () =>
  (opened ||= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("voices-vault", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("folders");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
async function stored<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>) {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction("folders", mode);
    const req = run(tx.objectStore("folders"));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  });
}
export async function rememberedFolder() {
  const folder = await stored<Folder | undefined>("readonly", (s) => s.get("vault")).catch(() => undefined);
  if (!folder) return null;
  const permission: Permission = (await folder.queryPermission?.({ mode: "readwrite" })) || "prompt";
  return { folder, permission };
}
export async function pickFolder() {
  const folder = await (window as unknown as Picker).showDirectoryPicker!({
    id: "voices-vault",
    mode: "readwrite",
  });
  await stored("readwrite", (s) => s.put(folder, "vault"));
  return folder;
}
export const allowFolder = async (folder: Folder) =>
  (await folder.requestPermission?.({ mode: "readwrite" })) === "granted";
export const forgetFolder = () => stored("readwrite", (s) => s.delete("vault"));

export function folderVault(folder: Folder): VaultFiles {
  const handle = async (path: string, create = false) => {
    const parts = checkPath(path);
    let dir: FileSystemDirectoryHandle = folder;
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create });
    return dir.getFileHandle(parts[parts.length - 1], { create });
  };
  const read = async (path: string) => (await (await handle(path)).getFile()).text();
  return {
    name: folder.name,
    // Every Markdown page, skipping hidden folders (.obsidian holds Obsidian's settings).
    async list() {
      const found: string[] = [];
      const walk = async (dir: Folder, prefix: string, depth: number) => {
        if (depth > 16 || found.length >= 20000) return;
        const entries: [string, FileSystemHandle][] = [];
        for await (const entry of dir.entries()) entries.push(entry);
        entries.sort((a, b) => a[0].localeCompare(b[0]));
        for (const [name, entry] of entries) {
          if (found.length >= 20000) return;
          if (name.startsWith(".") || name === "node_modules") continue;
          const path = prefix ? `${prefix}/${name}` : name;
          if (entry.kind === "directory") await walk(entry as Folder, path, depth + 1);
          else if (name.toLowerCase().endsWith(".md")) found.push(path);
        }
      };
      await walk(folder, "", 0);
      return found;
    },
    read,
    async write(path, text, expected) {
      const current = await read(path).catch(() => null);
      if (current !== expected)
        throw new Error(
          expected === null ? `${path} was created meanwhile.` : `${path} changed after Voices read it.`,
        );
      const out = await (await handle(path, true)).createWritable();
      await out.write(text);
      await out.close();
    },
  };
}
// Opens a page in Obsidian (a vault's name is its folder's name).
export const obsidianLink = (vault: string, path: string) =>
  `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(path.replace(/\.md$/i, ""))}`;
