import { isUuid } from "../validation.ts";
import type { SupabaseServerClient } from "./server.ts";

export class MediaDeletionDisabledError extends Error {}

export const mediaDeletionEnabled = () => process.env.DIRA_MEDIA_CLEANUP_DELETE === "true";

export type MediaStatus = "referenced" | "unrecognized" | "untracked" | "waiting" | "eligible" | "claimed";
export type MediaReportFile = {
  path: string;
  ownerId: string;
  uploadedAt: string | null;
  /** Null while referenced, or when no reference was ever recorded. */
  lastReferencedAt: string | null;
  status: MediaStatus;
  eligible: boolean;
  eligibleAt: string | null;
};
export type MediaReport = { ownerId: string; profileId: string; files: MediaReportFile[] };

/**
 * The only holder of the service-role key, used solely to claim. Reports and removal
 * run as the signed-in user, so their RLS still applies.
 */
async function createClaimClient(): Promise<SupabaseServerClient> {
  const { createClient } = await import("@supabase/supabase-js");
  const { supabasePublicConfig } = await import("./config.ts");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key?.trim()) throw new MediaDeletionDisabledError("Media deletion is not configured.");
  return createClient(supabasePublicConfig().url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }) as unknown as SupabaseServerClient;
}

/**
 * All eligibility decisions are made by the database functions, which coordinate with saves.
 * This module only removes objects the database has permanently claimed.
 */
export function createMediaCleanup(
  getClient: () => Promise<SupabaseServerClient> = async () => {
    const { createSupabaseServerClient } = await import("./server.ts");
    return createSupabaseServerClient();
  },
  getClaimClient: () => Promise<SupabaseServerClient> = createClaimClient,
) {
  return {
    async report(): Promise<MediaReport> {
      const client = await getClient();
      const { data, error } = await client.rpc("media_cleanup_report");
      if (error) throw new Error(`Supabase media report failed: ${error.message}`);
      const report = data as MediaReport | null;
      if (!report || !isUuid(report.profileId) || !Array.isArray(report.files)) {
        throw new Error("Supabase returned an invalid media report.");
      }
      return report;
    },

    async deleteUnused(): Promise<{ claimed: string[]; deleted: string[] }> {
      if (!mediaDeletionEnabled()) throw new MediaDeletionDisabledError("Media deletion is not enabled.");
      const client = await getClient();
      // The owner comes from the server-verified session, never from the request.
      const { data: session, error: sessionError } = await client.auth.getUser();
      const ownerId = session?.user?.id;
      if (sessionError || !ownerId) throw new Error("Supabase media claim found no verified user.");
      const claimant = await getClaimClient();
      const { data, error } = await claimant.rpc("claim_unused_media", { p_owner_id: ownerId });
      if (error) throw new Error(`Supabase media claim failed: ${error.message}`);
      const claim = data as { profileId?: unknown; paths?: unknown } | null;
      const { profileId, paths } = claim ?? {};
      if (typeof profileId !== "string" || !isUuid(profileId) || !Array.isArray(paths) || !paths.every(
        (path): path is string => typeof path === "string"
          && (path.startsWith(`profile/${profileId}/`) || path.startsWith(`journey/${profileId}/`)),
      )) {
        throw new Error("Supabase returned an invalid media claim.");
      }

      const deleted: string[] = [];
      for (let start = 0; start < paths.length; start += 100) {
        const result = await client.storage.from("dira-media").remove(paths.slice(start, start + 100));
        // Claims are permanent, so whatever was not removed is returned again by the next run.
        if (result.error) throw new Error(`Supabase media deletion failed: ${result.error.message}`);
        deleted.push(...(result.data ?? []).map((object) => object.name));
      }
      return { claimed: paths, deleted };
    },
  };
}

export const mediaCleanup = createMediaCleanup();
