import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createSupabaseMediaStorage } from "../app/lib/platform/supabase/media.ts";
import type { SupabaseServerClient } from "../app/lib/platform/supabase/server.ts";

const profileId = "11111111-1111-4111-8111-111111111111";
const otherProfileId = "22222222-2222-4222-8222-222222222222";

class FakeStorage {
  owner: string | null = profileId;
  publishedPaths = new Set<string>();
  files = new Map<string, Buffer>();
  storage = {
    from: (bucket: string) => {
      assert.equal(bucket, "dira-media");
      return {
        upload: async (path: string, bytes: Buffer, options: { contentType: string; upsert: boolean }) => {
          if (!path.startsWith(`profile/${this.owner}/`)) {
            return { error: { message: "row-level security violation" } };
          }
          assert.equal(options.contentType, "image/png");
          assert.equal(options.upsert, false);
          this.files.set(path, bytes);
          return { error: null };
        },
        download: async (path: string) => {
          if ((!path.startsWith(`profile/${this.owner}/`) && !this.publishedPaths.has(path)) || !this.files.has(path)) {
            return { data: null, error: { statusCode: "404", message: "not found" } };
          }
          return { data: new Blob([new Uint8Array(this.files.get(path)!)]), error: null };
        },
      };
    },
  };
}

describe("Supabase profile media adapter", () => {
  test("uses the owner path and respects private and published reads", async () => {
    const client = new FakeStorage();
    const storage = createSupabaseMediaStorage(async () => client as unknown as SupabaseServerClient);
    const bytes = Buffer.from("image");
    const saved = await storage.save(profileId, bytes, "image/png");
    const path = `profile/${profileId}/${saved.file}`;
    assert.deepEqual(await storage.read(profileId, saved.file), bytes);
    client.owner = otherProfileId;
    assert.equal(await storage.read(profileId, saved.file), null);
    await assert.rejects(storage.save(profileId, bytes, "image/png"), /row-level security/);
    client.owner = null;
    assert.equal(await storage.read(profileId, saved.file), null);
    client.publishedPaths.add(path);
    assert.deepEqual(await storage.read(profileId, saved.file), bytes);
    client.publishedPaths.delete(path);
    assert.equal(await storage.read(profileId, saved.file), null);
  });

  test("rejects malformed paths and invalid uploads", async () => {
    const client = new FakeStorage();
    const storage = createSupabaseMediaStorage(async () => client as unknown as SupabaseServerClient);
    assert.equal(await storage.read(profileId, "../file.png"), null);
    await assert.rejects(storage.save(profileId, Buffer.alloc(0), "image/png"), /Invalid profile media/);
    await assert.rejects(storage.save(profileId, Buffer.from("x"), "text/html"), /Invalid profile media/);
    await assert.rejects(storage.save(profileId, Buffer.alloc(8 * 1024 * 1024 + 1), "image/png"), /Invalid profile media/);
  });
});
