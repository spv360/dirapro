import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import type { JourneyInput } from "../app/data/journey.ts";
import { createSupabaseJourneyRepository, JourneyInputError } from "../app/lib/platform/supabase/journey.ts";
import type { SupabaseServerClient } from "../app/lib/platform/supabase/server.ts";

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };
const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

class FakeQuery implements PromiseLike<Result> {
  private filters: ((row: Row) => boolean)[] = [];
  private ordering: { field: string; ascending: boolean }[] = [];
  private deleting = false;
  private limitCount = Infinity;
  private client: FakeClient;
  private table: string;
  constructor(client: FakeClient, table: string) {
    this.client = client;
    this.table = table;
  }
  select() { return this; }
  delete() { this.deleting = true; return this; }
  eq(field: string, value: unknown) { this.filters.push((row) => row[field] === value); return this; }
  like(field: string, pattern: string) {
    const suffix = pattern.slice(pattern.lastIndexOf("/") + 1);
    this.filters.push((row) => String(row[field]).endsWith(`/${suffix}`));
    return this;
  }
  limit(count: number) { this.limitCount = count; return this; }
  order(field: string, options: { ascending: boolean }) { this.ordering.push({ field, ascending: options.ascending }); return this; }
  async maybeSingle(): Promise<Result> {
    const result = await this.execute();
    return { ...result, data: Array.isArray(result.data) ? result.data[0] ?? null : result.data };
  }
  then<A = Result, B = never>(ok?: ((result: Result) => A | PromiseLike<A>) | null, fail?: ((error: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return this.execute().then(ok ?? undefined, fail ?? undefined);
  }
  private async execute(): Promise<Result> {
    const source = this.table === "journey_items" ? this.client.items : this.client.mediaRows();
    let rows = source.filter((row) => this.client.canRead(row) && this.filters.every((filter) => filter(row)));
    if (this.deleting) {
      rows = rows.filter((row) => row.profile_id === this.client.owner);
      this.client.items = this.client.items.filter((item) => !rows.includes(item));
    }
    rows.sort((a, b) => {
      for (const { field, ascending } of this.ordering) {
        const comparison = String(a[field]).localeCompare(String(b[field]));
        if (comparison) return ascending ? comparison : -comparison;
      }
      return 0;
    });
    return { data: rows.slice(0, this.limitCount), error: null };
  }
}

class FakeClient {
  owner: string | null = alice;
  published = new Set([alice]);
  items: Row[] = [];
  uploads = new Map<string, { bytes: Buffer; mime: string }>();
  from(table: string) { return new FakeQuery(this, table); }
  canRead(row: Row) {
    const item = this.items.find((candidate) => candidate.id === (row.journey_item_id ?? row.id));
    return row.profile_id === this.owner || Boolean(item && this.published.has(String(item.profile_id)) && item.status === "published" && item.visibility === "public");
  }
  mediaRows(): Row[] {
    return this.items.flatMap((item) => item.journey_media ? [{
      ...(item.journey_media as Row), journey_item_id: item.id, profile_id: item.profile_id,
    }] : []);
  }
  storage = {
    from: () => ({
      upload: async (path: string, bytes: Buffer, options: { contentType: string }) => {
        if (!path.startsWith(`journey/${this.owner}/`)) return { error: { message: "RLS denied upload" } };
        this.uploads.set(path, { bytes, mime: options.contentType });
        return { error: null };
      },
      download: async (path: string) => {
        const row = this.mediaRows().find((item) => item.storage_path === path);
        const upload = this.uploads.get(path);
        if (!upload || (!path.startsWith(`journey/${this.owner}/`) && (!row || !this.canRead(row)))) {
          return { data: null, error: { status: 404, message: "not found" } };
        }
        return { data: new Blob([new Uint8Array(upload.bytes)]), error: null };
      },
    }),
  };
  async rpc(name: string, args: { p_profile_id: string; p_item_id: string | null; p_item: JourneyInput }) {
    assert.equal(name, "save_journey_item");
    if (this.owner !== args.p_profile_id) return { data: null, error: { code: "42501", message: "not owner" } };
    const existing = this.items.find((item) => item.id === args.p_item_id && item.profile_id === this.owner);
    if (args.p_item_id && !existing) return { data: null, error: null };
    const input = args.p_item;
    const path = input.media ? `journey/${this.owner}/${input.media.file}` : null;
    const stored = path ? this.uploads.get(path) : null;
    if (path && (!stored || stored.mime !== input.media?.mimeType || stored.bytes.length !== input.media.size)) {
      return { data: null, error: { code: "22023", message: "invalid media" } };
    }
    if (input.featured) this.items.filter((item) => item.profile_id === this.owner).forEach((item) => { item.featured = false; });
    const now = new Date().toISOString();
    const row: Row = {
      id: existing?.id ?? randomUUID(), profile_id: this.owner,
      type: input.type, title: input.title, description: input.description, item_date: input.date,
      organization: input.organization, external_url: input.externalUrl, tags: input.tags,
      visibility: input.visibility, status: input.status, featured: input.featured,
      created_at: existing?.created_at ?? now, updated_at: now,
      published_at: existing?.published_at ?? (input.status === "published" ? now : null),
      journey_media: input.media && { kind: input.media.kind, storage_path: path, mime_type: input.media.mimeType, size_bytes: input.media.size, alt: input.media.alt ?? null },
      current_moment_refs: input.currentMoment ? existing?.current_moment_refs ?? { featured_at: now } : null,
    };
    if (existing) Object.assign(existing, row);
    else this.items.push(row);
    return { data: row.id, error: null };
  }
}

const input = (overrides: Partial<JourneyInput> = {}): JourneyInput => ({
  type: "Insight", title: "First", description: "", date: "2026-01-01", media: null,
  tags: [], organization: "", externalUrl: "", visibility: "public", status: "draft",
  featured: false, currentMoment: false, ...overrides,
});

function setup() {
  const client = new FakeClient();
  return { client, repo: createSupabaseJourneyRepository(async () => client as unknown as SupabaseServerClient) };
}

describe("Supabase Journey repository (mocked RLS)", () => {
  test("creates, edits, orders, features and deletes records", async () => {
    const { repo } = setup();
    const first = await repo.createItem(alice, input({ featured: true }));
    const second = await repo.createItem(alice, input({ title: "Later", date: "2026-02-01", featured: true }));
    const all = await repo.listAll(alice);
    assert.deepEqual(all.map((item) => item.id), [second.id, first.id]);
    assert.equal(all[1].featured, false);
    const updated = await repo.updateItem(first.id, alice, input({ title: "Revised", status: "published" }));
    assert.equal(updated?.id, first.id);
    assert.equal(updated?.title, "Revised");
    assert.ok(updated?.publishedAt);
    assert.equal(await repo.deleteItem(first.id, alice), true);
    assert.equal(await repo.deleteItem(first.id, alice), false);
  });

  test("isolates drafts and private items, including attachment visibility", async () => {
    const { repo, client } = setup();
    const file = `${randomUUID()}.png`;
    const bytes = png;
    await repo.saveUpload(alice, file, bytes, "image/png");
    const media = { kind: "image" as const, file, mimeType: "image/png", size: bytes.length };
    const draft = await repo.createItem(alice, input({ media, currentMoment: true }));
    assert.ok(draft.currentMomentReference?.featuredAt);
    assert.deepEqual(await repo.readUpload(alice, file), bytes);
    client.owner = bob;
    assert.deepEqual(await repo.listAll(alice), []);
    assert.equal(await repo.findByMediaFile(file), null);
    assert.equal(await repo.readUpload(alice, file), null);
    await assert.rejects(repo.saveUpload(alice, file, bytes, "image/png"), /RLS denied/);
    await assert.rejects(repo.updateItem(draft.id, alice, input()), /not owner/);
    assert.equal(await repo.deleteItem(draft.id, alice), false);
    client.owner = alice;
    const live = await repo.updateItem(draft.id, alice, input({ media, status: "published", currentMoment: true }));
    assert.equal(live?.currentMomentReference?.featuredAt, draft.currentMomentReference?.featuredAt);
    client.owner = null;
    assert.equal((await repo.listPublic(alice)).length, 1);
    assert.equal((await repo.findByMediaFile(file))?.id, draft.id);
    assert.deepEqual(await repo.readUpload(alice, file), bytes);
    client.published.delete(alice);
    assert.deepEqual(await repo.listPublic(alice), []);
    assert.equal(await repo.readUpload(alice, file), null);
    client.owner = alice;
    await repo.updateItem(draft.id, alice, input({ media, status: "published", visibility: "private" }));
    client.published.add(alice);
    client.owner = null;
    assert.deepEqual(await repo.listPublic(alice), []);
    assert.equal(await repo.findByMediaFile(file), null);
  });

  test("asks for a new upload when cleanup has claimed the attachment", async () => {
    const { client, repo } = setup();
    const file = `${randomUUID()}.png`;
    await repo.saveUpload(alice, file, png, "image/png");
    client.rpc = async () => ({ data: null, error: { code: "DM001", message: "Image not found." } });
    const media = { kind: "image" as const, file, mimeType: "image/png", size: png.length };
    await assert.rejects(repo.createItem(alice, input({ media })), /Upload it again/);
  });

  test("rejects foreign or missing uploads and removes Current Moment references", async () => {
    const { client, repo } = setup();
    const file = `${randomUUID()}.png`;
    const media = { kind: "image" as const, file, mimeType: "image/png", size: png.length };
    await assert.rejects(repo.createItem(alice, input({ media })), JourneyInputError);
    await repo.saveUpload(alice, file, Buffer.alloc(png.length, 1), "image/png");
    await assert.rejects(repo.createItem(alice, input({ media })), /does not match/);
    await repo.saveUpload(alice, file, png, "image/png");
    const item = await repo.createItem(alice, input({ media, currentMoment: true }));
    const updated = await repo.updateItem(item.id, alice, input());
    assert.equal(updated?.media, null);
    assert.equal(updated?.currentMomentReference, null);
    assert.equal(await repo.updateItem(randomUUID(), alice, input()), null);
    client.owner = bob;
    await assert.rejects(repo.createItem(alice, input()), /not owner/);
  });
});
