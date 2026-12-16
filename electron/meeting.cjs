// Call links Voices can join. The call opens in its own window with a throwaway browser
// profile (so it joins as a guest, never as the user's signed-in account) and the window's
// audio is recorded. Only these services' pages may load there.
const SERVICES = [
  { name: "Google Meet", hosts: ["meet.google.com"] },
  { name: "Zoom", hosts: ["zoom.us", "zoom.com"] },
  { name: "Microsoft Teams", hosts: ["teams.microsoft.com", "teams.live.com"] },
];
// Where those services send people to sign in. Only reachable when the user chose to sign in.
const SIGN_IN_HOSTS = [
  "accounts.google.com",
  "login.microsoftonline.com",
  "login.live.com",
];
const serviceFor = (hostname) =>
  SERVICES.find((service) =>
    service.hosts.some(
      (host) => hostname === host || hostname.endsWith(`.${host}`),
    ),
  );
// Returns { url, service } for a pasted call link, or throws with a message for the user.
// `allowLocal` (development and tests) also accepts pages served from this computer.
function meetingLink(input, { allowLocal = false } = {}) {
  let url;
  try {
    const text = String(input).trim();
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    throw new Error("That doesn't look like a call link.");
  }
  if (
    allowLocal &&
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost"].includes(url.hostname)
  )
    return { url: url.href, service: "Local test page" };
  const service = url.protocol === "https:" && serviceFor(url.hostname);
  if (!service)
    throw new Error(
      `Voices can join ${SERVICES.map((s) => s.name).join(", ")} links. This link is for something else.`,
    );
  // Zoom's /j/ links try to open the Zoom app; /wc/join/ is the same call in the browser.
  const zoom = /^\/[jw]\/(\d+)\/?$/.exec(url.pathname);
  if (service.name === "Zoom" && zoom) url.pathname = `/wc/join/${zoom[1]}`;
  return { url: url.href, service: service.name };
}
// Pages the call window may navigate to: the services themselves and, with `signIn`, their
// sign-in pages, so a link inside a call cannot turn the window into a general browser.
function allowedInCall(target, { allowLocal = false, signIn = false } = {}) {
  try {
    const url = new URL(target);
    if (
      signIn &&
      url.protocol === "https:" &&
      SIGN_IN_HOSTS.includes(url.hostname)
    )
      return true;
    meetingLink(target, { allowLocal });
    return true;
  } catch {
    return false;
  }
}
module.exports = { meetingLink, allowedInCall, SERVICES };
