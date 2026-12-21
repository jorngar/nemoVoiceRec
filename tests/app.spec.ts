import { test, expect } from "@playwright/test";
import fs from "node:fs";
function wav() {
  const samples = 32000;
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF");
  b.writeUInt32LE(36 + samples * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    b.writeInt16LE(
      Math.sin((i * 440 * 2 * Math.PI) / 16000) * 3000,
      44 + i * 2,
    );
  return b;
}
test("sample clearly marked, speaker filtering and transcript search work", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Explore a sample transcript" })
    .click();
  await expect(
    page.getByText("SAMPLE TRANSCRIPT · ILLUSTRATIVE CONTENT"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play recording", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Jamie", exact: true }).click();
  await expect(page.locator(".transcript-turn")).toHaveCount(2);
  await page.getByRole("button", { name: "All speakers", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Find in transcript" })
    .fill("same time");
  await expect(page.locator(".transcript-turn")).toHaveCount(1);
  await expect(page.getByText("Attribution uncertain")).toBeVisible();
  await page.getByRole("textbox", { name: "Find in transcript" }).fill("");
  await page.screenshot({ path: "test-results/voices-transcript.png" });
});
test("import, play, rename, favorite, delete, restore and persistence", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("input[type=file]").setInputFiles({
    name: "Interview.wav",
    mimeType: "audio/wav",
    buffer: wav(),
  });
  await expect(
    page.getByRole("heading", { name: "Interview", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Play recording", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Pause playback" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Pause playback" }).click();
  await page.getByTitle("Rename recording").click();
  await page
    .getByRole("textbox", { name: "Recording title" })
    .fill("First interview");
  await page.getByRole("textbox", { name: "Recording title" }).press("Enter");
  await page.getByRole("button", { name: "Add to favorites" }).click();
  await expect(
    page.getByRole("button", { name: "Remove from favorites" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "First interview", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Delete recording", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Recently deleted", exact: true })
    .click();
  await expect(page.locator(".recording-item")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Restore recording", exact: true })
    .click();
  await expect(page.locator(".recording-item")).toHaveCount(0);
});
test("records microphone input, pauses, resumes, saves and plays", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Start a recording", exact: true })
    .click();
  await expect(page.getByText("LISTENING TO YOUR MICROPHONE")).toBeVisible();
  await expect(page.locator(".capture-time")).toContainText("00:02", {
    timeout: 10000,
  });
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByText("RECORDING PAUSED")).toBeVisible();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(page.getByText("LISTENING TO YOUR MICROPHONE")).toBeVisible();
  await page.getByRole("button", { name: "Stop & save", exact: true }).click();
  await expect(page.getByTitle("Rename recording")).toContainText(
    "New recording",
  );
  await page
    .getByRole("button", { name: "Play recording", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Pause playback" }),
  ).toBeVisible();
});
test("copy transcript and right-click menu", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Explore a sample transcript" })
    .click();
  await page
    .getByRole("button", { name: "Copy transcript", exact: true })
    .click();
  await expect(page.getByText("Transcript copied")).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("Speakers:");
  expect(copied).toMatch(/\[\d\d:\d\d\] \S/);
  await page.getByRole("button", { name: /Close sample/ }).click();
  await page.locator("input[type=file]").setInputFiles({
    name: "Standup.wav",
    mimeType: "audio/wav",
    buffer: wav(),
  });
  await expect(
    page.getByRole("heading", { name: "Standup", exact: true }),
  ).toBeVisible();
  await page.locator(".recording-item").first().click({ button: "right" });
  // Not transcribed yet: no transcript actions, but the general ones are there.
  await expect(
    page.getByRole("menuitem", { name: "Copy transcript" }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Add to favorites" }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(
    page.locator(".recording-item").first().locator("svg"),
  ).toHaveCount(1);
});
test("imports a file larger than 150 MB without loading it into memory", async ({
  page,
}, testInfo) => {
  test.setTimeout(180000);
  // 16 minutes of 44.1 kHz stereo PCM (about 169 MB) with a 440 Hz tone, written in pieces.
  const rate = 44100,
    seconds = 960,
    bytes = rate * seconds * 4,
    source = testInfo.outputPath("Long meeting.wav");
  const head = Buffer.alloc(44);
  head.write("RIFF");
  head.writeUInt32LE(36 + bytes, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(2, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 4, 28);
  head.writeUInt16LE(4, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(bytes, 40);
  // 441 frames hold exactly 4.4 cycles x 10, so repeating one second is seamless.
  const second = Buffer.alloc(rate * 4);
  for (let i = 0; i < rate; i++) {
    const value = Math.round(Math.sin((i * 440 * 2 * Math.PI) / rate) * 8000);
    second.writeInt16LE(value, i * 4);
    second.writeInt16LE(value, i * 4 + 2);
  }
  const file = fs.openSync(source, "w");
  fs.writeSync(file, head);
  for (let i = 0; i < seconds; i++) fs.writeSync(file, second);
  fs.closeSync(file);
  expect(fs.statSync(source).size).toBeGreaterThan(150e6);
  try {
    await page.goto("/");
    await page.locator("input[type=file]").setInputFiles(source);
    await expect(
      page.getByRole("heading", { name: "Long meeting", exact: true }),
    ).toBeVisible({ timeout: 150000 });
    const stored = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open("voices", 1);
        request.onsuccess = () => resolve(request.result);
      });
      const [item] = await new Promise<any[]>((resolve) => {
        const request = db
          .transaction("recordings")
          .objectStore("recordings")
          .getAll();
        request.onsuccess = () => resolve(request.result);
      });
      // A tenth of a second from the middle: count zero crossings to find the pitch.
      const start = 44 + 16000 * 2 * 480,
        pcm = new Int16Array(
          await item.audio.slice(start, start + 3200).arrayBuffer(),
        );
      let crossings = 0;
      for (let i = 1; i < pcm.length; i++)
        if (pcm[i - 1] < 0 !== pcm[i] < 0) crossings++;
      return {
        duration: item.duration,
        size: item.audio.size,
        hertz: crossings * 5,
        level: Math.max(...pcm) / 32768,
      };
    });
    expect(stored.duration).toBeCloseTo(seconds, 1);
    expect(stored.size).toBe(44 + seconds * 16000 * 2);
    expect(stored.hertz).toBe(440);
    expect(stored.level).toBeCloseTo(8000 / 32768, 2);
    await page
      .getByRole("button", { name: "Play recording", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Pause playback" }),
    ).toBeVisible();
  } finally {
    fs.rmSync(source, { force: true });
  }
});
test("the browser preview records the microphone by default and remembers a change", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  const source = page.getByLabel("New recordings hear");
  await expect(source).toHaveValue("microphone");
  await source.selectOption("computer");
  await expect(
    page.getByText("Your browser asks which tab or screen to share each time"),
  ).toBeVisible();
  await expect(
    page.getByText("Available in the desktop app, which encrypts keys"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add a connection" }),
  ).toBeDisabled();
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByLabel("New recordings hear")).toHaveValue("computer");
});
// The browser mixes the shared sound with the microphone in an AudioContext. These stand in
// for a browser that holds it back (on a very busy computer, or while its audio restarts).
test.describe("when the browser holds back the sound mix", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("voices.recordSource", "computer");
      localStorage.setItem("voices.guideSeen", "1");
      const w = window as unknown as Record<string, unknown>;
      const Base = AudioContext;
      window.AudioContext = class extends Base {
        constructor(options?: AudioContextOptions) {
          super(options);
          // The first context made after the test asks for it never starts.
          if (w.stall) {
            w.stall = false;
            void super.suspend();
            this.resume = () => new Promise(() => {});
          }
        }
        createMediaStreamDestination() {
          w.mixer = this;
          return super.createMediaStreamDestination();
        }
      };
    });
  });
  test("recording says so instead of starting nothing", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => ((window as unknown as Record<string, unknown>).stall = true));
    await page.getByRole("button", { name: "New recording", exact: true }).click();
    await expect(page.getByText("Your browser didn’t start its sound processing")).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/^LISTENING TO/)).toHaveCount(0);
    await page.getByRole("button", { name: "New recording", exact: true }).click();
    await expect(page.getByText("LISTENING TO THIS COMPUTER AND YOUR MICROPHONE")).toBeVisible();
    await page.getByRole("button", { name: "Stop & save" }).click();
  });
  test("a mix stopped while recording starts again, or asks for a click", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "New recording", exact: true }).click();
    await expect(page.getByText("LISTENING TO THIS COMPUTER AND YOUR MICROPHONE")).toBeVisible();
    const state = () => page.evaluate(() => ((window as unknown as { mixer: AudioContext }).mixer).state);
    await page.evaluate(() => (window as unknown as { mixer: AudioContext }).mixer.suspend());
    await expect.poll(state).toBe("running");
    await expect(page.getByText("nothing is being recorded right now")).toHaveCount(0);
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      const mixer = (window as unknown as { mixer: AudioContext }).mixer;
      mixer.resume = () => new Promise(() => {});
      void mixer.suspend();
    });
    await expect(page.getByText("The browser paused the sound processing")).toBeVisible({ timeout: 8000 });
    await page.evaluate(() => delete ((window as unknown as { mixer: Record<string, unknown> }).mixer).resume);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("nothing is being recorded right now")).toHaveCount(0);
    expect(await state()).toBe("running");
    await page.waitForTimeout(1500);
    await page.getByRole("button", { name: "Stop & save" }).click();
    await expect(page.getByText(/Recording saved/)).toBeVisible();
    // The sound from before and after the pause is kept; only the paused time is missing.
    const [seconds] = (await page.locator(".recording-details").first().textContent())!.match(/\d\d:\d\d/)!;
    expect(Number(seconds.slice(3))).toBeGreaterThanOrEqual(2);
  });
});

