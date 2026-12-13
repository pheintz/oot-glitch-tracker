/**
 * Review app: the owner's ranked inbox (docs/design.md, "Personal review feed and approval").
 * Plain TypeScript, no framework. Content from sources is only ever set with textContent.
 */

type Tab = "inbox" | "later" | "approved" | "denied" | "filtered" | "drafts";
type Item = {
  id: string;
  source: string;
  url: string;
  title: string | null;
  text: string | null;
  media: { kind: string; thumbnail?: string | null; duration_s?: number | null } | null;
  published_at: string;
  author: {
    name: string;
    url: string | null;
    handle: string | null;
    trust: number | null;
    muted: boolean;
    tracked: boolean;
  };
  review_state: string;
  filter_reason: string | null;
  snooze_until: string | null;
  submitted_by: string | null;
  submit_note: string | null;
  mentions_classic: boolean;
  decision: {
    action: string;
    reason: string | null;
    blurb: string | null;
    glitch_id: string | null;
    published_commit: string | null;
  } | null;
  draft: { id: string; state: string; pr_url: string | null } | null;
};
type Draft = {
  id: string;
  kind: string;
  state: string;
  glitch_slug: string | null;
  pr_url: string | null;
  error: string | null;
  updated_at: string;
  data: { glitch?: Record<string, unknown>; raw_item_ids: string[] };
};
type GlitchHit = { id: string; slug: string; name: string; aliases: string[]; status: string };

const TABS: { id: Tab; label: string }[] = [
  { id: "inbox", label: "Inbox" },
  { id: "later", label: "Later" },
  { id: "approved", label: "Approved" },
  { id: "denied", label: "Denied" },
  { id: "filtered", label: "Filtered" },
  { id: "drafts", label: "Drafts" },
];
const DENY_REASONS: [string, string][] = [
  ["off_topic", "Off-topic"],
  ["not_remake", "Not the remake"],
  ["duplicate", "Duplicate"],
  ["low_quality", "Low quality"],
  ["fake", "Fake"],
];
const SOURCE_LABEL: Record<string, string> = {
  youtube: "YouTube",
  discord: "Discord",
  submit: "Link",
  twitch: "Twitch",
  bluesky: "Bluesky",
  reddit: "Reddit",
  src: "speedrun.com",
  x: "X",
};

// ---------------------------------------------------------------- tiny DOM helpers

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === "class") el.className = String(v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : fmt.format(d);
};

function toast(message: string, isError = false) {
  const t = $("#toast");
  t.textContent = message;
  t.classList.toggle("error", isError);
  t.hidden = false;
  clearTimeout((toast as unknown as { timer?: number }).timer);
  (toast as unknown as { timer?: number }).timer = window.setTimeout(() => (t.hidden = true), 4000);
}

