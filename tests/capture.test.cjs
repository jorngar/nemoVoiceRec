const test = require("node:test");
const assert = require("node:assert/strict");

const CHROME = (system, version = 159) =>
  `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Safari/537.36`;
const MAC = "Macintosh; Intel Mac OS X 10_15_7";
test("what each browser can share is told apart", async () => {
  const { supportFrom } = await import("../src/capture.ts");
  const reach = (...args) => supportFrom(...args).reach;
  assert.deepEqual(supportFrom(CHROME("Windows NT 10.0; Win64; x64"), true), { reach: "everything", system: "windows" });
  assert.equal(reach(`${CHROME("Windows NT 10.0; Win64; x64")} Edg/159.0.0.0`, true), "everything");
  assert.equal(reach(CHROME(MAC), true, { chromium: 159, systemVersion: "15.1.0" }), "everything");
  assert.equal(reach(CHROME(MAC), true, { chromium: 159, systemVersion: "14.1.0" }), "tab");
  assert.equal(reach(CHROME(MAC), true, { chromium: 159, systemVersion: "14.2.0" }), "everything");
  assert.equal(reach(CHROME(MAC, 140), true, { chromium: 140, systemVersion: "15.1.0" }), "tab");
  assert.equal(reach(CHROME("X11; Linux x86_64"), true), "tab");
  assert.equal(reach(CHROME("X11; CrOS x86_64 16000.0.0"), true), "everything");
  assert.equal(reach("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:162.0) Gecko/20100101 Firefox/162.0", true), "none");
  assert.equal(reach("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15", true), "none");
  assert.deepEqual(supportFrom(CHROME("Linux; Android 16; Pixel 9").replace("Safari", "Mobile Safari"), false), { reach: "none", system: "phone" });
  assert.equal(reach("Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0 Mobile/15E148 Safari/604.1", false), "none");
});
