// United Consulting Asia, who make Voices: the one website the window's own links may open, in
// the person's browser (see src/United.tsx). Everything else a page asks to open is refused.
const SITE = "https://www.unitedconsulting.asia";
const AI_SERVICES = `${SITE}/our-services/ai-services/`;
const CONTACT = `${SITE}/contact-us/`;

function isUnited(address) {
  try {
    const url = new URL(address);
    return url.origin === SITE && !url.username && !url.password;
  } catch {
    return false;
  }
}

module.exports = { SITE, AI_SERVICES, CONTACT, isUnited };