async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: init.body === undefined ? {} : { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

// ---------------------------------------------------------------- state

const state = {
  tab: "inbox" as Tab,
  items: [] as Item[],
  drafts: [] as Draft[],
  cursor: null as string | null,
  focus: 0,
  selected: new Set<string>(),
  loading: false,
  /** The item most recently decided, so u undoes it even after it left the list. */
  lastDecided: null as Item | null,
};

function filterParams(): string {
  const f = new FormData($<HTMLFormElement>("#filters"));
  const p = new URLSearchParams({ tab: state.tab });
  for (const key of ["q", "source", "tracked"]) {
    const v = String(f.get(key) ?? "");
    if (v) p.set(key, v);
  }
  const from = String(f.get("from") ?? "");
  const to = String(f.get("to") ?? "");
  if (from) p.set("from", `${from}T00:00:00Z`);
  if (to) p.set("to", `${to}T23:59:59Z`);
  return p.toString();
}

async function load(reset = true) {
  if (state.loading) return;
  state.loading = true;
  try {
    if (state.tab === "drafts") {
      state.drafts = (await api<{ drafts: Draft[] }>("/drafts")).drafts;
      state.items = [];
      state.cursor = null;
    } else {
      const cursor = reset ? "" : `&cursor=${state.cursor ?? ""}`;
      const page = await api<{ items: Item[]; next_cursor: string | null }>(
        `/feed?${filterParams()}${cursor}`,
      );
      state.items = reset ? page.items : [...state.items, ...page.items];
      state.cursor = page.next_cursor;
      if (reset) {
        state.focus = 0;
        state.selected.clear();
      }
    }
    render();
  } catch (err) {
    toast(`Couldn't load: ${(err as Error).message}`, true);
  } finally {
    state.loading = false;
  }
  void loadStats();
}

async function loadStats() {
  try {
    const s = await api<{
      inbox: number;
      later: number;
      filtered: number;
      unpublished_approvals: number;
      drafts: Record<string, number>;
      last_publish: { at: string; commit: string } | null;
      youtube_quota_today: { youtube_units: number };
      last_24h: Record<string, number>;
    }>("/stats");
    const last24 =
      Object.entries(s.last_24h)
        .map(([k, n]) => `${SOURCE_LABEL[k] ?? k} ${n}`)
        .join(", ") || "none";
    const parts = [
      h("span", {}, `Inbox ${s.inbox}`),
      h("span", {}, `Waiting to publish ${s.unpublished_approvals}`),
      s.drafts.failed ? h("span", { class: "bad" }, `Failed drafts ${s.drafts.failed}`) : null,
      h("span", { title: "Items captured in the last 24 hours" }, `24 h: ${last24}`),
      h("span", {}, `Last publish ${s.last_publish ? when(s.last_publish.at) : "never"}`),
      h(
        "span",
        { title: "YouTube Data API units used today (10,000/day)" },
        `Quota ${s.youtube_quota_today.youtube_units}`,
      ),
    ];
    $("#stats").replaceChildren(...parts.filter((p): p is HTMLSpanElement => p !== null));
    const inboxTab = document.querySelector('[data-tab="inbox"] .count');
    if (inboxTab) inboxTab.textContent = String(s.inbox);
  } catch {
    /* stats are best-effort */
  }
}

// ---------------------------------------------------------------- rendering

function renderTabs() {
  $("#tabs").replaceChildren(
    ...TABS.map((t, i) =>
      h(
        "button",
        {
          type: "button",
          "data-tab": t.id,
          class: t.id === state.tab ? "active" : "",
          title: `${t.label} (${i + 1})`,
        },
        t.label,
        t.id === "inbox" ? h("span", { class: "count" }) : null,
      ),
    ),
  );
  $("#purge-filtered").hidden = state.tab !== "filtered";
}

function youtubeId(url: string): string | null {
  const m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(url) ?? /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(url);
  return m?.[1] ?? null;
}

/** "?t=83" / "&t=1m23s" → seconds, so the player starts at the trick. */
function startSeconds(url: string): number {
  const t = /[?&](?:t|start)=([0-9hms]+)/.exec(url)?.[1];
  if (!t) return 0;
  if (/^\d+s?$/.test(t)) return Number.parseInt(t, 10);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

function embedFor(item: Item): HTMLElement | null {
  const yt = item.source === "youtube" ? youtubeId(item.url) : null;
  if (yt) {
    const start = startSeconds(item.url);
    return h("iframe", {
      src: `https://www.youtube-nocookie.com/embed/${yt}${start ? `?start=${start}` : ""}`,
      title: item.title ?? "Video",
      allow: "encrypted-media; picture-in-picture; fullscreen",
      referrerpolicy: "strict-origin-when-cross-origin",
    });
  }
  const clip = /clips\.twitch\.tv\/([A-Za-z0-9_-]+)|twitch\.tv\/[^/]+\/clip\/([A-Za-z0-9_-]+)/.exec(
    item.url,
  );
  const slug = clip?.[1] ?? clip?.[2];
  if (slug) {
    return h("iframe", {
      src: `https://clips.twitch.tv/embed?clip=${encodeURIComponent(slug)}&parent=${location.hostname}`,
      title: item.title ?? "Clip",
      allow: "fullscreen",
    });
  }
  const post = item.source === "x" ? /\/status\/(\d+)/.exec(item.url)?.[1] : null;
  if (post) {
    return h("iframe", {
      src: `https://x.com/i/videos/tweet/${post}`,
      title: item.title ?? "Video",
      allow: "encrypted-media; picture-in-picture; fullscreen",
    });
  }
  return null;
}

function card(item: Item, index: number): HTMLElement {
  const focused = index === state.focus;
  const trust = item.author.trust;
  const d = item.decision;
  const el = h(
    "article",
    {
      class: `card${focused ? " focused" : ""}${state.selected.has(item.id) ? " selected" : ""}`,
      "data-index": String(index),
      tabindex: "-1",
    },
    h(
      "header",
      {},
      h("input", {
        type: "checkbox",
        class: "pick",
        "aria-label": "Select",
        checked: state.selected.has(item.id),
      }),
      h("span", { class: `src src-${item.source}` }, SOURCE_LABEL[item.source] ?? item.source),
      h(
        "a",
        { href: item.url, target: "_blank", rel: "noopener noreferrer", class: "title" },
        item.title || item.text?.slice(0, 120) || item.url,
      ),
    ),
    h(
      "p",
      { class: "meta" },
      item.author.url
        ? h(
            "a",
            { href: item.author.url, target: "_blank", rel: "noopener noreferrer" },
            item.author.name,
          )
        : item.author.name,
      item.author.tracked ? h("span", { class: "tag good" }, "tracked") : null,
      item.author.muted ? h("span", { class: "tag bad" }, "muted") : null,
      trust !== null
        ? h("span", { class: "tag", title: "Author trust (0.1–1.0)" }, `trust ${trust.toFixed(2)}`)
        : null,
      item.mentions_classic
        ? h(
            "span",
            { class: "tag warn", title: "Mentions the classic N64/3DS game" },
            "mentions classic",
          )
        : null,
      h("span", {}, when(item.published_at)),
      item.media?.duration_s
        ? h(
            "span",
            {},
            `${Math.floor(item.media.duration_s / 60)}:${String(item.media.duration_s % 60).padStart(2, "0")}`,
          )
        : null,
    ),
    item.text && item.title
      ? h("p", { class: "text" }, item.text.slice(0, focused ? 1200 : 240))
      : null,
    item.text && !item.title ? h("blockquote", { class: "text" }, item.text) : null,
    item.submitted_by === "screening"
      ? item.submit_note && item.review_state !== "filtered"
        ? h("p", { class: "note good" }, `Why: ${item.submit_note}`)
        : null
      : item.submitted_by
        ? h(
            "p",
            { class: "note" },
            `Submitted by ${item.submitted_by}${item.submit_note ? `: “${item.submit_note}”` : ""}`,
          )
        : null,
    item.filter_reason
      ? h(
          "p",
          { class: "note" },
          `${item.submitted_by === "screening" ? "Excluded" : "Filtered"}: ${item.filter_reason}`,
        )
      : null,
    d && d.action === "deny"
      ? h("p", { class: "note bad" }, `Denied: ${d.reason?.replace("_", " ")}`)
      : null,
    d && d.action === "approve"
      ? h(
          "p",
          { class: "note good" },
          d.published_commit
            ? "On the site"
            : "Approved, waiting for the next publish (every 15 min)",
          d.blurb ? ` · “${d.blurb}”` : "",
        )
      : null,
    item.draft
      ? h(
          "p",
          { class: `note ${item.draft.state === "failed" ? "bad" : ""}` },
          `Glitch PR: ${item.draft.state}`,
          item.draft.pr_url
            ? h(
                "a",
                { href: item.draft.pr_url, target: "_blank", rel: "noopener noreferrer" },
                " open on GitHub",
              )
            : null,
        )
      : null,
    focused ? h("div", { class: "embed" }, embedFor(item)) : null,
    focused
      ? h(
          "p",
          { class: "actions" },
          ...[
            ["approve", "Approve (a)"],
            ["attach", "Attach (g)"],
            ["new", "New glitch (n)"],
            ["deny", "Deny (d)"],
            ["later", "Later (l)"],
            ["retitle", "Retitle (r)"],
            ["inbox", "Undo (u)"],
          ].map(([act, label]) => h("button", { type: "button", "data-act": act }, label)),
        )
      : null,
  );
  return el;
}

function draftCard(d: Draft): HTMLElement {
  const g = d.data.glitch ?? {};
  return h(
    "article",
    { class: "card" },
    h(
      "header",
      {},
      h("span", { class: "src" }, d.kind.replace("_", " ")),
      h("strong", {}, String(g.name ?? d.glitch_slug ?? d.id)),
    ),
    h(
      "p",
      { class: "meta" },
      h(
        "span",
        { class: `tag ${d.state === "failed" ? "bad" : d.state === "merged" ? "good" : ""}` },
        d.state,
      ),
      h("span", {}, when(d.updated_at)),
    ),
    d.error ? h("p", { class: "note bad" }, d.error) : null,
    h(
      "p",
      { class: "actions" },
      d.pr_url
        ? h("a", { href: d.pr_url, target: "_blank", rel: "noopener noreferrer" }, "Pull request")
        : null,
      d.state === "failed" || d.state === "pending"
        ? h("button", { type: "button", "data-draft-publish": d.id }, "Retry publish")
        : null,
      d.kind !== "attach" && (d.state === "failed" || d.state === "pending")
        ? h("button", { type: "button", class: "ghost", "data-draft-edit": d.id }, "Edit")
        : null,
    ),
  );
}

function render() {
  renderTabs();
  const list = $("#list");
  if (state.tab === "drafts") {
    list.replaceChildren(
      ...(state.drafts.length
        ? state.drafts.map(draftCard)
        : [h("p", { class: "empty" }, "No drafts.")]),
    );
  } else {
    list.replaceChildren(
      ...(state.items.length
        ? state.items.map(card)
        : [h("p", { class: "empty" }, state.tab === "inbox" ? "Inbox zero." : "Nothing here.")]),
    );
  }
  $("#more").hidden = !state.cursor;
  const bulk = $("#bulkbar");
  bulk.hidden = state.selected.size === 0;
  $("#bulk-count").textContent = `${state.selected.size} selected`;
  document.querySelector(".card.focused")?.scrollIntoView({ block: "nearest" });
}

// ---------------------------------------------------------------- actions

const current = () => state.items[state.focus];

/** Remove an item from the list after a decision moved it to another tab. */
function settle(item: Item, newState: string) {
  const stays = (state.tab === "inbox" && newState === "inbox") || state.tab === newState;
  if (!stays) {
    state.items = state.items.filter((i) => i.id !== item.id);
    state.focus = Math.min(state.focus, Math.max(0, state.items.length - 1));
  }
  state.selected.delete(item.id);
  render();
  void loadStats();
}

async function decide(item: Item, body: Record<string, unknown>, message: string) {
  try {
    const res = await api<{ reviewState: string; draftId?: string }>(`/feed/${item.id}/decision`, {
      method: "POST",
      body,
    });
    state.lastDecided = body.action === "inbox" ? null : item;
    toast(
      `${message}${res.draftId ? " · opening a pull request" : ""}${body.action === "inbox" ? "" : " · u to undo"}`,
    );
    settle(item, res.reviewState);
  } catch (err) {
    toast((err as Error).message, true);
  }
}

function ask<T>(
  dialog: HTMLDialogElement,
  setup: (resolve: (v: T | null) => void) => void,
): Promise<T | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: T | null) => {
      if (done) return;
      done = true;
      if (dialog.open) dialog.close();
      resolve(v);
    };
    dialog.addEventListener("close", () => finish(null), { once: true });
    setup(finish);
    dialog.showModal();
  });
}

