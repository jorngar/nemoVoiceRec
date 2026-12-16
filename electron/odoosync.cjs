// The Speakers tab's "Sync with Odoo": finds contacts for the voices in a recording, then
// does what the user reviewed. Shared by the desktop app and the web server. The key is
// unlocked here for each request and never sent to the window.
const { odooClient, contactURL } = require("./odoo.cjs");

const personName = (value) =>
  typeof value === "string"
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120)
    : "";
// connections: a connectionStore. read(id) and change(id, edit) reach the recordings.
function odooSync({ connections, read, change, fetchImpl }) {
  const odooFor = async (connectionId) => {
    const { connection, secret } = await connections.unlock(String(connectionId));
    if (connection.kind !== "odoo")
      throw new Error("That connection is not an Odoo connection.");
    return { connection, odoo: odooClient(connection, secret, fetchImpl) };
  };
  return {
    // Contacts whose name matches each of the given names, in the same order.
    async find(connectionId, names) {
      if (!Array.isArray(names) || names.length > 12)
        throw new Error("Invalid names");
      const { odoo } = await odooFor(connectionId);
      const found = [];
      for (const name of names.map(personName))
        found.push(name ? await odoo.find(name) : []);
      return found;
    },
    // Does what the user reviewed, voice by voice: links an existing contact or creates
    // one, and logs the prepared note on it. A failure on one voice does not stop the
    // others. The links are kept with the recording so the next sync starts from them.
    async apply(connectionId, recordingId, steps) {
      if (!Array.isArray(steps) || steps.length > 12)
        throw new Error("Invalid changes");
      const item = await read(recordingId);
      for (const step of steps) {
        const speaker = String(step?.speaker || "");
        if (
          !speaker.startsWith("speaker_") ||
          !Object.hasOwn(item.speakers || {}, speaker)
        )
          throw new Error("Invalid speaker");
      }
      const { connection, odoo } = await odooFor(connectionId);
      const results = [],
        linked = {};
      for (const step of steps) {
        const speaker = step.speaker;
        const existing = Number.isInteger(step.contact) && step.contact > 0;
        const name = personName(existing ? step.contactName : step.create);
        const note = typeof step.note === "string" ? step.note.slice(0, 20000) : "";
        try {
          if (!existing && !name) throw new Error("A new contact needs a name.");
          const id = existing ? step.contact : await odoo.create(name);
          if (note.trim()) await odoo.note(id, note);
          linked[speaker] = {
            id,
            name: name || `#${id}`,
            ...(note.trim() ? { noted: new Date().toISOString() } : {}),
          };
          results.push({ speaker, ok: true, id, created: !existing, noted: !!note.trim() });
        } catch (error) {
          results.push({ speaker, ok: false, error: error.message });
        }
      }
      const recording = Object.keys(linked).length
        ? await change(recordingId, (latest) => {
            const before =
              latest.odoo?.connection === connection.id ? latest.odoo.contacts : {};
            latest.odoo = {
              connection: connection.id,
              contacts: { ...before, ...linked },
            };
          })
        : await read(recordingId);
      return { recording, results };
    },
    // A contact's page: only an address built from the saved connection.
    async address(connectionId, contactId) {
      if (!Number.isInteger(contactId) || contactId <= 0)
        throw new Error("Invalid contact");
      const connection = (await connections.list()).find(
        (c) => c.id === connectionId && c.kind === "odoo",
      );
      if (!connection) throw new Error("That Odoo connection no longer exists.");
      return contactURL(connection, contactId);
    },
  };
}
module.exports = { odooSync };
