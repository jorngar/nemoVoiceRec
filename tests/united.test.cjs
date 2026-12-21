const test = require("node:test");
const assert = require("node:assert/strict");
const { AI_SERVICES, CONTACT, SITE, isUnited } = require("../electron/united.cjs");

test("the window may open United Consulting's site, and nothing that only looks like it", () => {
  for (const address of [SITE, `${SITE}/`, AI_SERVICES, CONTACT]) assert.equal(isUnited(address), true, address);
  for (const address of [
    "http://www.unitedconsulting.asia/",
    "https://unitedconsulting.asia.example.com/",
    "https://www.unitedconsulting.asia.example.com/",
    "https://www.unitedconsulting.asia@example.com/",
    "https://someone:secret@www.unitedconsulting.asia/",
    "https://www.unitedconsulting.asia:8443/",
    "https://example.com/?https://www.unitedconsulting.asia/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "obsidian://open",
    "",
    undefined,
  ])
    assert.equal(isUnited(address), false, String(address));
});
