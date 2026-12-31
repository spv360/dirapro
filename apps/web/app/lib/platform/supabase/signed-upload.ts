import { randomUUID } from "node:crypto";
import { supabasePublicConfig } from "./config.ts";
import { isUuid } from "../validation.ts";
import type { SupabaseServerClient } from "./server.ts";

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

export function createSignedUpload(
  getClient: () => Promise<SupabaseServerClient> = async () => {
    const { createSupabaseServerClient } = await import("./server.ts");
    return createSupabaseServerClient();
  },
  getKey: () => string = () => supabasePublicConfig().key,
) {
  return async function signedUpload(profileId: string, scope: "profile" | "journey", mimeType: string) {
    const extension = EXTENSIONS[mimeType];
    if (!extension || !isUuid(profileId)) throw new Error("Invalid media upload.");
    const file = `${randomUUID()}.${extension}`;
    const key = getKey();
    if (key.startsWith("sb_secret_")) throw new Error("Supabase upload requires a public key.");
    const tokenParts = key.split(".");
    if (tokenParts.length === 3) {
      let payload: unknown;
      try {
        payload = JSON.parse(Buffer.from(tokenParts[1], "base64url").toString("utf8"));
      } catch {
        throw new Error("Invalid Supabase public key.");
      }
      if (!payload || typeof payload !== "object" || !("role" in payload) || payload.role !== "anon") {
        throw new Error("Supabase upload requires an anonymous key.");
      }
    }
    const client = await getClient();
    const { data, error } = await client.storage.from("dira-media")
      .createSignedUploadUrl(`${scope}/${profileId}/${file}`, { upsert: false });
    if (error) throw new Error(`Supabase upload authorization failed: ${error.message}`);
    return { file, signedUrl: data.signedUrl, publicKey: key };
  };
}

export const signedUpload = createSignedUpload();
