import { test, expect } from "@playwright/test";
// "Add to knowledge base" in the desktop app's window, with the main process stood in for by an
// in-memory vault and an agent that answers at once.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const vault: Record<string, string> = {
      "wiki/entities/ana-ruiz.md":
        "---\ntags: [entity, person]\nsources: [intro-2026-11-02]\ncreated: 2026-11-02\nupdated: 2026-11-02\n---\n\n# Ana Ruiz\n\n## What is known\n\nBuyer at Acme.\n\n## Related\n- [[acme|Acme]]\n",
      "wiki/entities/acme.md": "# Acme\n",
      "wiki/index.md": "# Wiki Index\n\n## Sources\n- [[intro-2026-11-02|Intro]]\n",
      "wiki/log.md": "# Log\n\n## 2026-11-02 | intro\n- Created: x\n",
      ".obsidian/app.md": "never listed",
    };
    const recording = {
      id: "r1",
      title: "Call with Ana",
      createdAt: "2026-12-15T09:30:00.000Z",
      duration: 120,
      peaks: Array(60).fill(0.2),
      favorite: false,
      deleted: false,
      transcribed: true,
      language: "en-US",
      speakers: { speaker_1: "Ana Ruiz", speaker_2: "Speaker 2" },
      turns: [
        { start: 0, end: 40, speaker: "speaker_1", text: "Acme needs the samples before the March trial." },
        { start: 41, end: 80, speaker: "speaker_2", text: "We will run the simulation first and send results Friday." },
      ],
    };
    const w = window as unknown as Record<string, unknown>;
    w.__vault = vault;
    w.__contexts = [];
    let knowledge: unknown;
    const settings = {
      enginePath: "/engine",
      modelPath: "/model",
      summaryLanguage: "en-US",
      agent: "claude",
      agents: [{ id: "claude", name: "Claude Code", path: "/usr/local/bin/claude", limits: "Claude Code gets no tools for this." }],
    };
    w.voices = {
      list: async () => [{ ...recording, knowledge }],
      save: async (item: unknown) => item,
      update: async (_id: string, changes: { knowledge?: unknown }) => {
        knowledge = changes.knowledge;
        return { ...recording, knowledge };
      },
      audio: async () => new Blob([]),
      export: async () => true,
      settings: async () => settings,
      languages: async () => ["en-US", "es-ES"],
      status: async () => ({ ready: true }),
      transcribe: async () => recording,
      cancel: async () => {},
      recording: async () => {},
      microphone: async () => true,
      onProgress: () => () => {},
      summarize: async () => recording,
      cancelSummary: async () => {},
      vaults: async () => ({ current: null, found: [{ path: "/Users/me/Company", name: "Company", open: true }] }),
      useVault: async (path: string) => ({ path, name: "Company" }),
      vaultList: async () => Object.keys(vault).filter((p) => !p.startsWith(".")).sort(),
      vaultRead: async (path: string) => {
        if (!(path in vault)) throw new Error("missing " + path);
        return vault[path];
      },
      vaultWrite: async (path: string, text: string, expected: string | null) => {
        if ((vault[path] ?? null) !== expected) throw new Error(path + " changed after Voices read it.");
        vault[path] = text;
      },
      vaultOpen: async (path: string) => {
        w.__opened = path;
      },
      knowledgePlan: async (_id: string, context: { pages: { id: string; title: string }[] }) => {
        (w.__contexts as unknown[]).push(context);
        const ana = context.pages.find((p) => p.title === "Ana Ruiz")!;
        return {
          title: "Samples before the March trial",
          description: "Acme needs samples and simulation results",
          tags: ["meeting", "lab"],
          body: "## Summary\n[[Ana Ruiz]] of [[Acme]] needs samples before March.\n## Action items\n- [ ] **Speaker 2** — send simulation results (due: Friday) [00:00:41]",
          entities: [
            { name: "Ana Ruiz", type: "person", page: ana.id, speaker: "speaker_1", role: "Buyer at Acme", facts: ["Needs samples before the March trial. [00:00:00]"], related: ["Acme"] },
            { name: "March trial", type: "project", page: null, speaker: null, role: "Acme's materials trial", facts: ["Simulation results come first. [00:00:41]"], related: ["Acme"] },
          ],
          agent: "Claude Code",
        };
      },
    };
  });
});