function askDenyReason(): Promise<string | null> {
  const dialog = $<HTMLDialogElement>("#dlg-deny");
  return ask<string>(dialog, (resolve) => {
    $("#deny-reasons").replaceChildren(
      ...DENY_REASONS.map(([value, label], i) => {
        const b = h("button", { type: "button" }, `${i + 1}. ${label}`);
        b.addEventListener("click", () => resolve(value));
        return b;
      }),
    );
    dialog.onkeydown = (e) => {
      const n = Number(e.key);
      if (n >= 1 && n <= DENY_REASONS.length) {
        e.preventDefault();
        // resolve() closes the dialog, so the page's own 1-6 shortcuts would switch tabs too.
        e.stopPropagation();
        resolve(DENY_REASONS[n - 1]?.[0] ?? null);
      }
    };
  });
}

function askBlurb(): Promise<string | null> {
  const dialog = $<HTMLDialogElement>("#dlg-blurb");
  const field = dialog.querySelector("textarea") as HTMLTextAreaElement;
  field.value = "";
  return ask<string>(dialog, (resolve) => {
    dialog.querySelector("form")?.addEventListener(
      "submit",
      (e) => {
        const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
        if (submitter?.value === "ok") resolve(field.value.trim());
      },
      { once: true },
    );
  });
}

