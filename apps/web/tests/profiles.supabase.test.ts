import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { createSupabaseProfileRepository } from "../app/lib/platform/supabase/profiles.ts";
import type { SupabaseServerClient } from "../app/lib/platform/supabase/server.ts";

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };
type Filter = { field: string; value: unknown; operator: "eq" | "in" };

class FakeQuery implements PromiseLike<Result> {
  private readonly client: FakeClient;
  private readonly table: string;
  private action: "select" | "insert" | "update" | "delete" = "select";
  private payload: Row | Row[] = {};
  private filters: Filter[] = [];
  private sortedBy: string | null = null;
  private returning = false;
  private selection = "";

  constructor(client: FakeClient, table: string) {
    this.client = client;
    this.table = table;
  }

  select(columns = "*") {
    this.returning = true;
    this.selection = columns;
    return this;
  }

  eq(field: string, value: unknown) {
    this.filters.push({ field, value, operator: "eq" });
    return this;
  }

  in(field: string, value: unknown[]) {
    this.filters.push({ field, value, operator: "in" });
    return this;
  }

  order(field: string) {
    this.sortedBy = field;
    return this;
  }

  update(value: Row) {
    this.action = "update";
    this.payload = value;
    return this;
  }

  insert(value: Row | Row[]) {
    this.action = "insert";
    this.payload = value;
    return this;
  }

  delete() {
    this.action = "delete";
    return this;
  }

  maybeSingle() {
    return this.execute().then(({ data, error }) => ({
      data: Array.isArray(data) ? data[0] ?? null : data,
      error,
    }));
  }

  then<TResult1 = Result, TResult2 = never>(
    onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onfulfilled ?? undefined, onrejected ?? undefined);
  }

  private matches(value: Row): boolean {
    return this.filters.every((filter) => {
      const actual = value[filter.field];
      return filter.operator === "eq"
        ? actual === filter.value
        : Array.isArray(filter.value) && filter.value.includes(actual);
    });
  }

  private async execute(): Promise<Result> {
    const tableRows = this.client.tables[this.table] ?? (this.client.tables[this.table] = []);
    if (
      this.client.denyOwnerColumnRead &&
      this.table === "profiles" &&
      this.action === "select" &&
      (this.selection.includes("owner_id") || this.selection === "*")
    ) {
      return { data: null, error: { code: "42501", message: "permission denied for column owner_id" } };
    }
    if (this.action === "insert") {
      const inserts = Array.isArray(this.payload) ? this.payload : [this.payload];
      const inserted: Row[] = inserts.map((value): Row => ({
        id: randomUUID(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...value,
      }));
      if (inserted.some((value) => !this.client.ownsProfile(String(value.profile_id ?? "")))) {
        return { data: null, error: { code: "42501", message: "row-level security violation" } };
      }
      tableRows.push(...inserted);
      return { data: this.returning ? inserted : null, error: null };
    }

    const matches = tableRows.filter((item) => this.matches(item));
    if (this.action === "select") {
      const visible = matches.filter((item) => this.client.canRead(this.table, item));
      if (this.sortedBy) visible.sort((a, b) => Number(a[this.sortedBy!] ?? 0) - Number(b[this.sortedBy!] ?? 0));
      const projected = visible.map((item) => {
        if (this.table !== "profiles") return item;
        const publicColumns = { ...item };
        delete publicColumns.owner_id;
        return publicColumns;
      });
      return { data: projected, error: null };
    }
    if (this.action === "update") {
      const updated = matches.filter((item) => this.client.canWrite(this.table, item));
      updated.forEach((item) => Object.assign(item, this.payload));
      return { data: this.returning ? updated : null, error: null };
    }
    const removed = matches.filter((item) => this.client.canWrite(this.table, item));
    this.client.tables[this.table] = tableRows.filter((item) => !removed.includes(item));
    return { data: this.returning ? removed : null, error: null };
  }
}