test("a conversation is added to the Obsidian vault after the person reviews each change", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Call with Ana").first().click();
  await page.getByRole("button", { name: "Summary", exact: true }).first().click();
  await page.getByRole("tab", { name: "Knowledge base" }).click();
  await page.getByRole("button", { name: /Use “Company”/ }).click();
  await expect(page.locator(".kb-vault")).toContainText("Company");
  await page.getByRole("button", { name: "Add to knowledge base with Claude Code" }).click();

  const review = page.locator(".kb-review");
  await expect(review).toContainText("Ready to add to Company");
  const contexts = await page.evaluate(() => (window as unknown as { __contexts: { pages: { title: string }[] }[] }).__contexts);
  expect(contexts[0].pages.map((p) => p.title)).toEqual(expect.arrayContaining(["Ana Ruiz", "Acme"]));
  await expect(review.locator(".kb-row")).toHaveCount(6);
  await expect(review.locator(".kb-row", { hasText: "Ana Ruiz" })).toContainText("Adds 1 fact");
  await expect(review.locator(".kb-row", { hasText: "New project" })).toContainText("March trial");

  // Untick the transcript; look at what Ana's page gets.
  await review.locator(".kb-row", { hasText: "Full transcript" }).getByRole("checkbox").uncheck();
  await expect(review.locator(".kb-row")).toHaveCount(6);
  await review.locator(".kb-row", { hasText: "Ana Ruiz" }).getByRole("button", { name: "Show what’s added" }).click();
  await expect(review.locator(".kb-preview")).toContainText("Needs samples before the March trial.");
  await page.screenshot({ path: "test-results/voices-knowledge-review.png" });
  await review.getByRole("button", { name: "Add to vault" }).click();

  await expect(page.locator(".kb-done")).toContainText("Added to Company: 5 pages written.");
  const vault = await page.evaluate(() => (window as unknown as { __vault: Record<string, string> }).__vault);
  const meeting = "wiki/sources/samples-before-the-march-trial-2026-12-15.md";
  expect(vault[meeting]).toContain("[[ana-ruiz|Ana Ruiz]] of [[acme|Acme]] needs samples");
  expect(Object.keys(vault).some((p) => p.startsWith("raw/"))).toBe(false);
  expect(vault["wiki/entities/ana-ruiz.md"]).toMatch(/Buyer at Acme\.\n\n## Meetings\n- 2026-12-15 · \[\[samples-before-the-march-trial-2026-12-15\|/);
  expect(vault["wiki/entities/march-trial.md"]).toContain("entity_type: project");
  expect(vault["wiki/index.md"]).toContain("— Acme needs samples and simulation results");
  expect(vault["wiki/log.md"]).toMatch(/## 2026-12-15 \| meeting-ingest\n- Created: .*\n- Updated: \[\[ana-ruiz\|Ana Ruiz\]\]/);
  await page.getByRole("button", { name: "Open in Obsidian" }).click();
  expect(await page.evaluate(() => (window as unknown as { __opened: string }).__opened)).toBe(meeting);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".kb-added")).toContainText("Added to Company on");
  await expect(page.getByRole("tab", { name: "Knowledge base" }).locator("span")).toHaveCount(1);
});

test("the web version reads and writes a vault folder through the browser, inside its rules", async ({ page }) => {
  await page.goto("/");
  // Chrome's private file system has the same folder handles as a folder the person picks.
  const result = await page.evaluate(async () => {
    const { folderVault } = await import("/src/vault.ts");
    const root = await navigator.storage.getDirectory();
    for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys())
      await root.removeEntry(name, { recursive: true });
    const put = async (path: string, text: string) => {
      const parts = path.split("/");
      let dir = root;
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
      const out = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      await out.write(text);
      await out.close();
    };
    await put("wiki/entities/ana.md", "# Ana\n");
    await put(".obsidian/plugins/x.md", "hidden");
    await put("notes.txt", "not markdown");
    const vault = folderVault(root as never);
    const listed = await vault.list();
    await vault.write("wiki/sources/new.md", "# New\n", null);
    const errors: string[] = [];
    for (const attempt of [
      () => vault.write("wiki/sources/new.md", "again", null),
      () => vault.write("wiki/entities/ana.md", "x", "not what is there"),
      () => vault.write(".obsidian/evil.md", "x", null),
      () => vault.write("../outside.md", "x", null),
      () => vault.write("wiki/run.js", "x", null),
    ])
      await attempt().then(
        () => errors.push("allowed"),
        (e) => errors.push(String(e.message)),
      );
    await vault.write("wiki/entities/ana.md", "# Ana\nMore.\n", "# Ana\n");
    return { listed, created: await vault.read("wiki/sources/new.md"), ana: await vault.read("wiki/entities/ana.md"), errors };
  });
  expect(result.listed).toEqual(["wiki/entities/ana.md"]);
  expect(result.created).toBe("# New\n");
  expect(result.ana).toBe("# Ana\nMore.\n");
  expect(result.errors[0]).toMatch(/created meanwhile/);
  expect(result.errors[1]).toMatch(/changed after Voices read it/);
  expect(result.errors.slice(2)).toEqual(Array(3).fill("That isn't a page in the vault."));
});

test("a page edited while the person reviews stops the whole change", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Call with Ana").first().click();
  await page.getByRole("button", { name: "Summary", exact: true }).first().click();
  await page.getByRole("tab", { name: "Knowledge base" }).click();
  await page.getByRole("button", { name: /Use “Company”/ }).click();
  await page.getByRole("button", { name: "Add to knowledge base with Claude Code" }).click();
  await expect(page.locator(".kb-review")).toBeVisible();
  const before = await page.evaluate(() => {
    const vault = (window as unknown as { __vault: Record<string, string> }).__vault;
    vault["wiki/entities/ana-ruiz.md"] += "\nEdited in Obsidian meanwhile.";
    return Object.keys(vault).length;
  });
  await page.getByRole("button", { name: "Add to vault" }).click();
  await expect(page.getByText(/ana-ruiz\.md changed after Voices read it/)).toBeVisible();
  await expect(page.locator(".kb-review")).toBeVisible();
  expect(await page.evaluate(() => Object.keys((window as unknown as { __vault: Record<string, string> }).__vault).length)).toBe(before);
});
