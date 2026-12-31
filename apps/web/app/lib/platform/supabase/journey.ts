import { isValidMediaFile, validateJourneyInput, type JourneyInput, type JourneyItem } from "../../../data/journey.ts";
import { isUuid } from "../validation.ts";
import type { SupabaseServerClient } from "./server.ts";
import { matchesSignature } from "../../media-signature.ts";

type Row = Record<string, unknown>;

export class JourneyInputError extends Error {}

const COLUMNS = "*,journey_media(kind,storage_path,mime_type,size_bytes,alt),current_moment_refs(featured_at)";

function object(value: unknown): Row | null {
  if (Array.isArray(value)) return object(value[0]);
  return value && typeof value === "object" ? value as Row : null;
}

function mapItem(value: unknown): JourneyItem {
  const row = object(value);
  if (!row || typeof row.id !== "string" || typeof row.profile_id !== "string" ||
      typeof row.created_at !== "string" || typeof row.updated_at !== "string") {
    throw new Error("Supabase returned an invalid Journey record.");
  }
  const attachment = object(row.journey_media);
  const moment = object(row.current_moment_refs);
  const path = attachment?.storage_path;
  const prefix = `journey/${row.profile_id}/`;
  const filename = typeof path === "string" && path.startsWith(prefix) ? path.slice(prefix.length) : "";
  const parsed = validateJourneyInput({
    type: row.type, title: row.title, description: row.description, date: row.item_date,
    organization: row.organization, externalUrl: row.external_url, tags: row.tags,
    visibility: row.visibility, status: row.status, featured: row.featured,
    currentMoment: Boolean(moment),
    media: attachment ? {
      kind: attachment.kind, file: filename, mimeType: attachment.mime_type,
      size: attachment.size_bytes, alt: attachment.alt,
    } : null,
  });
  if (!parsed.ok || (moment && typeof moment.featured_at !== "string")) {
    throw new Error("Supabase returned invalid Journey content.");
  }
  const { currentMoment: _currentMoment, ...input } = parsed.value;
  void _currentMoment;
  return {
    ...input,
    id: row.id,
    profileId: row.profile_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: typeof row.published_at === "string" ? row.published_at : null,
    currentMomentReference: moment ? { featuredAt: moment.featured_at as string } : null,
  };
}