class FakeClient {
  readonly tables: Record<string, Row[]> = {};
  denyOwnerColumnRead = false;
  readonly rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  currentUserId: string | null;
  private readonly profileOnEnsure?: Row;
  readonly mediaFiles = new Map<string, { bytes: Buffer; mimeType: string }>();
  readonly auth = {
    getUser: async () => ({
      data: { user: this.currentUserId ? { id: this.currentUserId } : null },
      error: null,
    }),
  };
  listError: Result["error"] = null;
  readonly storage = {
    from: () => ({
      list: async (folder: string, { limit = 100, offset = 0 } = {}) => this.listError
        ? { data: null, error: this.listError }
        : {
          data: [...this.mediaFiles.entries()]
            .filter(([path]) => path.startsWith(`${folder}/`))
            .slice(offset, offset + limit)
            .map(([path, file]) => ({ name: path.slice(folder.length + 1), metadata: { mimetype: file.mimeType, size: file.bytes.length } })),
          error: null,
        },
      download: async (path: string) => {
        const file = this.mediaFiles.get(path);
        return file
          ? { data: new Blob([new Uint8Array(file.bytes)]), error: null }
          : { data: null, error: { message: "not found" } };
      },
    }),
  };

  constructor(userId: string | null, profiles: Row[], profileOnEnsure?: Row) {
    this.currentUserId = userId;
    this.tables.profiles = profiles;
    this.profileOnEnsure = profileOnEnsure;
  }

  from(table: string) {
    return new FakeQuery(this, table);
  }

  ownsProfile(profileId: string) {
    return this.tables.profiles?.some((profile) => profile.id === profileId && profile.owner_id === this.currentUserId) ?? false;
  }

  canRead(table: string, value: Row) {
    if (table === "profiles") return value.status === "published" || value.owner_id === this.currentUserId;
    const profile = this.tables.profiles?.find((item) => item.id === value.profile_id);
    return Boolean(profile && (profile.status === "published" || profile.owner_id === this.currentUserId));
  }

  canWrite(table: string, value: Row) {
    if (table === "profiles") return value.owner_id === this.currentUserId;
    return this.ownsProfile(String(value.profile_id ?? ""));
  }

  async rpc(name: string, args: Record<string, unknown> = {}) {
    this.rpcCalls.push({ name, args });
    if (name === "ensure_my_profile") {
      if (!this.currentUserId) return { data: null, error: { code: "42501", message: "authentication required" } };
      let ownProfile = this.tables.profiles.find((item) => item.owner_id === this.currentUserId);
      if (!ownProfile && this.profileOnEnsure) {
        ownProfile = { ...this.profileOnEnsure, owner_id: this.currentUserId };
        this.tables.profiles.push(ownProfile);
      }
      return { data: ownProfile?.id ?? null, error: null };
    }

    if (name === "replace_profile_section") {
      const target = this.tables.profiles?.find((item) => item.id === args.p_profile_id);
      if (!target || target.owner_id !== this.currentUserId) {
        return { data: null, error: { code: "42501", message: "profile is not owned by current user" } };
      }
      const section = String(args.p_section);
      const table = section === "presence" ? "public_links" : section;
      const submitted = Array.isArray(args.p_items) ? args.p_items as Row[] : [];
      const existing = this.tables[table] ?? [];
      const next = submitted.map((item, sortOrder) => {
        const old = existing.find((candidate) => candidate.id === item.id && candidate.profile_id === target.id);
        const id = old?.id ?? randomUUID();
        const columns: Row =
          section === "knowledge"
            ? {
                title: item.title,
                description: item.description,
                relevant_topics: item.relevantTopics,
                url: item.url,
              }
            : section === "portfolio"
              ? {
                  title: item.title,
                  description: item.description,
                  media_path: item.media_path,
                  external_url: item.external_url,
                  category: item.category,
                }
              : { ...item };
        return { ...old, ...columns, id, profile_id: target.id, sort_order: sortOrder };
      });
      this.tables[table] = [...existing.filter((item) => item.profile_id !== target.id), ...next];
      return { data: null, error: null };
    }

    const profile = this.tables.profiles?.find((item) => item.id === args.p_profile_id);
    if (!profile || profile.owner_id !== this.currentUserId) {
      return { data: null, error: { code: "42501", message: "profile is not owned by current user" } };
    }
    profile.status = args.p_published ? "published" : "draft";
    profile.published_at = args.p_published ? new Date().toISOString() : profile.published_at;
    return { data: null, error: null };
  }
}

