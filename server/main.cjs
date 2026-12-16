// Starts the web version: `npm run start:web` (after `npm run build:hosted`). Settings:
//   VOICES_DATA         where accounts, recordings and models live (default ./.runtime/web)
//   PORT, HOST          where it listens (default 127.0.0.1:8080)
//   VOICES_TRUST_PROXY  "1" when only a reverse proxy can reach it (visitor addresses then
//                       come from X-Forwarded-For)
//   VOICES_FFMPEG       FFmpeg, if it isn't on the PATH
//   VOICES_SSO_URL      Odoo's address: people sign in with their Odoo account (sso.cjs)
//   VOICES_SSO_SECRET   the secret shared with it (Odoo: Settings > DCKV Voices)
//   VOICES_SSO_INTERNAL_URL  how this server reaches Odoo, if not by the same address
const fs = require("node:fs");
const path = require("node:path");
const { createApp } = require("./app.cjs");
const { createSso } = require("./sso.cjs");

process.umask(0o077);
const root = path.resolve(__dirname, "..");
const data = path.resolve(process.env.VOICES_DATA || path.join(root, ".runtime/web"));
const dist = path.resolve(process.env.VOICES_DIST || path.join(root, "dist-hosted"));
if (!fs.existsSync(path.join(dist, "index.html"))) {
  console.error("The interface isn't built yet. Run: npm run build:hosted");
  process.exit(1);
}
fs.mkdirSync(data, { recursive: true, mode: 0o700 });
const { VOICES_SSO_URL, VOICES_SSO_SECRET, VOICES_SSO_INTERNAL_URL } = process.env;
if (!!VOICES_SSO_URL !== !!VOICES_SSO_SECRET) {
  console.error("Signing in with Odoo needs both VOICES_SSO_URL and VOICES_SSO_SECRET.");
  process.exit(1);
}
const sso = VOICES_SSO_URL
  ? createSso({ url: VOICES_SSO_URL, internalUrl: VOICES_SSO_INTERNAL_URL, secret: VOICES_SSO_SECRET })
  : null;
const app = createApp({
  sso,
  data,
  dist,
  ffmpegPath: process.env.VOICES_FFMPEG || "ffmpeg",
  trustProxy: process.env.VOICES_TRUST_PROXY === "1",
});
const port = Number(process.env.PORT) || 8080,
  host = process.env.HOST || "127.0.0.1";
app.listen(port, host, () => {
  console.log(`Voices is listening on http://${host}:${port}`);
  if (!sso && !app.auth.people().length)
    console.log("Nobody has an account yet. Add the first administrator: node server/cli.cjs add you@example.com --admin");
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    app.close(() => process.exit(0));
    app.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