export function createSupabaseJourneyRepository(
  getClient: () => Promise<SupabaseServerClient> = async () => {
    const { createSupabaseServerClient } = await import("./server.ts");
    return createSupabaseServerClient();
  },
) {
  async function getItem(client: SupabaseServerClient, profileId: string, id: string): Promise<JourneyItem | null> {
    const { data, error } = await client.from("journey_items").select(COLUMNS)
      .eq("profile_id", profileId).eq("id", id).maybeSingle();
    if (error) throw new Error(`Supabase Journey lookup failed: ${error.message}`);
    return data ? mapItem(data) : null;
  }

  async function list(profileId: string, publishedOnly: boolean): Promise<JourneyItem[]> {
    if (!isUuid(profileId)) return [];
    const client = await getClient();
    let query = client.from("journey_items").select(COLUMNS).eq("profile_id", profileId);
    if (publishedOnly) query = query.eq("status", "published").eq("visibility", "public");
    const { data, error } = await query.order("item_date", { ascending: false }).order("created_at", { ascending: false });
    if (error) throw new Error(`Supabase Journey list failed: ${error.message}`);
    if (!Array.isArray(data)) throw new Error("Supabase returned an invalid Journey list.");
    return data.map(mapItem);
  }

  async function save(profileId: string, id: string | null, input: JourneyInput): Promise<JourneyItem | null> {
    if (!isUuid(profileId) || (id !== null && !isUuid(id))) return null;
    const client = await getClient();
    if (input.media) {
      const { data: blob, error: downloadError } = await client.storage.from("dira-media")
        .download(`journey/${profileId}/${input.media.file}`);
      if (downloadError) {
        if (downloadError.statusCode === "404" || downloadError.status === 404) {
          throw new JourneyInputError("Uploaded media was not found. Upload it again.");
        }
        throw new Error(`Supabase Journey media validation failed: ${downloadError.message}`);
      }
      if (!blob) throw new Error("Supabase returned no Journey media content.");
      const bytes = Buffer.from(await blob.arrayBuffer());
      if (bytes.length !== input.media.size || !matchesSignature(input.media.mimeType, bytes)) {
        throw new JourneyInputError("The uploaded file does not match its type or size.");
      }
    }
    const { data, error } = await client.rpc("save_journey_item", {
      p_profile_id: profileId, p_item_id: id, p_item: input,
    });
    if (error) {
      // The attachment was already claimed for cleanup.
      if (error.code === "DM001") throw new JourneyInputError("Uploaded media was not found. Upload it again.");
      if (["22023", "23505", "23514", "23502", "22P02"].includes(error.code ?? "")) {
        throw new JourneyInputError("Unable to save this update. Check its fields and attachment.");
      }
      throw new Error(`Supabase Journey save failed: ${error.message}`);
    }
    if (data === null && id !== null) return null;
    if (typeof data !== "string" || !isUuid(data)) throw new Error("Supabase returned an invalid Journey identifier.");
    const item = await getItem(client, profileId, data);
    if (!item) throw new Error("Saved Journey item could not be retrieved.");
    return item;
  }

  return {
    listAll: (profileId: string) => list(profileId, false),
    listPublic: (profileId: string) => list(profileId, true),
    createItem: async (profileId: string, input: JourneyInput) => {
      const item = await save(profileId, null, input);
      if (!item) throw new Error("Invalid Journey profile identifier.");
      return item;
    },
    updateItem: (id: string, profileId: string, input: JourneyInput) => save(profileId, id, input),
    async deleteItem(id: string, profileId: string) {
      if (!isUuid(id) || !isUuid(profileId)) return false;
      const client = await getClient();
      const { data, error } = await client.from("journey_items").delete()
        .eq("id", id).eq("profile_id", profileId).select("id").maybeSingle();
      if (error) throw new Error(`Supabase Journey deletion failed: ${error.message}`);
      return Boolean(data);
    },
    async findByMediaFile(file: string) {
      if (!isValidMediaFile(file)) return null;
      const client = await getClient();
      const { data, error } = await client.from("journey_media").select("journey_item_id,profile_id")
        .like("storage_path", `journey/%/${file}`).limit(2);
      if (error) throw new Error(`Supabase Journey media lookup failed: ${error.message}`);
      if (!Array.isArray(data)) throw new Error("Supabase returned invalid Journey media.");
      if (data.length !== 1) return null;
      const attachment = object(data[0]);
      if (typeof attachment?.profile_id !== "string" || typeof attachment.journey_item_id !== "string") {
        throw new Error("Supabase returned invalid Journey media ownership.");
      }
      return getItem(client, attachment.profile_id, attachment.journey_item_id);
    },
    async saveUpload(profileId: string, file: string, bytes: Buffer, mimeType: string) {
      if (!isUuid(profileId) || !isValidMediaFile(file)) throw new Error("Invalid Journey media path.");
      const client = await getClient();
      const { error } = await client.storage.from("dira-media").upload(
        `journey/${profileId}/${file}`, bytes, { contentType: mimeType, upsert: false },
      );
      if (error) throw new Error(`Supabase Journey media upload failed: ${error.message}`);
    },
    async readUpload(profileId: string, file: string) {
      if (!isUuid(profileId) || !isValidMediaFile(file)) return null;
      const client = await getClient();
      const { data, error } = await client.storage.from("dira-media").download(`journey/${profileId}/${file}`);
      if (error) {
        if (error.statusCode === "404" || error.status === 404) return null;
        throw new Error(`Supabase Journey media download failed: ${error.message}`);
      }
      if (!data) throw new Error("Supabase Journey media download returned no data.");
      return Buffer.from(await data.arrayBuffer());
    },
  };
}

export const supabaseJourney = createSupabaseJourneyRepository();
