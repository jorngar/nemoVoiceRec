// Requests the web server makes to addresses people typed in (Settings → Connections). A
// server can reach things its visitors can't: itself, its private network, its provider's
// machine settings. So the address is looked up first and only public ones are contacted;
// the check is on the very address connected to, so a name can't change its mind between
// the two. VOICES_ALLOW_PRIVATE_HOSTS=1 lifts this, for an Odoo on the same private network.
const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");

const MAX_ANSWER = 10e6;
const closed = new net.BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  closed.addSubnet(address, bits, "ipv4");
// For IPv6 the public range is listed instead: everything outside 2000::/3 is special.
const open6 = new net.BlockList();
open6.addSubnet("2000::", 3, "ipv6");
// Addresses inside 2000::/3 that carry an IPv4 address or lead elsewhere (Teredo, 6to4,
// documentation).
const odd6 = new net.BlockList();
for (const [address, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]])
  odd6.addSubnet(address, bits, "ipv6");
const isPublic = (address) =>
  net.isIPv4(address)
    ? !closed.check(address, "ipv4")
    : net.isIPv6(address) && open6.check(address, "ipv6") && !odd6.check(address, "ipv6");

function createFetch({
  allowPrivate = process.env.VOICES_ALLOW_PRIVATE_HOSTS === "1",
  lookup = dns.lookup,
} = {}) {
  const refused = () =>
    Object.assign(new Error("private address"), { code: "PRIVATE_ADDRESS" });
  const guarded = (host, options, done) =>
    lookup(host, { ...options, all: true }, (error, found) => {
      if (error) return done(error);
      const usable = allowPrivate ? found : found.filter((f) => isPublic(f.address));
      if (!usable.length) return done(refused());
      if (options.all) done(null, usable);
      else done(null, usable[0].address, usable[0].family);
    });
  // As much of fetch() as connections.cjs and odoo.cjs use.
  return (url, { method = "GET", headers = {}, body, signal } = {}) =>
    new Promise((resolve, reject) => {
      const target = new URL(url);
      const fail = (error) =>
        reject(signal?.aborted ? signal.reason : Object.assign(new Error("request failed"), { cause: error }));
      const host = target.hostname.replace(/^\[|\]$/g, "");
      if (net.isIP(host) && !allowPrivate && !isPublic(host)) return fail(refused());
      const request = (target.protocol === "https:" ? https : http).request(
        target,
        {
          method,
          headers: { ...headers, ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}) },
          lookup: guarded,
          signal,
          agent: false,
        },
        (response) => {
          const parts = [];
          let size = 0;
          response.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_ANSWER) response.destroy(new Error("answer too large"));
            else parts.push(chunk);
          });
          response.on("error", fail);
          response.on("end", () =>
            resolve(
              new Response([204, 205, 304].includes(response.statusCode) ? null : Buffer.concat(parts), {
                status: response.statusCode,
                headers: Object.entries(response.headers).flatMap(([name, value]) =>
                  [value].flat().map((v) => [name, v]),
                ),
              }),
            ),
          );
        },
      );
      request.on("error", fail);
      request.end(body);
    });
}
module.exports = { createFetch, isPublic };
