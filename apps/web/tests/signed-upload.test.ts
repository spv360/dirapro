import assert from "node:assert/strict";
import { test } from "node:test";
import { createSignedUpload } from "../app/lib/platform/supabase/signed-upload.ts";
import type { SupabaseServerClient } from "../app/lib/platform/supabase/server.ts";

const ownerProfile = "11111111-1111-4111-8111-111111111111";
const otherProfile = "22222222-2222-4222-8222-222222222222";

test("signed uploads remain owner-scoped and never return service keys", async () => {
  const paths: string[] = [];
  const client = {
    storage: {
      from: (bucket: string) => {
        assert.equal(bucket, "dira-media");
        return {
          createSignedUploadUrl: async (path: string, options: { upsert: boolean }) => {
            assert.equal(options.upsert, false);
            paths.push(path);
            if (!path.includes(ownerProfile)) return { data: null, error: { message: "RLS denied" } };
            return { data: { signedUrl: "https://example.supabase.co/signed" }, error: null };
          },
        };
      },
    },
  };
  const getClient = async () => client as unknown as SupabaseServerClient;
  const authorize = createSignedUpload(getClient, () => "sb_publishable_public");
  const result = await authorize(ownerProfile, "journey", "video/mp4");
  assert.equal(paths[0], `journey/${ownerProfile}/${result.file}`);
  assert.match(result.file, /^[a-f0-9-]{36}\.mp4$/);
  assert.equal(result.publicKey, "sb_publishable_public");
  await assert.rejects(authorize(otherProfile, "profile", "image/png"), /RLS denied/);
  await assert.rejects(authorize("../invalid", "profile", "image/png"), /Invalid media upload/);
  await assert.rejects(authorize(ownerProfile, "profile", "text/html"), /Invalid media upload/);
  await assert.rejects(createSignedUpload(getClient, () => "sb_secret_private")(ownerProfile, "profile", "image/png"), /public key/);
  const servicePayload = Buffer.from('{"role":"service_role"}').toString("base64url");
  await assert.rejects(createSignedUpload(getClient, () => `header.${servicePayload}.signature`)(ownerProfile, "profile", "image/png"), /anonymous key/);
});
