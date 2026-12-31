import { isValidMediaFile } from "../../../../data/journey";
import { findByMediaFile, isPublic, readUpload } from "../../../../lib/journey-store";
import { resolveOwnerProfileId } from "../../../../lib/owner-auth";
import { demoProfile } from "../../../../data/profile";
import { profiles } from "../../../../lib/platform";
import { mediaStream } from "../../../../lib/media-stream";

const TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
};

type Context = { params: Promise<{ file: string }> };

export async function GET(request: Request, { params }: Context) {
  const { file } = await params;
  if (!isValidMediaFile(file)) return new Response("Not found", { status: 404 });

  // Only attached media can be served; private items remain owner-only.
  const item = await findByMediaFile(file);
  if (!item) return new Response("Not found", { status: 404 });
  // Public only when the item is published+public AND its profile is itself live.
  let visible = isPublic(item);
  if (visible && item.profileId !== demoProfile.username) {
    visible = (await profiles.getById(item.profileId))?.profile.status === "published";
  }
  if (!visible) {
    const owner = await resolveOwnerProfileId();
    if (!owner || item.profileId !== owner) {
      return new Response("Not found", { status: 404 });
    }
  }

  const bytes = await readUpload(item.profileId, file);
  if (!bytes) return new Response("Not found", { status: 404 });
  const size = bytes.length;

  const headers: Record<string, string> = {
    "Content-Type": TYPES[file.split(".").pop() ?? ""],
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  };

  // Range support so video can seek and play in Safari.
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  let start = 0;
  let end = size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    } else {
      start = Math.max(size - Number(range[2]), 0);
    }
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
  }

  const length = end - start + 1;
  const buffer = new Uint8Array(bytes.subarray(start, end + 1));

  headers["Content-Length"] = String(length);
  if (range) {
    headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    return new Response(mediaStream(buffer), { status: 206, headers });
  }
  return new Response(mediaStream(buffer), { headers });
}
