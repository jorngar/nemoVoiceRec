// "Add to knowledge base": reads the user's Obsidian vault, picks the pages the agent should
// see, and turns the agent's plan into page changes the user reviews before anything is written.
// The layout is the LLM wiki's (Karpathy; claude-obsidian): raw/ keeps each source as it came,
// wiki/sources/ has one page per source, wiki/entities/ one page per person, organisation or
// project, and wiki/index.md and wiki/log.md say what is there and what changed. An existing
// vault keeps its own folders, file names and properties; an empty one gets this layout.
// Existing pages are only added to, never rewritten: earlier knowledge, and anything that
// contradicts the new conversation, stays where it is.
// Plain TypeScript without runtime imports, so the tests can load it in Node.
import type {
  KnowledgeContext,
  KnowledgeEntity,
  KnowledgePlan,
  Recording,
} from "./types";

export type VaultFiles = {
  name: string;
  list(): Promise<string[]>;
  read(path: string): Promise<string>;
  // `expected`: the text read before, or null for a page that must not exist yet.
  write(path: string, text: string, expected: string | null): Promise<void>;
};
export type Layout = {
  raw: string;
  sources: string;
  entities: string;
  index: string;
  log: string;
  // Entity pages are named like "ana-ruiz.md" rather than "Ana Ruiz.md".
  slugs: boolean;
};
export type PageKind = "entity" | "source" | "overview" | "other";
export type PageRef = { path: string; title: string; aliases: string[]; kind: PageKind };
export type ChangeKind = "meeting" | "transcript" | "entity" | "new-entity" | "index" | "log";
export type Change = {
  key: string;
  path: string;
  kind: ChangeKind;
  label: string;
  detail: string;
  before: string | null;
  after: string;
};
export type Target = {
  key: string;
  entity: KnowledgeEntity;
  path: string;
  exists: boolean;
  // The name links show: the existing page's own title, or the entity's name.
  display: string;
};
export type Draft = {
  plan: KnowledgePlan;
  layout: Layout;
  vault: string;
  date: string;
  title: string;
  meetingPath: string;
  transcriptPath: string;
  targets: Target[];
  pages: PageRef[];
  paths: string[];
  texts: Record<string, string | null>;
};
export type Choices = { transcript: boolean; skip: string[] };

const MAX_PAGES = 10;
const PAGE_TEXT = 5000;
const OVERVIEW_TEXT = 3000;
const CATALOG = 300;
const MAX_ENTITY_READS = 1500;

export const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const base = (path: string) => path.split("/").pop()!.replace(/\.md$/i, "");
const under = (path: string, folder: string) =>
  path.toLowerCase().startsWith(folder.toLowerCase() + "/");
const pad = (n: number) => String(n).padStart(2, "0");
export const localDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(pad).join(":");
};
const yaml = (s: string) => JSON.stringify(s);
const unnamed = (name: string | undefined) => !name || /^Speaker \d+$/.test(name);

// Where things go in this vault: its own folders when it has them, the LLM wiki's otherwise.
export function detectLayout(paths: string[]): Layout {
  const folders = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
  }
  const folder = (parent: string, name: string) => {
    const want = (parent ? `${parent}/` : "") + name;
    for (const f of folders) if (f.toLowerCase() === want.toLowerCase()) return f;
    return want;
  };
  const page = (parent: string, name: string) => {
    const want = `${parent}/${name}`.toLowerCase();
    return paths.find((p) => p.toLowerCase() === want) || `${parent}/${name}`;
  };
  const wiki = folder("", "wiki");
  const entities = folder(wiki, "entities");
  const named = paths.filter((p) => under(p, entities) && !p.slice(entities.length + 1).includes("/"));
  const slugged = named.filter((p) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(base(p))).length;
  return {
    raw: folder("", "raw"),
    sources: folder(wiki, "sources"),
    entities,
    index: page(wiki, "index.md"),
    log: page(wiki, "log.md"),
    slugs: named.length > 0 && slugged * 2 > named.length,
  };
}

