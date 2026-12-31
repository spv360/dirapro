import { randomUUID } from "node:crypto";
import type { MediaStorage } from "../ports.ts";
import { isProfileMediaFile, isUuid, PROFILE_IMAGE_RULES } from "../validation.ts";
import type { SupabaseServerClient } from "./server.ts";

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export function createSupabaseMediaStorage(
  getClient: () => Promise<SupabaseServerClient> = async () => {
    const { createSupabaseServerClient } = await import("./server.ts");
    return createSupabaseServerClient();
  },
): MediaStorage {
  return {
    async save(profileId, bytes, mimeType) {
      const extension = EXTENSIONS[mimeType];
      if (!isUuid(profileId) || !extension || bytes.length <= 0 || bytes.length > PROFILE_IMAGE_RULES.maxBytes) {
        throw new Error("Invalid profile media.");
      }
      const file = `${randomUUID()}.${extension}`;
      const client = await getClient();
      const { error } = await client.storage.from("dira-media").upload(
        `profile/${profileId}/${file}`,
        bytes,
        { contentType: mimeType, upsert: false },
      );
      if (error) throw new Error(`Supabase media upload failed: ${error.message}`);
      return { file, mimeType, size: bytes.length };
    },

    async read(profileId, file) {
      if (!isUuid(profileId) || !isProfileMediaFile(file)) return null;
      const client = await getClient();
      const { data, error } = await client.storage.from("dira-media").download(`profile/${profileId}/${file}`);
      if (error) {
        if (error.statusCode === "404" || error.status === 404) return null;
        throw new Error(`Supabase media download failed: ${error.message}`);
      }
      if (!data) throw new Error("Supabase media download returned no data.");
      return Buffer.from(await data.arrayBuffer());
    },
  };
}

export const supabaseMedia = createSupabaseMediaStorage();
