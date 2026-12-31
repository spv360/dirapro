import { mediaStorage, platformBackend, profiles } from "../../../lib/platform";
import { matchesSignature } from "../../../lib/media-signature";
import { publishingDisabled, publishingDisabledResponse } from "../../../lib/publishing";
import { authorizeApi } from "../../../lib/platform/session";
import { validateImageFile } from "../../../lib/platform/validation";
import { signedUpload } from "../../../lib/platform/supabase/signed-upload";

export async function POST(request: Request) {
  // The local adapter must remain unavailable on serverless hosts.
  if (platformBackend === "local" && publishingDisabled()) return publishingDisabledResponse();
  const gate = await authorizeApi(request);
  if (gate instanceof Response) return gate;

  const agg = await profiles.getByOwner(gate.user!.id);
  if (!agg) return Response.json({ error: "Profile not found." }, { status: 404 });

  if (request.headers.get("content-type")?.startsWith("application/json")) {
    const body = await request.json().catch(() => null) as { type?: unknown; size?: unknown } | null;
    if (typeof body?.type !== "string" || typeof body.size !== "number" || !Number.isSafeInteger(body.size)) {
      return Response.json({ error: "Invalid file metadata." }, { status: 400 });
    }
    const problem = validateImageFile({ type: body.type, size: body.size });
    if (problem) return Response.json({ error: problem }, { status: body.size > 8 * 1024 * 1024 ? 413 : 415 });
    if (platformBackend !== "supabase") return Response.json({ proxy: true });
    const signed = await signedUpload(agg.profile.id, "profile", body.type);
    return Response.json({
      signedUrl: signed.signedUrl, publicKey: signed.publicKey,
      media: { file: signed.file, mimeType: body.type, size: body.size },
    });
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return Response.json({ error: "No file was provided." }, { status: 400 });

  const problem = validateImageFile(file);
  if (problem) return Response.json({ error: problem }, { status: file.size > 8 * 1024 * 1024 ? 413 : 415 });

  const bytes = Buffer.from(await file.arrayBuffer());
  if (!matchesSignature(file.type, bytes)) {
    return Response.json({ error: "The file contents do not match its type." }, { status: 415 });
  }

  const media = await mediaStorage.save(agg.profile.id, bytes, file.type);
  return Response.json({ media, url: `/api/media/profile/${agg.profile.id}/${media.file}` }, { status: 201 });
}
