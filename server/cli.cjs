// Manages the web version from the server's command line:
//   node server/cli.cjs add ana@example.com [--name "Ana Ruiz"] [--admin]
//   node server/cli.cjs link ana@example.com      a new one-time link (forgotten password)
//   node server/cli.cjs list
//   node server/cli.cjs install-transcription     the speech engine and models, 1.5 GB
// VOICES_DATA and VOICES_URL (the public address, for complete links) as for the server.
const path = require("node:path");
const { createAuth } = require("./auth.cjs");

process.umask(0o077);
const data = path.resolve(process.env.VOICES_DATA || path.join(__dirname, "..", ".runtime/web"));
const [command, email, ...rest] = process.argv.slice(2);
const option = (name) => {
  const i = rest.indexOf(name);
  return i < 0 ? undefined : rest[i + 1];
};
const site = (process.env.VOICES_URL || "http://localhost:8080").replace(/\/+$/, "");
const tell = (link) =>
  console.log(`Open this link to choose a password (works once, for 7 days):\n\n  ${site}/#link=${link}\n`);

async function main() {
  const auth = createAuth({ directory: data });
  if (command === "add" && email) {
    const { user, link } = auth.add({ email, name: option("--name"), admin: rest.includes("--admin") });
    console.log(`Added ${user.email}${user.admin ? " as an administrator" : ""}.`);
    return tell(link);
  }
  if (command === "link" && email) {
    const user = auth.people().find((u) => u.email === email.trim().toLowerCase());
    if (!user) throw new Error(`Nobody has an account with ${email}.`);
    return tell(auth.createLink(user.id));
  }
  if (command === "list") {
    const people = auth.people();
    if (!people.length) console.log("Nobody has an account yet.");
    for (const u of people)
      console.log(`${u.email}  ${u.name}${u.admin ? "  administrator" : ""}${u.ready ? "" : "  (hasn't chosen a password yet)"}`);
    return;
  }
  if (command === "install-transcription") {
    const { createWork } = require("./work.cjs");
    const { speech } = createWork({ data });
    let last = "";
    const timer = setInterval(() => {
      const s = speech.state();
      const line = s.state === "installing" ? `${s.step}/${s.steps} ${s.name}: ${s.verifying ? "checking" : `${Math.floor((10 * s.done) / (s.total || 1)) * 10}%`}` : "";
      if (line && line !== last) console.log(line);
      last = line;
    }, 500);
    await speech.install().finally(() => clearInterval(timer));
    console.log("Transcription is ready.");
    return;
  }
  console.log("Usage: node server/cli.cjs add <email> [--name <name>] [--admin] | link <email> | list | install-transcription");
  process.exitCode = command ? 1 : 0;
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
