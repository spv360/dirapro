// Boots the production build (run `npm run build` first) and exercises accounts, profiles and media over HTTP.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

type Server = { child: ChildProcess; base: string };

function stop(child: ChildProcess) {
  if (child.pid) process.kill(-child.pid);
}

async function start(port: number, env: Record<string, string>): Promise<Server> {
  const child = spawn("npx", ["next", "start", "-p", String(port)], {
    env: { ...process.env, DIRA_DATA_DIR: mkdtempSync(path.join(tmpdir(), "dira-acct-")), ...env },
    stdio: "ignore",
    detached: true,
  });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(base)).ok) return { child, base };
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  stop(child);
  throw new Error("server did not start");
}

/** Minimal browser: keeps the session cookie and sends a same-origin Origin header. */
class Client {
  cookie = "";
  base: string;
  constructor(base: string) {
    this.base = base;
  }

  async req(method: string, url: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { Origin: this.base, ...extra };
    if (this.cookie) headers.Cookie = this.cookie;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
    const response = await fetch(this.base + url, { method, headers, body: payload, redirect: "manual" });
    const set = response.headers.get("set-cookie");
    if (set) {
      const pair = set.split(";")[0];
      this.cookie = pair.endsWith("=") ? "" : pair;
    }
    return response;
  }
  json = async (method: string, url: string, body?: unknown) => {
    const response = await this.req(method, url, body);
    return { status: response.status, body: await response.json().catch(() => ({})), headers: response.headers };
  };
}

// 1x1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const upload = (bytes: Buffer, type: string, name = "a.png") => {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type }), name);
  return form;
};

const account = (n: string) => ({ fullName: `Test ${n}`, email: `${n}@example.com`, username: `user-${n}`, password: "correct-horse-9", terms: true });