function askTitle(title: string): Promise<string | null> {
  const dialog = $<HTMLDialogElement>("#dlg-title");
  const form = dialog.querySelector("form") as HTMLFormElement;
  const field = dialog.querySelector("input") as HTMLInputElement;
  field.value = title;
  const answer = ask<string>(dialog, (resolve) => {
    form.onsubmit = () => resolve(field.value.trim());
    (form.querySelector("button[value=cancel]") as HTMLButtonElement).onclick = () => resolve(null);
  });
  field.select();
  return answer;
}

async function retitle(item: Item) {
  const title = await askTitle(item.title ?? "");
  if (!title || title === item.title) return;
  try {
    item.title = (
      await api<{ title: string }>(`/feed/${item.id}/title`, { method: "PUT", body: { title } })
    ).title;
    toast(
      item.decision?.published_commit
        ? "Title saved. The site gets it with the next publish"
        : "Title saved",
    );
    render();
  } catch (err) {
    toast((err as Error).message, true);
  }
}

type AttachChoice = { glitch: GlitchHit; edit: boolean };
function askGlitch(): Promise<AttachChoice | null> {
  const dialog = $<HTMLDialogElement>("#dlg-attach");
  const input = dialog.querySelector("input") as HTMLInputElement;
  const results = $("#attach-results");
  input.value = "";
  let hits: GlitchHit[] = [];
  let active = 0;
  return ask<AttachChoice>(dialog, (resolve) => {
    const draw = () =>
      results.replaceChildren(
        ...(hits.length
          ? hits.map((g, i) => {
              const attach = h(
                "button",
                { type: "button", class: "pick-glitch" },
                g.name,
                g.aliases.length ? h("small", {}, ` aka ${g.aliases.join(", ")}`) : null,
              );
              attach.addEventListener("click", () => resolve({ glitch: g, edit: false }));
              const edit = h("button", { type: "button", class: "ghost" }, "Edit");
              edit.addEventListener("click", () => resolve({ glitch: g, edit: true }));
              return h(
                "li",
                { class: i === active ? "active" : "" },
                attach,
                h("span", { class: "tag" }, g.status),
                edit,
              );
            })
          : [h("li", { class: "empty" }, "No matching glitches.")]),
      );
    const search = async () => {
      try {
        hits = (
          await api<{ glitches: GlitchHit[] }>(
            `/glitches/search?q=${encodeURIComponent(input.value)}`,
          )
        ).glitches;
      } catch (err) {
        hits = [];
        toast((err as Error).message, true);
      }
      active = 0;
      draw();
    };
    input.oninput = () => void search();
    input.onkeydown = (e) => {
      if (e.key === "ArrowDown") active = Math.min(hits.length - 1, active + 1);
      else if (e.key === "ArrowUp") active = Math.max(0, active - 1);
      else if (e.key === "Enter") {
        e.preventDefault();
        const g = hits[active];
        if (g) resolve({ glitch: g, edit: false });
        return;
      } else return;
      e.preventDefault();
      draw();
    };
    void search();
    setTimeout(() => input.focus(), 0);
  });
}

