// Signing in with Odoo instead of a Voices password (Odoo addon: dckv_voices). The browser
// goes to Odoo, which knows the person, and comes back with a one-time code; the server
// trades it, with a secret the two share and a verifier only this browser's sign-in has
// (PKCE), for who they are. Afterwards Odoo is asked every minute whether that still holds,
// so signing out of Odoo, or losing access there, ends the Voices session too.
const crypto = require("node:crypto");
const { Problem } = require("./files.cjs");

const FRESH = 60 * 1000; // how long an answer from Odoo is good for
const GRACE = 3600 * 1000; // and how long it lasts while Odoo can't be reached
const RETRY = 15 * 1000;

const random = () => crypto.randomBytes(32).toString("base64url");
const challengeOf = (verifier) => crypto.createHash("sha256").update(verifier).digest("base64url");

// `url`: Odoo's address in the browser. `internalUrl`: how this server reaches it, if different.
function createSso({ url, internalUrl, secret, fetchImpl = fetch, now = Date.now }) {
  const site = url.replace(/\/+$/, "");
  const server = (internalUrl || site).replace(/\/+$/, "");
  async function ask(what, params) {
    let answer;
    try {
      const response = await fetchImpl(`${server}/dckv_voices/${what}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", params: { secret, ...params } }),
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      answer = await response.json();
    } catch (error) {
      answer = { error };
    }
    // Anything but a proper answer, such as a wrong secret, is a fault and never a "no".
    if (!answer || !("result" in answer)) {
      console.error(`Odoo sign-in (${what}):`, answer?.error?.data?.message || answer?.error?.message || "no answer");
      throw new Problem(503, "Odoo isn't answering. Try again in a moment.");
    }
    return answer.result;
  }

  const known = new Map(); // grant -> { person, at, next, asking }
  return {
    home: `${site}/dckv_voices/home`,
    begin() {
      const state = random(),
        verifier = random();
      const query = new URLSearchParams({ state, challenge: challengeOf(verifier) });
      return { state, verifier, address: `${site}/dckv_voices/authorize?${query}` };
    },
    // { grant, user }, or null when Odoo doesn't accept the code.
    async redeem(code, verifier) {
      const answer = await ask("token", { code, verifier });
      if (answer) known.set(answer.grant, { person: answer.user, at: now(), next: now() + FRESH });
      return answer;
    },
    // Who the sign-in belongs to, or null once it has ended.
    async person(grant) {
      if (!grant) return null;
      let entry = known.get(grant);
      if (entry && now() < entry.next) return entry.person;
      if (!entry) known.set(grant, (entry = { person: null, at: -Infinity, next: 0 }));
      entry.asking ||= ask("check", { grant })
        .then(
          (person) => {
            if (!person) return void known.delete(grant);
            Object.assign(entry, { person, at: now(), next: now() + FRESH });
          },
          (error) => {
            if (now() - entry.at > GRACE) throw error;
            entry.next = now() + RETRY;
          },
        )
        .finally(() => (entry.asking = null));
      await entry.asking;
      return known.has(grant) ? entry.person : null;
    },
    async apps(grant) {
      return ((await ask("apps", { grant })) || []).map(({ name, path }) => ({ name, url: new URL(path, site).href }));
    },
    async signOut(grant) {
      known.delete(grant);
      await ask("sign_out", { grant });
    },
  };
}
module.exports = { createSso };