// The YAML properties at the top of a page, as far as Voices needs them.
export function splitFrontmatter(text: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return match
    ? { block: match[1], body: text.slice(match[0].length) }
    : { block: null as string | null, body: text };
}
const unquote = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
function property(block: string | null, key: string): string[] {
  if (!block) return [];
  const lines = block.split(/\r?\n/);
  const at = lines.findIndex((l) => new RegExp(`^${key}:`, "i").test(l));
  if (at === -1) return [];
  const value = lines[at].slice(key.length + 1).trim();
  if (value.startsWith("["))
    return value
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map(unquote)
      .filter(Boolean);
  if (value) return [unquote(value)];
  const items: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (!item) break;
    items.push(unquote(item[1]));
  }
  return items.filter(Boolean);
}
export function pageInfo(path: string, text: string) {
  const { block, body } = splitFrontmatter(text);
  const heading = /^#\s+(.+?)\s*#*\s*$/m.exec(body)?.[1];
  return {
    title: property(block, "title")[0] || heading || base(path),
    aliases: property(block, "aliases"),
  };
}

// Every page, with titles and aliases read from the entity pages (the others by file name).
export async function indexVault(files: VaultFiles, paths: string[], layout: Layout) {
  const pages: PageRef[] = [];
  const skip = new Set([layout.index.toLowerCase(), layout.log.toLowerCase()]);
  const entityPaths = paths.filter((p) => under(p, layout.entities)).slice(0, MAX_ENTITY_READS);
  const queue = [...entityPaths];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const info = pageInfo(p, await files.read(p).catch(() => ""));
        pages.push({ path: p, ...info, kind: "entity" });
      }
    }),
  );
  const read = new Set(entityPaths);
  for (const p of paths) {
    if (read.has(p) || skip.has(p.toLowerCase()) || under(p, layout.raw)) continue;
    const name = base(p).toLowerCase();
    const kind: PageKind = under(p, layout.sources)
      ? "source"
      : ["overview", "hot"].includes(name) && p.split("/").length <= 2
        ? "overview"
        : "other";
    pages.push({ path: p, title: base(p), aliases: [], kind });
  }
  return pages.sort((a, b) => a.path.localeCompare(b.path));
}

const keys = (page: PageRef) =>
  [...new Set([page.title, ...page.aliases, base(page.path)].map(fold))].filter(
    (k) => k.length >= 3,
  );
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mentions = (text: string, key: string) =>
  (text.match(new RegExp(`(?<![\\p{L}\\p{N}])${escape(key)}(?![\\p{L}\\p{N}])`, "gu")) || []).length;

// The names this conversation is known to involve: the voices' names, their Odoo contacts
// ("Company, Person" in Odoo) and the person recording.
function knownNames(item: Recording, me?: string) {
  const names = new Set<string>();
  for (const name of Object.values(item.speakers || {})) if (!unnamed(name)) names.add(fold(name));
  for (const contact of Object.values(item.odoo?.contacts || {}))
    for (const part of [contact.name, ...contact.name.split(",")]) if (part.trim()) names.add(fold(part));
  if (me) names.add(fold(me));
  return [...names].filter(Boolean);
}