// ---------------------------------------------------------------- glitch editor

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
const splitList = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

function glitchFromForm(form: HTMLFormElement): Record<string, unknown> {
  const f = new FormData(form);
  const str = (k: string) => String(f.get(k) ?? "").trim();
  const versions = str("versions")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [version = "", result = "", tested = new Date().toISOString().slice(0, 10)] =
        l.split(/\s+/);
      return { version, works: /^(works|yes|y|true)$/i.test(result), tested };
    });
  const g: Record<string, unknown> = {
    name: str("name"),
    slug: str("slug"),
    summary: str("summary"),
    aliases: splitList(str("aliases")),
    requirements: splitList(str("requirements")),
    category: str("category"),
    status: str("status"),
    age: str("age"),
    rta_viable: f.get("rta_viable") === "on",
    versions,
    patched_in: str("patched_in") || null,
    discovered_by: str("discoverer")
      ? [
          {
            name: str("discoverer"),
            ...(str("discoverer_url") ? { url: str("discoverer_url") } : {}),
          },
        ]
      : [],
  };
  if (str("setup")) g.setup = str("setup");
  if (str("first_seen")) g.first_seen = str("first_seen");
  return g;
}

function fillForm(form: HTMLFormElement, g: Record<string, any>) {
  const set = (name: string, value: unknown) => {
    const el = form.elements.namedItem(name) as HTMLInputElement | null;
    if (!el) return;
    if (el.type === "checkbox") el.checked = Boolean(value);
    else el.value = value === undefined || value === null ? "" : String(value);
  };
  set("name", g.name);
  set("slug", g.slug);
  set("summary", g.summary);
  set("aliases", (g.aliases ?? []).join(", "));
  set("requirements", (g.requirements ?? []).join(", "));
  set("category", g.category ?? "clip");
  set("status", g.status ?? "rumored");
  set("age", g.age ?? "both");
  set("rta_viable", g.rta_viable ?? false);
  set("setup", g.setup);
  set(
    "versions",
    (g.versions ?? [])
      .map((v: any) => `${v.version} ${v.works ? "works" : "fails"} ${v.tested}`)
      .join("\n"),
  );
  set("patched_in", g.patched_in);
  set("first_seen", g.first_seen);
  set("discoverer", g.discovered_by?.[0]?.name);
  set("discoverer_url", g.discovered_by?.[0]?.url);
}