describe("local accounts", () => {
  let server: Server;
  before(async () => { server = await start(3081, { DIRA_SESSION_TTL_SECONDS: "60" }); });
  after(() => stop(server.child));

  const a = () => new Client(server.base);
  let alice: Client;
  let bob: Client;
  let aliceProfileId = "";

  test("registration validates, creates a session and rejects duplicates", async () => {
    alice = a();
    assert.equal((await alice.json("POST", "/api/auth/register", { ...account("alice"), password: "short" })).status, 422);
    assert.equal((await alice.json("POST", "/api/auth/register", { ...account("alice"), username: "alex-morgan" })).status, 422);
    assert.equal((await alice.json("POST", "/api/auth/register", { ...account("alice"), terms: false })).status, 422);

    const created = await alice.json("POST", "/api/auth/register", account("alice"));
    assert.equal(created.status, 201);
    assert.ok(!JSON.stringify(created.body).includes("passwordHash"));
    const cookie = created.headers.get("set-cookie") ?? "";
    assert.match(cookie, /dira_session=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=lax/i);

    assert.equal((await a().json("POST", "/api/auth/register", { ...account("alice"), username: "other-name" })).status, 409);
    assert.equal((await a().json("POST", "/api/auth/register", { ...account("zed"), email: "alice@example.com" })).status, 409);
    assert.equal((await a().json("POST", "/api/auth/register", { ...account("alice"), email: "new@example.com" })).status, 409);
  });

  test("cross-origin registration is rejected", async () => {
    const response = await fetch(server.base + "/api/auth/register", {
      method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: JSON.stringify(account("evil")),
    });
    assert.equal(response.status, 403);
  });

  test("username availability endpoint", async () => {
    assert.equal((await a().json("GET", "/api/auth/username?u=user-alice")).body.available, false);
    assert.equal((await a().json("GET", "/api/auth/username?u=fresh-name")).body.available, true);
    assert.equal((await a().json("GET", "/api/auth/username?u=admin")).body.available, false);
  });

  test("login: wrong password is generic, email and username both work", async () => {
    const wrong = await a().json("POST", "/api/auth/login", { identifier: "alice@example.com", password: "wrong-password-1" });
    const unknown = await a().json("POST", "/api/auth/login", { identifier: "nobody@example.com", password: "wrong-password-1" });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.error, unknown.body.error);

    const byEmail = a();
    assert.equal((await byEmail.json("POST", "/api/auth/login", { identifier: "ALICE@example.com", password: "correct-horse-9" })).status, 200);
    const byName = a();
    assert.equal((await byName.json("POST", "/api/auth/login", { identifier: "user-alice", password: "correct-horse-9" })).status, 200);
  });

  test("login is throttled after repeated failures", async () => {
    let last = 0;
    for (let i = 0; i < 7; i++) last = (await a().json("POST", "/api/auth/login", { identifier: "throttle@example.com", password: "nope-nope-1" })).status;
    assert.equal(last, 429);
  });

  test("profile API requires a session", async () => {
    assert.equal((await a().json("GET", "/api/profile")).status, 401);
    assert.equal((await a().json("PATCH", "/api/profile", { section: "about", data: {} })).status, 401);
    assert.equal((await a().json("POST", "/api/profile/publish", { published: true })).status, 401);
    assert.equal((await a().json("POST", "/api/profile/media")).status, 401);
    assert.equal((await a().req("GET", "/dashboard")).status, 307);
  });

  test("owner builds the profile; drafts stay private until published", async () => {
    const draft = await alice.json("GET", "/api/profile");
    assert.equal(draft.status, 200);
    aliceProfileId = draft.body.profile.profile.id;
    assert.equal(draft.body.profile.profile.status, "draft");

    // cannot publish without headline
    assert.equal((await alice.json("POST", "/api/profile/publish", { published: true })).status, 422);

    const identity = await alice.json("PATCH", "/api/profile", { section: "identity", data: { fullName: "Dr Alice Test", headline: "Cardiologist", username: "user-alice", location: "Pune", profileImage: null, coverImage: null } });
    assert.equal(identity.status, 200);
    assert.equal((await alice.json("PATCH", "/api/profile", { section: "about", data: { biography: "Alice is a cardiologist.", interests: ["Heart health"] } })).status, 200);
    const expertise = await alice.json("PATCH", "/api/profile", { section: "expertise", data: [{ name: "Cardiology", category: "domain" }] });
    assert.equal(expertise.status, 200);
    assert.equal((await alice.json("PATCH", "/api/profile", { section: "experience", data: [{ title: "Consultant", organization: "City Hospital", startDate: "2019-04", current: true }] })).status, 200);
    assert.equal((await alice.json("PATCH", "/api/profile", { section: "presence", data: [{ platform: "GitHub", label: "alice", url: "https://github.com/alice" }] })).status, 200);
    const knowledge = await alice.json("PATCH", "/api/profile", { section: "knowledge", data: [{
      title: "Heart health research",
      description: "A practical review of preventive cardiology.",
      relevantTopics: ["Cardiology", "Prevention"],
      url: "https://example.com/heart-health",
    }] });
    assert.equal(knowledge.status, 200);
    const knowledgeId = knowledge.body.profile.knowledge[0].id as string;
    assert.equal((await alice.json("PATCH", "/api/profile", { section: "presence", data: [{ platform: "Website", url: "javascript:alert(1)" }] })).status, 422);
    assert.equal((await alice.json("PATCH", "/api/profile", { section: "knowledge", data: [{ title: "", url: "javascript:alert(1)" }] })).status, 422);
    assert.equal((await alice.json("PATCH", "/api/profile", { section: "nonsense", data: [] })).status, 400);

    // persisted across a fresh login (new session)
    const again = a();
    await again.json("POST", "/api/auth/login", { identifier: "user-alice", password: "correct-horse-9" });
    const reloaded = await again.json("GET", "/api/profile");
    assert.equal(reloaded.body.profile.expertise[0].name, "Cardiology");
    assert.equal(reloaded.body.profile.knowledge[0].title, "Heart health research");
    assert.deepEqual(reloaded.body.profile.knowledge[0].relevantTopics, ["Cardiology", "Prevention"]);
    assert.equal(reloaded.body.profile.completion.percent > 0, true);

    // draft: owner 200, anonymous and other users 404
    assert.equal((await alice.req("GET", "/profile/user-alice")).status, 200);
    assert.equal((await a().req("GET", "/profile/user-alice")).status, 404);

    bob = a();
    assert.equal((await bob.json("POST", "/api/auth/register", account("bob"))).status, 201);
    assert.equal((await bob.req("GET", "/profile/user-alice")).status, 404);

    assert.equal((await alice.json("POST", "/api/profile/publish", { published: true })).status, 200);
    const publicPage = await a().req("GET", "/profile/user-alice");
    assert.equal(publicPage.status, 200);
    const html = await publicPage.text();
    assert.match(html, /Dr Alice Test/);
    assert.match(html, /Cardiology/);
    assert.match(html, /City Hospital/);
    assert.match(html, /Heart health research/);
    assert.match(html, /A practical review of preventive cardiology/);
    assert.match(html, /Prevention/);
    assert.match(html, /https:\/\/example\.com\/heart-health/);
    assert.match(html, /Relevant topics/);
    assert.doesNotMatch(html, /alex morgan/i);

    assert.equal((await alice.json("PATCH", "/api/profile", { section: "knowledge", data: [{
      id: knowledgeId,
      title: "Updated heart health research",
      description: "An updated review of preventive cardiology.",
      relevantTopics: ["Cardiology"],
      url: "",
    }] })).status, 200);
    const updatedHtml = await (await a().req("GET", "/profile/user-alice")).text();
    assert.match(updatedHtml, /Updated heart health research/);
    assert.match(updatedHtml, /An updated review of preventive cardiology/);
    assert.doesNotMatch(updatedHtml, /https:\/\/example\.com\/heart-health/);

    assert.equal((await alice.json("PATCH", "/api/profile", { section: "knowledge", data: [] })).status, 200);
    assert.doesNotMatch(await (await a().req("GET", "/profile/user-alice")).text(), /Updated heart health research/);

    assert.equal((await alice.json("POST", "/api/profile/publish", { published: false })).status, 200);
    assert.equal((await a().req("GET", "/profile/user-alice")).status, 404);
    await alice.json("POST", "/api/profile/publish", { published: true });

    const blanked = await alice.json("PATCH", "/api/profile", { section: "identity", data: { fullName: "Dr Alice Test", headline: "  ", username: "user-alice", location: "Pune", profileImage: null, coverImage: null } });
    assert.equal(blanked.status, 422);
    assert.match(blanked.body.errors.headline, /unpublish/);
  });

  test("hero shows Known For and the biography preview once each, separately from expertise", async () => {
    const dora = a();
    assert.equal((await dora.json("POST", "/api/auth/register", account("dora"))).status, 201);
    const save = async (section: string, data: unknown) =>
      assert.equal((await dora.json("PATCH", "/api/profile", { section, data })).status, 200);
    const page = async () => {
      const html = (await (await dora.req("GET", "/profile/user-dora")).text()).replace(/<script[\s\S]*?<\/script>/g, "");
      return { html, hero: /<section class="profile-hero"[\s\S]*?<\/section>/.exec(html)![0] };
    };
    const times = (text: string, part: string) => text.split(part).length - 1;
    const biography = "Dora studies rivers. Dora advises cities. Dora also teaches.";

    await save("expertise", [{ name: "Hydrology", category: "domain" }]);
    const empty = await page();
    assert.doesNotMatch(empty.hero, /Known for|Hydrology|profile-summary|profile-biography-preview/);
    assert.match(empty.html, /Hydrology/);

    await save("about", { biography, knownFor: "", interests: [] });
    const biographyOnly = await page();
    assert.equal(times(biographyOnly.hero, "Dora studies rivers."), 1);
    assert.doesNotMatch(biographyOnly.hero, /Known for|Dora also teaches/);
    assert.equal(times(biographyOnly.html, "Dora also teaches."), 1);

    await save("about", { biography, knownFor: "Making floods predictable", interests: [] });
    const both = await page();
    assert.equal(times(both.hero, "Making floods predictable"), 1);
    assert.equal(times(both.hero, "Dora studies rivers."), 1);
    assert.match(both.hero, /Known for/);
    assert.doesNotMatch(both.hero, /Hydrology/);
    assert.equal(times(both.html, "Dora also teaches."), 1);
    assert.match(both.html, /Hydrology/);
  });

  test("social preview metadata is per profile, public only and server rendered", async () => {
    const head = async (url: string, client = a()) => {
      const response = await client.req("GET", url, undefined, { "User-Agent": "TelegramBot (like TwitterBot)" });
      const html = await response.text();
      return { status: response.status, html, head: html.slice(0, html.indexOf("</head>")) };
    };
    const meta = (html: string, key: string) =>
      new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`).exec(html)?.[1];
    const create = async (name: string, headline: string, knownFor: string, photo: boolean) => {
      const client = a();
      assert.equal((await client.json("POST", "/api/auth/register", account(name))).status, 201);
      const uploaded = photo ? await client.json("POST", "/api/profile/media", upload(PNG, "image/png")) : null;
      assert.equal((await client.json("PATCH", "/api/profile", { section: "identity", data: {
        fullName: `Share ${name}`, headline, username: `user-${name}`, location: "",
        profileImage: uploaded?.body.media ?? null, coverImage: null,
      } })).status, 200);
      assert.equal((await client.json("PATCH", "/api/profile", { section: "about", data: { biography: "", knownFor, interests: [], careerFocus: "" } })).status, 200);
      return client;
    };

    const gita = await create("gita", "Barrister", "Gita is known for land law.", true);
    const draft = await head("/profile/user-gita", gita);
    assert.equal(draft.status, 200);
    assert.doesNotMatch(draft.head, /Share gita|Barrister|land law|og:url|rel="canonical"/);
    assert.doesNotMatch(draft.html, /profile-share-trigger/);
    assert.equal((await head("/profile/user-gita")).status, 404);
    assert.doesNotMatch((await head("/profile/user-gita")).html, /land law|Barrister/);

    const hari = await create("hari", "Curator", "Hari is known for city museums.", false);
    for (const client of [gita, hari]) {
      assert.equal((await client.json("POST", "/api/profile/publish", { published: true })).status, 200);
    }

    const first = await head("/profile/user-gita");
    assert.equal(meta(first.head, "og:title"), "Share gita — Barrister");
    assert.equal(meta(first.head, "og:description"), "Gita is known for land law.");
    assert.equal(meta(first.head, "og:url"), "https://www.dira.world/profile/user-gita");
    assert.equal(meta(first.head, "og:site_name"), "DiraPro");
    assert.equal(meta(first.head, "twitter:card"), "summary");
    assert.match(first.head, /<link rel="canonical" href="https:\/\/www\.dira\.world\/profile\/user-gita"/);
    assert.match(first.html, /profile-share-trigger/);
    assert.doesNotMatch(first.head, /@example\.com/);
    const image = new URL(meta(first.head, "og:image")!);
    const served = await a().req("GET", image.pathname);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "image/png");

    const second = await head("/profile/user-hari");
    assert.equal(meta(second.head, "og:title"), "Share hari — Curator");
    assert.equal(meta(second.head, "og:description"), "Hari is known for city museums.");
    assert.equal(meta(second.head, "og:image"), "https://www.dira.world/og-profile");
    assert.equal(meta(second.head, "twitter:card"), "summary_large_image");
    const fallback = await a().req("GET", "/og-profile");
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers.get("content-type"), "image/png");

    assert.equal((await gita.json("POST", "/api/profile/publish", { published: false })).status, 200);
    assert.equal((await head("/profile/user-gita")).status, 404);
    assert.equal((await a().req("GET", image.pathname)).status, 404);
  });

  test("onboarding data and Completion Workspace report the same percentage as a profile fills up", async () => {
    const erin = a();
    assert.equal((await erin.json("POST", "/api/auth/register", account("erin"))).status, 201);
    const save = async (section: string, data: unknown) =>
      assert.equal((await erin.json("PATCH", "/api/profile", { section, data })).status, 200);
    const identity = (location: string) =>
      ({ fullName: "Erin Test", headline: "Architect", username: "user-erin", location, profileImage: null, coverImage: null });
    const check = async (percent: number) => {
      const { completion } = (await erin.json("GET", "/api/profile")).body.profile;
      assert.equal(completion.percent, percent);
      const dashboard = await (await erin.req("GET", "/dashboard")).text();
      assert.match(dashboard, new RegExp(`aria-valuenow="${percent}"`));
      assert.equal((await erin.req("GET", "/onboarding")).status, 200);
      return completion.missing as string[];
    };

    await check(0);
    await save("identity", identity(""));
    assert.ok((await check(20)).includes("Identity"));
    await save("identity", identity("Pune"));
    await save("about", { biography: "Erin designs hospitals.", interests: [] });
    await save("expertise", [{ name: "Healthcare design", category: "domain" }]);
    assert.deepEqual(await check(90), ["Profile photograph", "Experience", "Education", "Recognition", "Contributions", "Public presence"]);
  });

  test("completion workspace reflects saved data and only the signed-in owner", async () => {
    const carol = a();
    assert.equal((await carol.json("POST", "/api/auth/register", account("carol"))).status, 201);
    const dashboard = async () => (await carol.req("GET", "/dashboard")).text();
    const state = (html: string, area: string) => new RegExp(`data-area="${area}" data-state="(\\w+)"`).exec(html)?.[1];

    const fresh = await dashboard();
    assert.equal(state(fresh, "education"), "empty");
    assert.match(fresh, /aria-valuenow="0"/);
    assert.doesNotMatch(fresh, /alice|City Hospital/i);

    assert.equal((await carol.json("PATCH", "/api/profile", { section: "education", data: [{ institution: "AIIMS" }] })).status, 200);
    assert.equal(state(await dashboard(), "education"), "complete");
    // unchanged on refresh, and core percentage is unaffected by optional sections
    const refreshed = await dashboard();
    assert.equal(state(refreshed, "education"), "complete");
    assert.match(refreshed, /aria-valuenow="0"/);
  });

  test("portfolio CRUD, ownership and published visibility", async () => {
    const imageUpload = await alice.json("POST", "/api/profile/media", upload(PNG, "image/png"));
    assert.equal(imageUpload.status, 201);
    const image = imageUpload.body.media;
    assert.ok(image?.file);

    assert.equal((await alice.json("PATCH", "/api/profile", {
      section: "portfolio",
      data: [{ title: "No image or link" }],
    })).status, 422);

    assert.equal((await alice.json("POST", "/api/profile/publish", { published: false })).status, 200);
    const created = await alice.json("PATCH", "/api/profile", {
      section: "portfolio",
      data: [
        {
          title: "Community clinic",
          description: "A public health initiative.",
          media: image,
          url: "https://example.com/clinic",
          category: "Healthcare",
        },
        {
          title: "Research archive",
          description: "A collection of published research.",
          url: "https://example.com/research",
        },
      ],
    });
    assert.equal(created.status, 200);
    const [clinic, archive] = created.body.profile.portfolio;
    const mediaUrl = `/api/media/profile/${aliceProfileId}/${image.file}`;

    assert.equal((await a().req("GET", "/profile/user-alice")).status, 404);
    assert.equal((await a().req("GET", mediaUrl)).status, 404);
    assert.equal((await alice.json("POST", "/api/profile/publish", { published: true })).status, 200);

    const publicPage = await a().req("GET", "/profile/user-alice");
    assert.equal(publicPage.status, 200);
    const html = await publicPage.text();
    assert.match(html, /Community clinic/);
    assert.match(html, /A public health initiative/);
    assert.match(html, /Healthcare/);
    assert.match(html, /Research archive/);
    assert.match(html, /https:\/\/example\.com\/research/);
    assert.match(html, new RegExp(image.file.replaceAll(".", "\\.")));
    assert.equal((await a().req("GET", mediaUrl)).status, 200);

    const forged = await bob.json("PATCH", "/api/profile", {
      section: "portfolio",
      data: [{ id: clinic.id, title: "Forged", url: "https://example.com/forged" }],
    });
    assert.equal(forged.status, 200);
    assert.notEqual(forged.body.profile.portfolio[0].id, clinic.id);
    assert.equal((await alice.json("GET", "/api/profile")).body.profile.portfolio[0].title, "Community clinic");

    const updated = await alice.json("PATCH", "/api/profile", {
      section: "portfolio",
      data: [
        { ...clinic, title: "Updated community clinic", description: "An updated public health initiative." },
        archive,
      ],
    });
    assert.equal(updated.status, 200);
    const updatedHtml = await (await a().req("GET", "/profile/user-alice")).text();
    assert.match(updatedHtml, /Updated community clinic/);
    assert.match(updatedHtml, /An updated public health initiative/);

    const removed = await alice.json("PATCH", "/api/profile", {
      section: "portfolio",
      data: [updated.body.profile.portfolio[0]],
    });
    assert.equal(removed.status, 200);
    assert.doesNotMatch(await (await a().req("GET", "/profile/user-alice")).text(), /Research archive/);

    assert.equal((await alice.json("PATCH", "/api/profile", { section: "portfolio", data: [] })).status, 200);
    assert.doesNotMatch(await (await a().req("GET", "/profile/user-alice")).text(), /Updated community clinic/);
    assert.equal((await a().req("GET", mediaUrl)).status, 404);
  });

  test("users cannot read or modify each other's data", async () => {
    const bobProfile = await bob.json("GET", "/api/profile");
    assert.equal(bobProfile.body.profile.expertise.length, 0);
    assert.equal(bobProfile.body.profile.knowledge.length, 0);
    assert.notEqual(bobProfile.body.profile.profile.id, aliceProfileId);

    // Bob submits Alice's item id; it must not be reused or touch Alice's row.
    const aliceItemId = (await alice.json("GET", "/api/profile")).body.profile.expertise[0].id;
    const forged = await bob.json("PATCH", "/api/profile", { section: "expertise", data: [{ id: aliceItemId, name: "Forged" }] });
    assert.equal(forged.status, 200);
    assert.notEqual(forged.body.profile.expertise[0].id, aliceItemId);
    assert.equal((await alice.json("GET", "/api/profile")).body.profile.expertise[0].name, "Cardiology");

    // Bob cannot claim Alice's username or image
    assert.equal((await bob.json("PATCH", "/api/profile", { section: "identity", data: { fullName: "Bob", username: "user-alice" } })).status, 409);
    assert.equal(
      (await bob.json("PATCH", "/api/profile", { section: "identity", data: { fullName: "Bob", username: "user-bob", profileImage: { file: "00000000-0000-4000-8000-000000000000.png", mimeType: "image/png", size: 10 } } })).status,
      422,
    );
  });

  test("media: validation, ownership and visibility", async () => {
    assert.equal((await alice.json("POST", "/api/profile/media", { type: "image/png", size: PNG.length })).body.proxy, true);
    assert.equal((await alice.json("POST", "/api/profile/media", { type: "image/png", size: 8 * 1024 * 1024 + 1 })).status, 413);
    assert.equal((await alice.json("POST", "/api/profile/media", { type: "image/gif", size: 100 })).status, 415);
    assert.equal((await alice.req("POST", "/api/profile/media", upload(PNG, "image/gif", "a.gif"))).status, 415);
    assert.equal((await alice.req("POST", "/api/profile/media", upload(Buffer.from("not an image at all"), "image/png"))).status, 415);
    assert.equal((await alice.req("POST", "/api/profile/media", upload(Buffer.alloc(8 * 1024 * 1024 + 1, 1), "image/png"))).status, 413);
    assert.equal((await alice.req("POST", "/api/profile/media", new FormData())).status, 400);

    const ok = await alice.req("POST", "/api/profile/media", upload(PNG, "image/png"));
    assert.equal(ok.status, 201);
    const { media, url } = await ok.json();
    assert.match(url, new RegExp(`^/api/media/profile/${aliceProfileId}/`));

    // unreferenced upload: owner only
    assert.equal((await alice.req("GET", url)).status, 200);
    assert.equal((await a().req("GET", url)).status, 404);
    assert.equal((await bob.req("GET", url)).status, 404);

    // attach as profile photo; published profile makes it public
    const saved = await alice.json("PATCH", "/api/profile", { section: "identity", data: { fullName: "Dr Alice Test", headline: "Cardiologist", username: "user-alice", profileImage: media } });
    assert.equal(saved.status, 200);
    const publicImage = await a().req("GET", url);
    assert.equal(publicImage.status, 200);
    assert.equal(publicImage.headers.get("content-type"), "image/png");
    assert.equal(publicImage.headers.get("x-content-type-options"), "nosniff");

    // unpublished => private again
    await alice.json("POST", "/api/profile/publish", { published: false });
    assert.equal((await a().req("GET", url)).status, 404);
    assert.equal((await alice.req("GET", url)).status, 200);
    await alice.json("POST", "/api/profile/publish", { published: true });

    // traversal and malformed names never reach the filesystem
    for (const bad of [`/api/media/profile/${aliceProfileId}/..%2F..%2Fplatform.json`, `/api/media/profile/..%2F..%2F/x.png`, `/api/media/profile/${aliceProfileId}/x.png`]) {
      assert.equal((await alice.req("GET", bad)).status, 404, bad);
    }
  });

  test("Journey: account owner publishes to their own profile only", async () => {
    const entry = { type: "Building", title: "Cardiac registry", description: "Building a registry.", date: "2026-01-15", organization: "", tags: [], externalUrl: "", status: "published", visibility: "public", featured: false, currentMoment: false, media: null };
    assert.equal((await a().json("POST", "/api/journey", entry)).status, 401);
    const created = await alice.json("POST", "/api/journey", entry);
    assert.equal(created.status, 201);
    assert.equal(created.body.item.profileId, aliceProfileId);

    assert.match(await (await a().req("GET", "/profile/user-alice")).text(), /Cardiac registry/);
    assert.doesNotMatch(await (await a().req("GET", "/profile/alex-morgan")).text(), /Cardiac registry/);

    // Bob cannot see or delete Alice's item
    assert.equal((await bob.json("GET", "/api/journey")).body.items.length, 0);
    assert.equal((await bob.json("DELETE", `/api/journey/${created.body.item.id}`)).status, 404);
    assert.equal((await alice.json("GET", "/api/journey")).body.items.length, 1);
  });

  test("Journey media visibility follows item status, visibility and profile publication", async () => {
    assert.equal((await alice.json("POST", "/api/journey/media", { type: "video/mp4", size: 60 * 1024 * 1024 })).body.proxy, true);
    assert.equal((await alice.json("POST", "/api/journey/media", { type: "video/mp4", size: 60 * 1024 * 1024 + 1 })).status, 413);
    const base = { type: "Building", description: "d", date: "2026-01-15", organization: "", tags: [], externalUrl: "", featured: false, currentMoment: false };
    const make = async (title: string, status: string, visibility: string) => {
      const up = await alice.json("POST", "/api/journey/media", upload(PNG, "image/png"));
      assert.equal(up.status, 201);
      const item = await alice.json("POST", "/api/journey", { ...base, title, status, visibility, media: up.body.media });
      assert.equal(item.status, 201, JSON.stringify(item.body));
      return { id: item.body.item.id as string, url: `/api/journey/media/${up.body.media.file}`, media: up.body.media, title };
    };
    const pub = await make("Pub", "published", "public");
    const priv = await make("Priv", "published", "private");
    const draft = await make("Draft", "draft", "public");
    const arch = await make("Arch", "archived", "public");
    const status = async (client: Client, url: string) => (await client.req("GET", url)).status;
    const anon = a();

    // profile is published (from earlier tests): only the published public item is public
    await alice.json("POST", "/api/profile/publish", { published: true });
    assert.equal(await status(anon, pub.url), 200);
    const partial = await anon.req("GET", pub.url, undefined, { Range: "bytes=0-3" });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), `bytes 0-3/${PNG.length}`);
    assert.equal(partial.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), PNG.subarray(0, 4));
    assert.equal((await anon.req("GET", pub.url, undefined, { Range: `bytes=${PNG.length}-` })).status, 416);
    for (const hidden of [priv, draft, arch]) {
      assert.equal(await status(anon, hidden.url), 404, hidden.title);
      assert.equal(await status(bob, hidden.url), 404, `${hidden.title} (other user)`);
      assert.equal(await status(alice, hidden.url), 200, `${hidden.title} (owner)`);
    }

    // unpublishing the profile closes public media, owner keeps access
    assert.equal((await alice.json("POST", "/api/profile/publish", { published: false })).status, 200);
    assert.equal(await status(anon, pub.url), 404);
    assert.equal(await status(bob, pub.url), 404);
    assert.equal(await status(alice, pub.url), 200);

    // republishing restores it, and private stays private
    assert.equal((await alice.json("POST", "/api/profile/publish", { published: true })).status, 200);
    assert.equal(await status(anon, pub.url), 200);
    assert.equal(await status(anon, priv.url), 404);

    // moving the item out of public view closes it again
    await alice.json("PATCH", `/api/journey/${pub.id}`, { ...base, title: "Pub", status: "archived", visibility: "public", media: pub.media });
    assert.equal(await status(anon, pub.url), 404);
    assert.equal(await status(alice, pub.url), 200);
  });

  test("demo profile still renders", async () => {
    const response = await a().req("GET", "/profile/alex-morgan");
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Alex Morgan/);
    assert.equal((await a().req("GET", "/profile/does-not-exist")).status, 404);
  });

  test("logout destroys the session server-side", async () => {
    const saved = alice.cookie;
    const out = await alice.json("POST", "/api/auth/logout");
    assert.equal(out.status, 200);
    // the old token must be dead even if a client kept it
    const stale = a();
    stale.cookie = saved;
    assert.equal((await stale.json("GET", "/api/profile")).status, 401);
    assert.equal((await a().req("GET", "/logout")).status, 303);
  });

});

describe("local session expiry", () => {
  let server: Server;
  before(async () => { server = await start(3083, { DIRA_SESSION_TTL_SECONDS: "3" }); });
  after(() => stop(server.child));

  test("sessions expire", async () => {
    const client = new Client(server.base);
    assert.equal((await client.json("POST", "/api/auth/register", account("expiry"))).status, 201);
    assert.equal((await client.json("GET", "/api/profile")).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 3500));
    assert.equal((await client.json("GET", "/api/profile")).status, 401);
  });
});

describe("production (VERCEL=1): accounts disabled", () => {
  let server: Server;
  before(async () => { server = await start(3082, { VERCEL: "1" }); });
  after(() => stop(server.child));

  test("registration, login and every mutation return 503 ACCOUNTS_DISABLED", async () => {
    const c = new Client(server.base);
    const calls: [string, string, unknown?][] = [
      ["POST", "/api/auth/register", account("prod")],
      ["POST", "/api/auth/login", { identifier: "x", password: "y" }],
      ["POST", "/api/auth/logout"],
      ["GET", "/api/auth/username?u=abc"],
      ["GET", "/api/profile"],
      ["PATCH", "/api/profile", { section: "about", data: {} }],
      ["PATCH", "/api/profile", { section: "knowledge", data: [{ title: "Disabled write" }] }],
      ["PATCH", "/api/profile", { section: "portfolio", data: [{ title: "Disabled write", url: "https://example.com" }] }],
      ["POST", "/api/profile/publish", { published: true }],
      ["POST", "/api/profile/media", upload(PNG, "image/png")],
    ];
    for (const [method, url, body] of calls) {
      const response = await c.json(method, url, body);
      assert.equal(response.status, 503, `${method} ${url}`);
      assert.equal(response.body.code, url === "/api/profile/media" ? "PUBLISHING_DISABLED" : "ACCOUNTS_DISABLED", `${method} ${url}`);
      assert.equal(response.headers.has("set-cookie"), false, `${method} ${url}`);
    }
  });

  test("Journey writes are still PUBLISHING_DISABLED", async () => {
    const response = await new Client(server.base).json("POST", "/api/journey", {});
    assert.equal(response.status, 503);
    assert.equal(response.body.code, "PUBLISHING_DISABLED");
  });

  test("pages degrade gracefully and public reads still work", async () => {
    const c = new Client(server.base);
    for (const page of ["/login", "/register"]) {
      const response = await c.req("GET", page);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /Accounts are not available yet/);
    }
    assert.equal((await c.req("GET", "/dashboard")).status, 307);
    assert.equal((await c.req("GET", "/profile/alex-morgan")).status, 200);
    assert.equal((await c.req("GET", "/profile/nobody")).status, 404);
  });
});