// The pages worth showing the agent: those about the people speaking, their companies, and
// whatever the conversation names most; the titles of the rest let it link to them.
export async function selectContext(
  item: Recording,
  pages: PageRef[],
  files: VaultFiles,
  me?: string,
) {
  const names = knownNames(item, me);
  const spoken = fold(`${item.title} ${item.turns.map((t) => t.text).join(" ")}`);
  const scored = pages
    .filter((p) => p.kind === "entity" || p.kind === "other")
    .map((page) => {
      let score = 0;
      for (const key of keys(page)) {
        if (names.includes(key)) score += 100;
        else if (names.some((n) => n.split(" ")[0] === key)) score += 40;
        if (key.length >= 4 || key.includes(" ")) score += Math.min(mentions(spoken, key), 5) * 10;
      }
      return { page, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.page.path.localeCompare(b.page.path))
    .slice(0, MAX_PAGES);
  const texts: Record<string, string> = {};
  const chosen: Record<string, PageRef> = {};
  const contextPages: KnowledgeContext["pages"] = [];
  const add = async (page: PageRef, limit: number) => {
    const text = await files.read(page.path).catch(() => null);
    if (text === null) return;
    texts[page.path] = text;
    const id = `p${contextPages.length + 1}`;
    chosen[id] = page;
    contextPages.push({
      id,
      title: page.title,
      kind: page.kind,
      text: text.length > limit ? `${text.slice(0, limit)}\n…(the page continues)` : text,
    });
  };
  for (const { page } of scored) await add(page, PAGE_TEXT);
  for (const page of pages.filter((p) => p.kind === "overview")) await add(page, OVERVIEW_TEXT);
  const shown = new Set(Object.values(chosen).map((p) => p.path));
  const catalog = [
    ...pages.filter((p) => p.kind === "entity"),
    ...pages.filter((p) => p.kind === "other" && p.path.includes("/")),
  ]
    .filter((p) => !shown.has(p.path))
    .map((p) => p.title)
    .slice(0, CATALOG);
  const context: KnowledgeContext = {
    vault: files.name,
    pages: contextPages,
    catalog,
    ...(me ? { me } : {}),
  };
  return { context, chosen, texts };
}

// A file name for a new page, in the vault's own style.
export function fileName(title: string, slugs: boolean) {
  const name = slugs
    ? fold(title)
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80)
    : title
        .replace(/[\\/:*?"<>|#^[\]]/g, " ")
        .replace(/^\.+/, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 100);
  return name || "untitled";
}
function unique(path: string, taken: Set<string>, slugs: boolean) {
  let candidate = path;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++)
    candidate = path.replace(/\.md$/i, `${slugs ? "-" : " "}${n}.md`);
  taken.add(candidate.toLowerCase());
  return candidate;
}

// Works out every page the plan touches and reads the ones that exist.
export async function prepare(
  plan: KnowledgePlan,
  item: Recording,
  files: VaultFiles,
  paths: string[],
  layout: Layout,
  pages: PageRef[],
  chosen: Record<string, PageRef>,
  texts: Record<string, string>,
): Promise<Draft> {
  const date = localDate(item.createdAt);
  const title = `${plan.title} ${date}`;
  const taken = new Set(paths.map((p) => p.toLowerCase()));
  const meetingPath = unique(`${layout.sources}/${fileName(title, layout.slugs)}.md`, taken, layout.slugs);
  const transcriptPath = unique(
    `${layout.raw}/meetings/${fileName(`${title} transcript`, layout.slugs)}.md`,
    taken,
    layout.slugs,
  );
  const byName = (name: string) =>
    pages.find(
      (p) => (p.kind === "entity" || p.kind === "other") && keys(p).includes(fold(name)),
    );
  const targets: Target[] = [];
  for (const entity of plan.entities) {
    const existing = (entity.page && chosen[entity.page]) || byName(entity.name);
    if (existing && targets.some((t) => t.path === existing.path)) continue;
    const path = existing
      ? existing.path
      : unique(`${layout.entities}/${fileName(entity.name, layout.slugs)}.md`, taken, layout.slugs);
    targets.push({
      key: `entity:${path}`,
      entity,
      path,
      exists: !!existing,
      display: existing ? existing.title : entity.name,
    });
  }
  const current: Record<string, string | null> = {};
  for (const path of [...targets.filter((t) => t.exists).map((t) => t.path), layout.index, layout.log]) {
    if (path in current) continue;
    current[path] =
      texts[path] ?? (paths.some((p) => p === path) ? await files.read(path) : null);
  }
  return {
    plan,
    layout,
    vault: files.name,
    date,
    title,
    meetingPath,
    transcriptPath,
    targets,
    pages,
    paths,
    texts: current,
  };
}

// --- Writing pages ---
function link(path: string, display: string, paths: string[]) {
  const name = base(path);
  const shared = paths.filter((p) => base(p).toLowerCase() === name.toLowerCase()).length > 1;
  const target = shared ? path.replace(/\.md$/i, "") : name;
  return target === display ? `[[${target}]]` : `[[${target}|${display}]]`;
}
// Inserts lines at the end of a "## Heading" section, or adds the section (before "## Related"
// when the page has one, at the end otherwise).
export function addToSection(text: string, heading: RegExp, title: string, lines: string[]) {
  const all = text.replace(/\s+$/, "").split("\n");
  const at = all.findIndex((l) => heading.test(l));
  if (at !== -1) {
    let end = all.findIndex((l, i) => i > at && /^#{1,2}\s/.test(l));
    if (end === -1) end = all.length;
    while (end - 1 > at && !all[end - 1].trim()) end--;
    all.splice(end, 0, ...lines);
    return `${all.join("\n")}\n`;
  }
  const related = all.findIndex((l) => /^##\s+related\b/i.test(l));
  const section = [`## ${title}`, ...lines, ""];
  if (related !== -1) all.splice(related, 0, ...section);
  else all.push("", ...section.slice(0, -1));
  return `${all.join("\n")}\n`;
}
// Sets `updated` and adds the meeting to `sources`, keeping every other property as it is.
export function touchFrontmatter(text: string, date: string, source: string | null) {
  const { block } = splitFrontmatter(text);
  if (block === null) return text;
  const lines = block.split(/\r?\n/);
  const updated = lines.findIndex((l) => /^updated:/i.test(l));
  if (updated !== -1) lines[updated] = `updated: ${date}`;
  else lines.push(`updated: ${date}`);
  if (source) {
    const at = lines.findIndex((l) => /^sources:/i.test(l));
    const value = at === -1 ? "" : lines[at].slice(8).trim();
    if (at === -1) lines.push("sources:", `  - ${yaml(source)}`);
    else if (value.startsWith("[")) {
      const inner = value.replace(/^\[|\]\s*$/g, "").trim();
      lines[at] = `sources: [${inner ? `${inner}, ` : ""}${yaml(source)}]`;
    } else if (!value) {
      let last = at;
      while (/^\s*-\s/.test(lines[last + 1] || "")) last++;
      lines.splice(last + 1, 0, `  - ${yaml(source)}`);
    } else lines[at] = `sources: [${yaml(unquote(value))}, ${yaml(source)}]`;
  }
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---/, `---\n${lines.join("\n")}\n---`);
}
function addLogEntry(text: string, entry: string[]) {
  const all = text.replace(/\s+$/, "").split("\n");
  const dated = all
    .map((l, i) => ({ i, date: /^##\s+(\d{4}-\d{2}-\d{2})/.exec(l)?.[1] }))
    .filter((d) => d.date);
  if (dated.length > 1 && dated[0].date! > dated[dated.length - 1].date!)
    all.splice(dated[0].i, 0, ...entry, "");
  else all.push("", ...entry);
  return `${all.join("\n")}\n`;
}
const metaPage = (title: string, tag: string, date: string, body: string[]) =>
  [
    "---",
    "type: meta",
    `title: ${yaml(title)}`,
    `created: ${date}`,
    `updated: ${date}`,
    "tags:",
    "  - meta",
    `  - ${tag}`,
    "---",
    "",
    `# ${title}`,
    "",
    ...body,
    "",
  ].join("\n");

// The changes for what the user chose: the meeting page always, the rest as ticked.
export function compose(draft: Draft, item: Recording, choices: Choices, agent?: string): Change[] {
  const { plan, layout, date, title, paths } = draft;
  const skip = new Set(choices.skip);
  const kept = draft.targets.filter((t) => !skip.has(t.key));
  const linkTo = (name: string) => {
    const wanted = fold(name);
    const target = kept.find((t) => fold(t.entity.name) === wanted || fold(t.display) === wanted);
    if (target) return { path: target.path, display: target.display };
    const page = draft.pages.find((p) => p.kind !== "source" && keys(p).includes(wanted));
    return page ? { path: page.path, display: page.title } : null;
  };
  const linked = (name: string) => {
    const to = linkTo(name);
    return to ? link(to.path, to.display, paths) : `[[${name}]]`;
  };
  const relink = (markdown: string) =>
    markdown.replace(/\[\[([^\]|#^\n]+)(?:\|([^\]\n]+))?\]\]/g, (whole, name: string, shown?: string) => {
      const to = linkTo(name);
      return to ? link(to.path, (shown || name).trim(), paths) : whole;
    });
  const meeting = link(draft.meetingPath, title, paths);
  const transcript = choices.transcript ? link(draft.transcriptPath, `${title} transcript`, paths) : null;
  // Voices, longest speaker first.
  const talk: Record<string, number> = {};
  for (const t of item.turns) talk[t.speaker] = (talk[t.speaker] || 0) + t.end - t.start;
  const voices = Object.keys(talk)
    .filter((s) => s.startsWith("speaker_"))
    .sort((a, b) => talk[b] - talk[a]);
  const label = (s: string) => {
    const number = s.replace("speaker_", "");
    const name = item.speakers?.[s];
    return unnamed(name) ? `Speaker ${number}` : `${name} (Speaker ${number})`;
  };
  const voiceOf = (s: string) => {
    const target = kept.find((t) => t.entity.speaker === s);
    const name = item.speakers?.[s];
    if (target) return linked(target.entity.name);
    if (unnamed(name)) return `Speaker ${s.replace("speaker_", "")}`;
    return linkTo(name!) ? linked(name!) : name!;
  };
  const participants = voices.map(voiceOf);
  const changes: Change[] = [];

  // The meeting's own page.
  const people = voices.map((s) => {
    const target = kept.find((t) => t.entity.speaker === s);
    return `- ${voiceOf(s)} — ${clock(talk[s])} of speech${target?.entity.role ? `; ${target.entity.role}` : ""}`;
  });
  const others = kept.filter((t) => !t.entity.speaker).map((t) => `- ${linked(t.entity.name)}`);
  const tasks = (plan.body.match(/^\s*- \[ \]/gm) || []).length;
  changes.push({
    key: "meeting",
    path: draft.meetingPath,
    kind: "meeting",
    label: title,
    detail: `Meeting page · ${kept.length} ${kept.length === 1 ? "page" : "pages"} linked${tasks ? ` · ${tasks} action ${tasks === 1 ? "item" : "items"}` : ""}`,
    before: null,
    after: [
      "---",
      "type: source",
      `title: ${yaml(title)}`,
      "source_type: meeting",
      `date: ${date}`,
      `duration: ${yaml(clock(item.duration))}`,
      `created: ${localDate(new Date().toISOString())}`,
      `updated: ${localDate(new Date().toISOString())}`,
      "tags:",
      ...[...new Set(["source", ...plan.tags])].map((t) => `  - ${t}`),
      ...(participants.length ? ["participants:", ...participants.map((p) => `  - ${yaml(p)}`)] : []),
      ...(transcript ? ["sources:", `  - ${yaml(transcript)}`] : []),
      "recorded_with: Voices",
      "---",
      "",
      `# ${title}`,
      "",
      `> [!info] ${new Date(item.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })} · ${clock(item.duration)}`,
      `> Recorded with Voices${agent ? `, written by ${agent}` : ""}. Participants: ${participants.join(", ") || "not identified"}.${transcript ? ` Transcript: ${transcript}.` : ""}`,
      "",
      relink(plan.body),
      "",
      "## Participants",
      ...(people.length ? people : ["- Not identified."]),
      ...(others.length ? ["", "## Related", ...others] : []),
      "",
    ].join("\n"),
  });

  // The transcript, kept as it came (raw sources are never edited afterwards).
  if (choices.transcript)
    changes.push({
      key: "transcript",
      path: draft.transcriptPath,
      kind: "transcript",
      label: `${title} transcript`,
      detail: `Full transcript · ${item.turns.length} turns`,
      before: null,
      after: [
        [
          "---",
          "type: transcript",
          `title: ${yaml(`${title} transcript`)}`,
          `date: ${date}`,
          `duration: ${yaml(clock(item.duration))}`,
          ...(item.language ? [`language: ${item.language}`] : []),
          "speakers:",
          ...voices.map((s) => `  - ${yaml(label(s))}`),
          "tags:",
          "  - transcript",
          "recorded_with: Voices",
          "---",
        ].join("\n"),
        `# ${title} transcript`,
        `Summarised in ${meeting}.`,
        ...item.turns.map(
          (t) =>
            `**[${clock(t.start)}] ${t.speaker.startsWith("speaker_") ? label(t.speaker) : t.speaker === "overlap" ? "Overlapping voices" : "Unassigned"}:** ${t.text.replace(/</g, "&lt;")}`,
        ),
      ].join("\n\n") + "\n",
    });

  // People, organisations and projects.
  const meetingLine = (facts: string[]) => [
    `- ${date} · ${meeting}`,
    ...facts.map((f) => `  - ${relink(f)}`),
  ];
  for (const target of kept) {
    const { entity } = target;
    const related = entity.related.map((r) => `- ${linked(r)}`);
    if (target.exists) {
      const before = draft.texts[target.path] ?? "";
      let after = touchFrontmatter(before, date, meeting);
      after = addToSection(after, /^##\s+(meetings|interactions)\b/i, "Meetings", meetingLine(entity.facts));
      changes.push({
        key: target.key,
        path: target.path,
        kind: "entity",
        label: target.display,
        detail: entity.facts.length
          ? `Adds ${entity.facts.length} ${entity.facts.length === 1 ? "fact" : "facts"}`
          : "Adds the meeting",
        before,
        after,
      });
      continue;
    }
    const aliases = layout.slugs ? ["aliases:", `  - ${yaml(entity.name)}`] : [];
    changes.push({
      key: target.key,
      path: target.path,
      kind: "new-entity",
      label: entity.name,
      detail: `New ${entity.type === "other" ? "page" : entity.type}${entity.role ? ` · ${entity.role}` : ""}`,
      before: null,
      after: [
        "---",
        "type: entity",
        `title: ${yaml(entity.name)}`,
        `entity_type: ${entity.type}`,
        ...(entity.role ? [`role: ${yaml(entity.role)}`] : []),
        `created: ${date}`,
        `updated: ${date}`,
        "tags:",
        "  - entity",
        `  - ${entity.type}`,
        ...aliases,
        "sources:",
        `  - ${yaml(meeting)}`,
        `first_mentioned: ${yaml(meeting)}`,
        "---",
        "",
        `# ${entity.name}`,
        "",
        "## What is known",
        ...(entity.role ? [`- **Role:** ${relink(entity.role)}`] : []),
        ...entity.facts.map((f) => `- ${relink(f)}`),
        ...(entity.role || entity.facts.length ? [] : ["- Mentioned in the meeting below."]),
        "",
        "## Meetings",
        ...meetingLine([]),
        ...(related.length ? ["", "## Related", ...related] : []),
        "",
      ].join("\n"),
    });
  }

  // The catalog and the log.
  const created = changes.filter((c) => c.before === null && c.kind !== "transcript");
  const updated = changes.filter((c) => c.kind === "entity");
  const sourceLine = `- ${meeting}${plan.description ? ` — ${plan.description}` : ""}`;
  const entityLines = changes
    .filter((c) => c.kind === "new-entity")
    .map((c) => `- ${link(c.path, c.label, paths)}`);
  const index = draft.texts[layout.index];
  let indexText =
    index == null
      ? metaPage("Wiki Index", "index", date, ["## Sources", sourceLine, ...(entityLines.length ? ["", "## Entities", ...entityLines] : [])])
      : addToSection(touchFrontmatter(index, date, null), /^##\s+sources\b/i, "Sources", [sourceLine]);
  if (index != null && entityLines.length)
    indexText = addToSection(indexText, /^##\s+(entities|people|organi[sz]ations)\b/i, "Entities", entityLines);
  changes.push({
    key: "index",
    path: layout.index,
    kind: "index",
    label: "Wiki index",
    detail: index == null ? "New index of the wiki" : "Lists the new pages",
    before: index ?? null,
    after: indexText,
  });
  const entry = [
    `## ${date} | meeting-ingest`,
    `- Created: ${created.map((c) => link(c.path, c.label, paths)).join(", ")}`,
    ...(updated.length ? [`- Updated: ${updated.map((c) => link(c.path, c.label, paths)).join(", ")}`] : []),
    `- Notes: ${(plan.description || title).replace(/[.\s]+$/, "")}. Added by Voices${agent ? ` with ${agent}` : ""}.`,
  ];
  const log = draft.texts[layout.log];
  changes.push({
    key: "log",
    path: layout.log,
    kind: "log",
    label: "Wiki log",
    detail: log == null ? "New log of changes" : "Records this change",
    before: log ?? null,
    after: log == null ? metaPage("Wiki Log", "log", date, entry) : addLogEntry(touchFrontmatter(log, date, null), entry),
  });
  return changes;
}

// What a change does to a page that already exists, for the preview: the lines it adds ("+")
// and replaces ("−"), with "…" between places far apart. A new page is shown whole.
export function addedLines(before: string | null, after: string) {
  if (before === null) return after;
  let a = before.split("\n"),
    b = after.split("\n");
  // Lines both keep at the start and end need no comparing.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  a = a.slice(start, a.length - end);
  b = b.slice(start, b.length - end);
  if (a.length * b.length > 4e6) return b.map((l) => `+ ${l}`).join("\n");
  // Longest common subsequence of the middle, then walk it.
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1] + 1
          : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
  const out: string[] = [];
  let kept = 0;
  const mark = (line: string) => {
    if (kept && out.length) out.push("…");
    kept = 0;
    out.push(line);
  };
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      kept++;
      i++;
      j++;
    } else if (i < a.length && (j === b.length || common[(i + 1) * width + j] >= common[i * width + j + 1])) mark(`− ${a[i++]}`);
    else mark(`+ ${b[j++]}`);
  }
  return out.join("\n");
}

// A vault-relative path Voices may write: "folder/Page.md", no hidden or parent parts (the
// same rule as electron/vault.cjs, for the browser's folder access).
export function checkPath(path: string) {
  const parts = path.split("/");
  if (
    path.length > 1000 ||
    /[\\\0]/.test(path) ||
    !path.toLowerCase().endsWith(".md") ||
    parts.some((p) => !p || p === "." || p === ".." || p.startsWith(".") || p.length > 255)
  )
    throw new Error("That isn't a page in the vault.");
  return parts;
}
// Checks every page first, so a page edited meanwhile stops the whole change rather than
// half of it; then writes in order (each write checks its page again).
export async function applyChanges(files: VaultFiles, changes: Change[]) {
  for (const change of changes) {
    const now = await files.read(change.path).then(
      (text) => text,
      () => null,
    );
    if (now !== change.before)
      throw new Error(
        change.before === null
          ? `${change.path} was created after Voices read the vault. Prepare the changes again.`
          : `${change.path} changed after Voices read it. Prepare the changes again.`,
      );
  }
  const written: string[] = [];
  for (const change of changes) {
    await files.write(change.path, change.after, change.before);
    written.push(change.path);
  }
  return written;
}