async function openEditor(opts: {
  kind: "new_glitch" | "edit";
  item?: Item;
  slug?: string;
  draft?: Draft;
}) {
  const dialog = $<HTMLDialogElement>("#dlg-editor");
  const form = $<HTMLFormElement>("#editor");
  const error = $("#editor-error");
  form.reset();
  error.hidden = true;
  let draftId = opts.draft?.id ?? null;
  const kind = opts.draft ? (opts.draft.kind as "new_glitch" | "edit") : opts.kind;
  const rawItemIds = opts.draft?.data.raw_item_ids ?? (opts.item ? [opts.item.id] : []);
  let slug = opts.draft?.glitch_slug ?? opts.slug ?? null;

  if (opts.draft?.data.glitch) fillForm(form, opts.draft.data.glitch);
  else if (kind === "edit" && slug) {
    try {
      fillForm(form, (await api<{ glitch: Record<string, unknown> }>(`/glitches/${slug}`)).glitch);
    } catch (err) {
      toast(`Couldn't load the glitch: ${(err as Error).message}`, true);
      return;
    }
  } else if (opts.item) {
    fillForm(form, {
      name: opts.item.title ?? "",
      slug: slugify(opts.item.title ?? ""),
      first_seen: opts.item.published_at,
    });
  }
  $("#editor-title").textContent = kind === "edit" ? `Edit ${slug}` : "New glitch";
  (form.elements.namedItem("slug") as HTMLInputElement).readOnly = kind === "edit";
  const nameInput = form.elements.namedItem("name") as HTMLInputElement;
  nameInput.oninput = () => {
    if (kind === "new_glitch")
      (form.elements.namedItem("slug") as HTMLInputElement).value = slugify(nameInput.value);
  };

  const save = async (): Promise<string | null> => {
    if (!form.reportValidity()) return null;
    const glitch = glitchFromForm(form);
    if (kind === "edit") slug ??= String(glitch.slug);
    try {
      if (draftId)
        await api(`/drafts/${draftId}`, {
          method: "PUT",
          body: { glitch, raw_item_ids: rawItemIds },
        });
      else
        draftId = (
          await api<{ id: string }>("/drafts", {
            method: "POST",
            body: {
              kind,
              raw_item_ids: rawItemIds,
              glitch,
              ...(kind === "edit" ? { glitch_slug: slug } : {}),
            },
          })
        ).id;
      return draftId;
    } catch (err) {
      error.textContent = (err as Error).message;
      error.hidden = false;
      return null;
    }
  };
  $("#editor-save").onclick = async () => {
    if (await save()) {
      toast("Draft saved");
      dialog.close();
      if (state.tab === "drafts") void load();
    }
  };
  $("#editor-publish").onclick = async () => {
    const id = await save();
    if (!id) return;
    try {
      const res = await api<{ prUrl: string; autoMerge: boolean; note?: string }>(
        `/drafts/${id}/publish`,
        { method: "POST", body: {} },
      );
      toast(
        res.autoMerge
          ? "Pull request opened; it merges when checks pass"
          : `Pull request opened${res.note ? ` (${res.note})` : ""}`,
      );
      dialog.close();
      if (opts.item) settle(opts.item, "approved");
      else void load();
    } catch (err) {
      error.textContent = (err as Error).message;
      error.hidden = false;
    }
  };
  dialog.showModal();
}