test("United Consulting's logo and links are there, and nothing is loaded from its site", async ({ page }) => {
  const outside: string[] = [];
  page.on("request", (request) => {
    if (/^https?:/.test(request.url()) && !request.url().startsWith("http://127.0.0.1:")) outside.push(request.url());
  });
  await page.goto("/");
  const site = "https://www.unitedconsulting.asia";
  await expect(page).toHaveTitle("Voices by United Consulting");
  await expect(page.locator(".app-maker").getByRole("img", { name: "United Consulting Asia" })).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  const card = page.getByRole("region", { name: "About United Consulting Asia" });
  await card.scrollIntoViewIfNeeded();
  const logo = card.getByRole("img", { name: "United Consulting Asia" });
  await expect(logo).toBeVisible();
  expect(await logo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(421);
  for (const [link, path] of [
    [page.locator(".app-maker"), "/"],
    [page.getByRole("link", { name: "More AI tools & consulting" }), "/our-services/ai-services/"],
    [card.getByRole("link", { name: "More AI tools" }), "/our-services/ai-services/"],
    [card.getByRole("link", { name: "Talk to a consultant" }), "/contact-us/"],
  ] as const) {
    await expect(link).toHaveAttribute("href", site + path);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  }
  expect(outside).toEqual([]);
});

test("the button that starts a transcription is in view in every window size the app allows", async ({ page }) => {
  await page.goto("/");
  await page.locator("input[type=file]").setInputFiles({
    name: "Short window.wav",
    mimeType: "audio/wav",
    buffer: wav(),
  });
  await expect(page.getByRole("heading", { name: "Short window", exact: true })).toBeVisible();
  const button = page.locator(".transcript-empty .secondary-button");
  for (const [width, height] of [[840, 630], [1260, 630], [840, 700], [1260, 789], [1260, 791], [1260, 850]]) {
    await page.setViewportSize({ width, height });
    const box = (await button.boundingBox())!;
    const footer = (await page.locator(".workspace-footer").boundingBox())!;
    const tabs = (await page.locator(".transcript-toolbar").boundingBox())!;
    expect(box.y, `${width}×${height}`).toBeGreaterThan(tabs.y + tabs.height);
    expect(box.y + box.height, `${width}×${height}`).toBeLessThanOrEqual(footer.y);
  }
});
