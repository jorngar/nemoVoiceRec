// Encrypts the keys of people's connections on the server (AES-256-GCM). The key is made on
// first use and kept in secret.key beside the accounts, readable by the server only: it
// protects a copied library or a stray backup of one, not a server someone has taken over.
// Each secret is bound to its owner, so one person's can't be passed off as another's.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function createVault({ directory }) {
  const file = path.join(directory, "secret.key");
  function key() {
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, crypto.randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    return Buffer.from(fs.readFileSync(file, "utf8"), "base64");
  }
  return (owner) => ({
    available: () => true,
    encrypt(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv).setAAD(Buffer.from(owner));
      const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64");
    },
    decrypt(data) {
      const raw = Buffer.from(data, "base64");
      const decipher = crypto
        .createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12), { authTagLength: 16 })
        .setAAD(Buffer.from(owner))
        .setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    },
  });
}
module.exports = { createVault };
