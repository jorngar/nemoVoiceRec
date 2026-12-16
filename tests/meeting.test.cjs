const { test } = require("node:test");
const assert = require("node:assert/strict");
const { meetingLink, allowedInCall } = require("../electron/meeting.cjs");
test("recognises call links and rewrites Zoom to its browser client", () => {
  assert.deepEqual(meetingLink(" meet.google.com/abc-defg-hij "), {
    url: "https://meet.google.com/abc-defg-hij",
    service: "Google Meet",
  });
  assert.deepEqual(
    meetingLink("https://us05web.zoom.us/j/8123456789?pwd=abc"),
    {
      url: "https://us05web.zoom.us/wc/join/8123456789?pwd=abc",
      service: "Zoom",
    },
  );
  assert.equal(
    meetingLink("https://teams.microsoft.com/l/meetup-join/19%3ameeting")
      .service,
    "Microsoft Teams",
  );
});
test("refuses anything that is not a supported call service", () => {
  for (const link of [
    "https://example.com/meet.google.com",
    "https://meet.google.com.evil.example/abc",
    "https://notzoom.us/j/1",
    "http://meet.google.com/abc-defg-hij",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "http://127.0.0.1:8000/call",
    "",
  ])
    assert.throws(() => meetingLink(link), /call link|something else/, link);
  assert.equal(allowedInCall("https://accounts.google.com/signin"), false);
  assert.equal(
    allowedInCall("https://accounts.google.com/signin", { signIn: true }),
    true,
  );
  assert.equal(allowedInCall("https://example.com/", { signIn: true }), false);
  assert.equal(allowedInCall("https://app.zoom.us/wc/123/join"), true);
});
test("local pages are accepted only when asked for", () => {
  assert.equal(
    meetingLink("http://127.0.0.1:8000/call", { allowLocal: true }).service,
    "Local test page",
  );
  assert.throws(() =>
    meetingLink("http://192.168.1.5/call", { allowLocal: true }),
  );
});
