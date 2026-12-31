import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { createMediaCleanup, MediaDeletionDisabledError } from "../app/lib/platform/supabase/media-cleanup.ts";
import type { SupabaseServerClient } from "../app/lib/platform/supabase/server.ts";

const me = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

const owner = "33333333-3333-4333-8333-333333333333";

function fake(
  results: Record<string, { data?: unknown; error?: { message: string } }>,
  signedIn: string | null = owner,
) {
  const calls: string[] = [];
  const claims: unknown[] = [];
  const removed: string[] = [];
  let claimClients = 0;
  const client = {
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: signedIn } : null }, error: null }) },
    rpc: async (name: string) => {
      assert.notEqual(name, "claim_unused_media", "the user's client must not claim");
      calls.push(name);
      return { data: null, error: null, ...results[name] };
    },
    storage: {
      from: () => ({
        remove: async (paths: string[]) => {
          removed.push(...paths);
          return { data: paths.map((name) => ({ name })), error: null };
        },
      }),
    },
  };
  const claimant = {
    rpc: async (name: string, args: unknown) => {
      calls.push(name);
      claims.push(args);
      return { data: null, error: null, ...results[name] };
    },
  };
  const cleanup = createMediaCleanup(
    async () => client as unknown as SupabaseServerClient,
    async () => { claimClients++; return claimant as unknown as SupabaseServerClient; },
  );
  return { calls, claims, removed, cleanup, claimClients: () => claimClients };
}

describe("Supabase media cleanup application layer", () => {
  const previous = process.env.DIRA_MEDIA_CLEANUP_DELETE;
  afterEach(() => {
    if (previous === undefined) delete process.env.DIRA_MEDIA_CLEANUP_DELETE;
    else process.env.DIRA_MEDIA_CLEANUP_DELETE = previous;
  });

  test("dry run only calls the read-only report, and fails when it fails", async () => {
    process.env.DIRA_MEDIA_CLEANUP_DELETE = "true";
    const ok = fake({ media_cleanup_report: { data: { ownerId: other, profileId: me, files: [] } } });
    assert.deepEqual((await ok.cleanup.report()).files, []);
    assert.deepEqual(ok.calls, ["media_cleanup_report"]);
    assert.deepEqual(ok.removed, []);
    const failed = fake({ media_cleanup_report: { error: { message: "listing failed" } } });
    await assert.rejects(failed.cleanup.report(), /listing failed/);
  });

  test("deletion is disabled by default and claims nothing", async () => {
    for (const flag of [undefined, "false", "TRUE", "1"]) {
      if (flag === undefined) delete process.env.DIRA_MEDIA_CLEANUP_DELETE;
      else process.env.DIRA_MEDIA_CLEANUP_DELETE = flag;
      const client = fake({});
      await assert.rejects(client.cleanup.deleteUnused(), MediaDeletionDisabledError);
      assert.equal(client.claimClients(), 0);
      assert.deepEqual(client.calls, []);
      assert.deepEqual(client.removed, []);
    }
  });

  test("never claims without a verified user or a configured service key", async () => {
    process.env.DIRA_MEDIA_CLEANUP_DELETE = "true";
    const anonymous = fake({}, null);
    await assert.rejects(anonymous.cleanup.deleteUnused(), /no verified user/);
    assert.equal(anonymous.claimClients(), 0);

    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const unconfigured = createMediaCleanup(async () => ({
      auth: { getUser: async () => ({ data: { user: { id: owner } }, error: null }) },
    }) as unknown as SupabaseServerClient);
    await assert.rejects(unconfigured.deleteUnused(), MediaDeletionDisabledError);
    if (key !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = key;
  });

  test("removes only claimed files in the claimant's folders", async () => {
    process.env.DIRA_MEDIA_CLEANUP_DELETE = "true";
    const paths = [`profile/${me}/a.png`, `journey/${me}/b.mp4`];
    const ok = fake({ claim_unused_media: { data: { profileId: me, paths } } });
    assert.deepEqual(await ok.cleanup.deleteUnused(), { claimed: paths, deleted: paths });
    assert.deepEqual(ok.claims, [{ p_owner_id: owner }]);

    for (const result of [
      { error: { message: "permission denied" } },
      { data: { profileId: me, paths: [`profile/${other}/a.png`] } },
      { data: null },
    ]) {
      const bad = fake({ claim_unused_media: result });
      await assert.rejects(bad.cleanup.deleteUnused());
      assert.deepEqual(bad.removed, []);
    }
  });
});
