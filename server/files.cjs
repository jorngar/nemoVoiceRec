// Small file helpers for the web server. Everything it writes is readable by its own account
// only, and replaced in one step so a crash never leaves half a file.
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

const PRIVATE = { mode: 0o600 };
const temporary = (file) => `${file}.${crypto.randomUUID()}.tmp`;
function writeJSONSync(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = temporary(file);
  fs.writeFileSync(temp, JSON.stringify(value), PRIVATE);
  fs.renameSync(temp, file);
}
async function writeJSON(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = temporary(file);
  await fsp.writeFile(temp, JSON.stringify(value), PRIVATE);
  await fsp.rename(temp, file);
}
const readJSON = async (file, fallback) => {
  try {
    return JSON.parse(await fsp.readFile(file, "utf8"));
  } catch (error) {
    if (fallback !== undefined && error.code === "ENOENT") return fallback;
    throw error;
  }
};
// An error meant for the person using Voices, with its HTTP status.
class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
module.exports = { PRIVATE, writeJSONSync, writeJSON, readJSON, Problem };