function profile(id: string, ownerId: string, username: string, status = "draft"): Row {
  return {
    id,
    owner_id: ownerId,
    username,
    full_name: "Dr Test User",
    headline: "Researcher",
    biography: "",
    known_for: "",
    interests: [],
    career_focus: "",
    location: "",
    profile_image_path: null,
    cover_image_path: null,
    status,
    onboarding_step: 0,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    published_at: status === "published" ? "2026-01-01T00:00:00.000Z" : null,
  };
}

function repository(client: FakeClient) {
  return createSupabaseProfileRepository(async () => client as unknown as SupabaseServerClient);
}

describe("Supabase profile repository", () => {
  test("creates or retrieves the authenticated user's profile without selecting owner_id", async () => {
    const newProfile = profile("33333333-3333-4333-8333-333333333333", "owner-new", "new-user");
    const client = new FakeClient("owner-new", [], newProfile);
    const profiles = repository(client);

    const initial = await profiles.getByOwner("owner-new");
    assert.equal(initial?.profile.username, "new-user");
    assert.equal(initial?.profile.ownerId, "owner-new");
    assert.equal(client.rpcCalls[0]?.name, "ensure_my_profile");
    assert.equal(client.tables.profiles.length, 1);
    client.denyOwnerColumnRead = true;

    const updated = await profiles.updateIdentity("owner-new", {
      fullName: "Dr Updated User",
      headline: "Professor",
      username: "updated-user",
      location: "Delhi",
      profileImage: null,
      coverImage: null,
    });
    assert.equal(updated.ok, true);
    if (!updated.ok) return;
    assert.equal(updated.value.profile.fullName, "Dr Updated User");
  });

  test("reports an image claimed by cleanup as missing", async () => {
    const client = new FakeClient("owner-1", [profile("11111111-1111-4111-8111-111111111111", "owner-1", "test-user")]);
    const rpc = client.rpc.bind(client);
    client.rpc = async (name, args) => name === "replace_profile_section"
      ? { data: null, error: { code: "DM001", message: "Image not found." } }
      : rpc(name, args);
    const result = await repository(client).replaceSection("owner-1", "presence", []);
    assert.equal(result.ok === false && result.code, "INVALID_MEDIA");
  });

  test("replaces expertise, knowledge and portfolio atomically through the owner-checked RPC", async () => {
    const client = new FakeClient("owner-1", [profile("11111111-1111-4111-8111-111111111111", "owner-1", "test-user")]);
    const profiles = repository(client);

    const knowledgeWrite = await profiles.replaceSection("owner-1", "knowledge", [{
      title: "Research methods",
      description: "An overview.",
      relevantTopics: ["research"],
      url: "https://example.com/research",
    }]);
    assert.equal(knowledgeWrite.ok, true);
    if (!knowledgeWrite.ok) return;
    const knowledgeId = knowledgeWrite.value.knowledge[0]?.id;
    assert.equal(knowledgeWrite.value.knowledge[0]?.title, "Research methods");

    const knowledgeUpdate = await profiles.replaceSection("owner-1", "knowledge", [{
      id: knowledgeId,
      title: "Updated research",
      description: "Updated details.",
      relevantTopics: ["research", "methods"],
      url: "",
    }]);
    assert.equal(knowledgeUpdate.ok, true);
    if (!knowledgeUpdate.ok) return;
    assert.equal(knowledgeUpdate.value.knowledge.length, 1);
    assert.equal(knowledgeUpdate.value.knowledge[0]?.id, knowledgeId);
    assert.equal(knowledgeUpdate.value.knowledge[0]?.title, "Updated research");

    const expertiseWrite = await profiles.replaceSection("owner-1", "expertise", [{
      name: "Public health",
      category: "domain",
    }]);
    assert.equal(expertiseWrite.ok, true);
    if (!expertiseWrite.ok) return;
    assert.equal(expertiseWrite.value.expertise[0]?.name, "Public health");

    const portfolioWrite = await profiles.replaceSection("owner-1", "portfolio", [{
      title: "Selected work",
      description: "A public collection.",
      media: null,
      url: "https://example.com/work",
      category: "Research",
    }]);
    assert.equal(portfolioWrite.ok, true);
    if (!portfolioWrite.ok) return;
    assert.equal(portfolioWrite.value.portfolio[0]?.url, "https://example.com/work");

    const deletion = await profiles.replaceSection("owner-1", "knowledge", []);
    assert.equal(deletion.ok, true);
    if (deletion.ok) assert.deepEqual(deletion.value.knowledge, []);
    assert.equal(client.rpcCalls.filter((call) => call.name === "replace_profile_section").length, 5);
  });

  test("saves profile details and publishes through the existing guarded publication RPC", async () => {
    const client = new FakeClient("owner-1", [
      profile("11111111-1111-4111-8111-111111111111", "owner-1", "test-user"),
    ]);
    const profiles = repository(client);
    const about = await profiles.updateAbout("owner-1", {
      biography: "A professional biography.",
      knownFor: "Public health research",
      interests: ["research"],
      careerFocus: "Health systems",
    });
    assert.equal(about.ok, true);
    if (!about.ok) return;
    assert.equal(about.value.profile.biography, "A professional biography.");

    const published = await profiles.setPublished("owner-1", true);
    assert.equal(published.ok, true);
    if (published.ok) {
      assert.equal(published.value.profile.status, "published");
      assert.ok(published.value.profile.publishedAt);
    }
    assert.equal(client.rpcCalls.some((call) => call.name === "set_profile_published"), true);
  });

  test("replaces the remaining sections and preserves entry identifiers", async () => {
      const client = new FakeClient("owner-1", [profile("11111111-1111-4111-8111-111111111111", "owner-1", "test-user")]);
      const profiles = repository(client);
      const experience = await profiles.replaceSection("owner-1", "experience", [{
        organization: "Hospital", title: "Physician", employmentType: "Full-time",
        location: "Delhi", startDate: "2020-01", endDate: "", current: true, description: "Care",
      }]);
      assert.equal(experience.ok, true);
      if (!experience.ok) return;
      const id = experience.value.experience[0].id;
      const updated = await profiles.replaceSection("owner-1", "experience", [{
        id, organization: "Hospital", title: "Director", employmentType: "Full-time",
        location: "Delhi", startDate: "2020-01", endDate: "", current: true, description: "Care",
      }]);
      assert.equal(updated.ok, true);
      if (updated.ok) {
        assert.equal(updated.value.experience[0].id, id);
        assert.equal(updated.value.experience[0].title, "Director");
        assert.equal(updated.value.experience[0].current, true);
      }

      const education = await profiles.replaceSection("owner-1", "education", [{
        institution: "University", qualification: "MD", fieldOfStudy: "Medicine",
        startDate: "2010", endDate: "2015", description: "",
      }]);
      assert.equal(education.ok && education.value.education[0].fieldOfStudy, "Medicine");
      const recognition = await profiles.replaceSection("owner-1", "recognition", [{
        kind: "award", title: "Award", issuer: "University", issueDate: "2022-01",
        credentialUrl: "https://example.com", description: "",
      }]);
      assert.equal(recognition.ok && recognition.value.recognition[0].credentialUrl, "https://example.com");
      const contributions = await profiles.replaceSection("owner-1", "contributions", [{
        title: "Program", type: "project", description: "Care", url: "", media: null,
      }]);
      assert.equal(contributions.ok && contributions.value.contributions[0].title, "Program");
      const presence = await profiles.replaceSection("owner-1", "presence", [{
        platform: "Website", label: "Official", url: "https://example.com",
      }]);
      assert.equal(presence.ok && presence.value.links[0].label, "Official");
      const cleared = await profiles.replaceSection("owner-1", "experience", []);
      assert.equal(cleared.ok && cleared.value.experience.length, 0);

      for (const section of ["experience", "education", "recognition", "contributions", "presence"] as const) {
        const result = await profiles.replaceSection("owner-2", section, []);
        assert.equal(result.ok, false);
      }
  });

  test("rejects a mismatched owner and does not expose another user's draft", async () => {
    const client = new FakeClient("owner-1", [
      profile("11111111-1111-4111-8111-111111111111", "owner-1", "owner-one"),
      profile("22222222-2222-4222-8222-222222222222", "owner-2", "owner-two"),
    ]);
    const profiles = repository(client);

    assert.equal(await profiles.getByOwner("owner-2"), null);
    assert.equal(await profiles.getByUsernameForViewer("owner-two", "owner-1"), null);
    const result = await profiles.replaceSection("owner-2", "expertise", [{ name: "Restricted", category: "expertise" }]);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "NOT_FOUND");
    assert.deepEqual(client.tables.expertise ?? [], []);
    assert.equal(client.rpcCalls.some((call) => call.name === "replace_profile_section"), false);
  });

  test("verifies signed image contents before attaching to identity", async () => {
    const profileId = "11111111-1111-4111-8111-111111111111";
    const client = new FakeClient("owner-1", [profile(profileId, "owner-1", "test-user")]);
    const profiles = repository(client);
    const file = "44444444-4444-4444-8444-444444444444.png";
    const path = `profile/${profileId}/${file}`;
    const ref = { file, mimeType: "image/png", size: 8 };
    const input = {
      fullName: "Dr Test User", headline: "Researcher", username: "test-user",
      location: "", profileImage: ref, coverImage: null,
    };
    client.mediaFiles.set(path, { bytes: Buffer.alloc(8, 1), mimeType: ref.mimeType });
    const invalid = await profiles.updateIdentity("owner-1", input);
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.code, "INVALID_MEDIA");
    client.mediaFiles.set(path, { bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), mimeType: ref.mimeType });
    const valid = await profiles.updateIdentity("owner-1", input);
    assert.equal(valid.ok, true);
    if (valid.ok) assert.deepEqual(valid.value.profile.profileImage, ref);
  });

  test("loads a profile with null media for missing objects and keeps the database references", async () => {
    const profileId = "22222222-2222-4222-8222-222222222222";
    const present = "44444444-4444-4444-8444-444444444444.png";
    const missing = "55555555-5555-4555-8555-555555555555.png";
    const row = {
      ...profile(profileId, "owner-1", "public-user", "published"),
      profile_image_path: `profile/${profileId}/${missing}`,
      cover_image_path: `profile/${profileId}/${present}`,
    };
    const client = new FakeClient(null, [row]);
    client.tables.contributions = [present, missing].map((file, index) => ({
      id: randomUUID(), profile_id: profileId, sort_order: index, title: "Work", type: "project",
      description: "", url: "", media_path: `profile/${profileId}/${file}`,
    }));
    client.mediaFiles.set(`profile/${profileId}/${present}`, { bytes: Buffer.alloc(8, 1), mimeType: "image/png" });

    const loaded = await repository(client).getByUsernameForViewer("public-user", null);

    const ref = { file: present, mimeType: "image/png", size: 8 };
    assert.equal(loaded?.profile.profileImage, null);
    assert.deepEqual(loaded?.profile.coverImage, ref);
    assert.deepEqual(loaded?.contributions.map((item) => item.media), [ref, null]);
    assert.equal(row.profile_image_path, `profile/${profileId}/${missing}`);
  });

  test("finds media beyond the first page of the storage listing", async () => {
    const profileId = "22222222-2222-4222-8222-222222222222";
    const file = "44444444-4444-4444-8444-444444444444.png";
    const client = new FakeClient(null, [{
      ...profile(profileId, "owner-1", "public-user", "published"),
      profile_image_path: `profile/${profileId}/${file}`,
    }]);
    const stored = { bytes: Buffer.alloc(8, 1), mimeType: "image/png" };
    for (let i = 0; i < 1000; i += 1) client.mediaFiles.set(`profile/${profileId}/${i}.png`, stored);
    client.mediaFiles.set(`profile/${profileId}/${file}`, stored);

    const loaded = await repository(client).getByUsernameForViewer("public-user", null);

    assert.equal(loaded?.profile.profileImage?.file, file);
  });

  test("surfaces storage listing errors instead of treating media as missing", async () => {
    const profileId = "22222222-2222-4222-8222-222222222222";
    const client = new FakeClient(null, [{
      ...profile(profileId, "owner-1", "public-user", "published"),
      profile_image_path: `profile/${profileId}/44444444-4444-4444-8444-444444444444.png`,
    }]);
    client.listError = { message: "permission denied" };

    await assert.rejects(repository(client).getByUsernameForViewer("public-user", null), /permission denied/);
  });

  test("only a draft profile may have its headline cleared", async () => {
    const profileId = "11111111-1111-4111-8111-111111111111";
    const input = {
      fullName: "Dr Test User", headline: "Professor", username: "test-user",
      location: "", profileImage: null, coverImage: null,
    };

    const publishedClient = new FakeClient("owner-1", [profile(profileId, "owner-1", "test-user", "published")]);
    const published = repository(publishedClient);
    assert.equal((await published.updateIdentity("owner-1", input)).ok, true);
    const rejected = await published.updateIdentity("owner-1", { ...input, headline: "", location: "Delhi" });
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.code, "INCOMPLETE");
    assert.equal(publishedClient.tables.profiles[0]?.headline, "Professor");
    assert.equal(publishedClient.tables.profiles[0]?.location, "");

    const draft = repository(new FakeClient("owner-1", [profile(profileId, "owner-1", "test-user")]));
    const cleared = await draft.updateIdentity("owner-1", { ...input, headline: "" });
    assert.equal(cleared.ok, true);
    if (cleared.ok) assert.equal(cleared.value.profile.headline, "");
  });

  test("public lookup returns published data but omits ownership for anonymous viewers", async () => {
    const client = new FakeClient(null, [
      profile("11111111-1111-4111-8111-111111111111", "owner-1", "private-user"),
      profile("22222222-2222-4222-8222-222222222222", "owner-2", "public-user", "published"),
    ]);
    client.tables.expertise = [{
      id: "33333333-3333-4333-8333-333333333333",
      profile_id: "22222222-2222-4222-8222-222222222222",
      sort_order: 0,
      name: "Public expertise",
      category: "domain",
    }];
    const profiles = repository(client);

    assert.equal(await profiles.getByUsernameForViewer("private-user", null), null);
    const publicProfile = await profiles.getByUsernameForViewer("public-user", null);
    assert.equal(publicProfile?.profile.username, "public-user");
    assert.equal(publicProfile?.profile.ownerId, "");
    assert.equal(publicProfile?.expertise[0]?.name, "Public expertise");
  });

  test("returns an owner's own draft through the secure profile identifier", async () => {
    const client = new FakeClient("owner-1", [
      profile("11111111-1111-4111-8111-111111111111", "owner-1", "owner-draft"),
      profile("22222222-2222-4222-8222-222222222222", "owner-2", "other-draft"),
    ]);
    const profiles = repository(client);

    const ownDraft = await profiles.getByUsernameForViewer("owner-draft", "owner-1");
    assert.equal(ownDraft?.profile.status, "draft");
    assert.equal(ownDraft?.profile.ownerId, "owner-1");
    assert.equal(await profiles.getByUsernameForViewer("owner-draft", null), null);
    assert.equal(await profiles.getByUsernameForViewer("other-draft", "owner-1"), null);
  });

  test("does not select the protected owner_id column", async () => {
    const client = new FakeClient("owner-1", [
      profile("11111111-1111-4111-8111-111111111111", "owner-1", "test-user"),
    ]);
    client.denyOwnerColumnRead = true;
    const ownerProfile = await repository(client).getByOwner("owner-1");
    assert.equal(ownerProfile?.profile.username, "test-user");
  });
});
