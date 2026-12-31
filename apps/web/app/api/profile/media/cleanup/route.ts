import { platformBackend } from "../../../../lib/platform";
import { authorizeApi } from "../../../../lib/platform/session";
import {
  mediaCleanup,
  MediaDeletionDisabledError,
  mediaDeletionEnabled,
} from "../../../../lib/platform/supabase/media-cleanup";

// Acts only on the signed-in owner's media; no profile or path is accepted from the request.
async function run(request: Request, action: () => Promise<object>) {
  // Local development storage has nothing to sweep here.
  if (platformBackend !== "supabase") return Response.json({ error: "Not found." }, { status: 404 });
  const gate = await authorizeApi(request);
  if (gate instanceof Response) return gate;
  try {
    return Response.json(await action(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof MediaDeletionDisabledError) return Response.json({ error: error.message }, { status: 403 });
    console.error(error instanceof Error ? error.message : "Supabase media cleanup failed.");
    return Response.json({ error: "Media cleanup could not be completed." }, { status: 500 });
  }
}

/** Dry run: reports stored media and its eligibility without changing anything. */
export const GET = (request: Request) => run(request, async () => ({
  dryRun: true,
  deletionEnabled: mediaDeletionEnabled(),
  ...await mediaCleanup.report(),
}));

/** Claims and deletes eligible uploads. Disabled unless DIRA_MEDIA_CLEANUP_DELETE=true and the service key is set. */
export const POST = (request: Request) => run(request, () => mediaCleanup.deleteUnused());