// ---------------------------------------------------------------- author actions

async function author(item: Item, action: "trust" | "mute") {
  if (!item.author.handle) {
    toast("This author has no stable ID to trust or mute.", true);
    return;
  }
  try {
    await api(
      `/authors/${encodeURIComponent(item.source)}/${encodeURIComponent(item.author.handle)}`,
      { method: "POST", body: { action } },
    );
    toast(
      action === "trust"
        ? `Trusted ${item.author.name}; added to tracked sources with the next publish`
        : `Muted ${item.author.name}; future items go to Filtered`,
    );
    void load(false);
  } catch (err) {
    toast((err as Error).message, true);
  }
}

// ---------------------------------------------------------------- bulk

async function bulk(action: "deny" | "later", ids: string[]) {
  if (ids.length === 0) return;
  const reason = action === "deny" ? await askDenyReason() : undefined;
  if (action === "deny" && !reason) return;
  try {
    for (let i = 0; i < ids.length; i += 200) {
      await api("/feed/bulk", {
        method: "POST",
        body: { ids: ids.slice(i, i + 200), action, reason },
      });
    }
    toast(
      `${action === "deny" ? "Denied" : "Snoozed"} ${ids.length} item${ids.length === 1 ? "" : "s"}`,
    );
    state.selected.clear();
    void load();
  } catch (err) {
    toast((err as Error).message, true);
  }
}

// ---------------------------------------------------------------- input

function setTab(tab: Tab) {
  state.tab = tab;
  location.hash = tab;
  void load();
}

const anyDialogOpen = () => Boolean(document.querySelector("dialog[open]"));

document.addEventListener("keydown", async (e) => {
  const target = e.target instanceof HTMLElement ? e.target : document.body;
  if (anyDialogOpen() || e.metaKey || e.ctrlKey || e.altKey) return;
  if (target.closest("input, textarea, select")) {
    if (e.key === "Escape") target.blur();
    return;
  }
  const item = current();
  const key = e.key;
  const tabIndex = Number(key) - 1;
  const tabByKey = TABS[tabIndex];
  if (tabByKey) return setTab(tabByKey.id);
  switch (key) {
    case "j":
      state.focus = Math.min(state.items.length - 1, state.focus + 1);
      return render();
    case "k":
      state.focus = Math.max(0, state.focus - 1);
      return render();
    case "/":
      e.preventDefault();
      return ($("#filters").querySelector("input[name=q]") as HTMLInputElement).focus();
    case "?":
      return $<HTMLDialogElement>("#dlg-help").showModal();
  }
  if (key === "u") {
    const target = state.lastDecided ?? item;
    if (target) await decide(target, { action: "inbox" }, "Undone: back in the inbox");
    if (state.tab === "inbox") void load();
    return;
  }
  if (!item) return;
  switch (key) {
    case "a":
      return decide(item, { action: "approve" }, "Approved");
    case "A": {
      const blurb = await askBlurb();
      if (blurb !== null) await decide(item, { action: "approve", blurb }, "Approved");
      return;
    }
    case "g": {
      const choice = await askGlitch();
      if (!choice) return;
      if (choice.edit) return openEditor({ kind: "edit", slug: choice.glitch.slug, item });
      return decide(
        item,
        { action: "approve", glitch: { id: choice.glitch.id, slug: choice.glitch.slug } },
        `Approved and attached to ${choice.glitch.name}`,
      );
    }
    case "n":
      return openEditor({ kind: "new_glitch", item });
    case "d": {
      const reason = await askDenyReason();
      if (reason) await decide(item, { action: "deny", reason }, "Denied");
      return;
    }
    case "r":
      e.preventDefault(); // or the "r" lands in the dialog's text field
      return retitle(item);
    case "l":
      return decide(item, { action: "later" }, "Snoozed for 24 h");
    case "o":
      window.open(item.url, "_blank", "noopener,noreferrer");
      return;
    case "t":
      return author(item, "trust");
    case "m":
      return author(item, "mute");
    case "x":
      if (state.selected.has(item.id)) state.selected.delete(item.id);
      else state.selected.add(item.id);
      return render();
  }
});

