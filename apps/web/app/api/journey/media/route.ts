import { randomUUID } from "node:crypto";
import { MEDIA_RULES, mediaKindFor, type JourneyMedia } from "../../../data/journey";
import { saveUpload } from "../../../lib/journey-store";
import { authorizeOwner } from "../../../lib/owner-auth";
import { matchesSignature } from "../../../lib/media-signature";
import { platformBackend } from "../../../lib/platform";
import { signedUpload } from "../../../lib/platform/supabase/signed-upload";

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

export async function POST(request: Request) {
  const auth = await authorizeOwner(request);
  if (auth instanceof Response) return auth;

  if (request.headers.get("content-type")?.startsWith("application/json")) {
    const body = await request.json().catch(() => null) as { type?: unknown; size?: unknown } | null;
    if (typeof body?.type !== "string" || typeof body.size !== "number" || !Number.isSafeInteger(body.size)) {
      return Response.json({ error: "Invalid file metadata." }, { status: 400 });
    }
    const kind = mediaKindFor(body.type);
    if (!kind) return Response.json({ error: "Unsupported file type." }, { status: 415 });
    if (body.size <= 0 || body.size > MEDIA_RULES[kind].maxBytes) {
      return Response.json({ error: `File exceeds the ${MEDIA_RULES[kind].maxBytes / 1024 / 1024} MB limit.` }, { status: 413 });
    }
    if (platformBackend !== "supabase") return Response.json({ proxy: true });
    const signed = await signedUpload(auth.profileId, "journey", body.type);
    return Response.json({
      signedUrl: signed.signedUrl, publicKey: signed.publicKey,
      media: { kind, file: signed.file, mimeType: body.type, size: body.size },
    });
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return Response.json({ error: "No file was provided." }, { status: 400 });
  }

  const kind = mediaKindFor(file.type);
  if (!kind) {
    return Response.json({ error: "Unsupported file type. Use JPEG, PNG or WebP images, or MP4 / WebM video." }, { status: 415 });
  }
  if (file.size <= 0 || file.size > MEDIA_RULES[kind].maxBytes) {
    return Response.json({ error: `${kind === "image" ? "Images" : "Videos"} must be under ${MEDIA_RULES[kind].maxBytes / 1024 / 1024} MB.` }, { status: 413 });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  if (!matchesSignature(file.type, bytes)) {
    return Response.json({ error: "The file contents do not match its type." }, { status: 415 });
  }

  const name = `${randomUUID()}.${EXTENSIONS[file.type]}`;
  await saveUpload(auth.profileId, name, bytes, file.type);

  const media: JourneyMedia = { kind, file: name, mimeType: file.type, size: file.size };
  return Response.json({ media }, { status: 201 });
}