document.addEventListener("click", async (e) => {
  const el = e.target as HTMLElement;
  const tab = el.closest<HTMLElement>("[data-tab]")?.dataset.tab as Tab | undefined;
  if (tab) return setTab(tab);

  const cardEl = el.closest<HTMLElement>(".card[data-index]");
  if (cardEl) {
    const index = Number(cardEl.dataset.index);
    const item = state.items[index];
    if (!item) return;
    if (el.classList.contains("pick")) {
      if ((el as HTMLInputElement).checked) state.selected.add(item.id);
      else state.selected.delete(item.id);
      return render();
    }
    const act = el.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act) {
      state.focus = index;
      const map: Record<string, string> = {
        approve: "a",
        attach: "g",
        new: "n",
        deny: "d",
        later: "l",
        retitle: "r",
        inbox: "u",
      };
      document.dispatchEvent(new KeyboardEvent("keydown", { key: map[act] ?? "" }));
      return;
    }
    if (state.focus !== index && !el.closest("a, iframe")) {
      state.focus = index;
      render();
    }
    return;
  }

  const publishId = el.closest<HTMLElement>("[data-draft-publish]")?.dataset.draftPublish;
  if (publishId) {
    try {
      const res = await api<{ prUrl: string }>(`/drafts/${publishId}/publish`, {
        method: "POST",
        body: {},
      });
      toast(`Pull request: ${res.prUrl}`);
    } catch (err) {
      toast((err as Error).message, true);
    }
    return void load();
  }
  const editId = el.closest<HTMLElement>("[data-draft-edit]")?.dataset.draftEdit;
  if (editId) {
    const draft = state.drafts.find((d) => d.id === editId);
    if (draft) return openEditor({ kind: draft.kind as "new_glitch" | "edit", draft });
  }

  const bulkAct = el.closest<HTMLElement>("[data-bulk]")?.dataset.bulk;
  if (bulkAct === "clear") {
    state.selected.clear();
    return render();
  }
  if (bulkAct === "deny" || bulkAct === "later") return bulk(bulkAct, [...state.selected]);
});

$("#more").addEventListener("click", () => void load(false));
$("#help-btn").addEventListener("click", () => $<HTMLDialogElement>("#dlg-help").showModal());
$("#filters").addEventListener("change", () => void load());
$("#filters").addEventListener("submit", (e) => {
  e.preventDefault();
  void load();
});
let searchTimer = 0;
$("#filters").addEventListener("input", (e) => {
  if ((e.target as HTMLInputElement).name !== "q") return;
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => void load(), 300);
});
$("#purge-filtered").addEventListener("click", async () => {
  const cutoff = `${new Date(Date.now() - 7 * 86400e3).toISOString().slice(0, 19)}Z`;
  const ids: string[] = [];
  let cursor: string | null = "0";
  while (cursor !== null) {
    const page: { items: Item[]; next_cursor: string | null } = await api(
      `/feed?tab=filtered&to=${cutoff}&limit=100&cursor=${cursor}`,
    );
    ids.push(...page.items.map((i) => i.id));
    cursor = page.next_cursor;
  }
  if (ids.length === 0) return toast("Nothing filtered older than 7 days.");
  if (confirm(`Deny ${ids.length} filtered item${ids.length === 1 ? "" : "s"} older than 7 days?`))
    await bulk("deny", ids);
});

const initial = location.hash.slice(1) as Tab;
if (TABS.some((t) => t.id === initial)) state.tab = initial;
renderTabs();
void load();
