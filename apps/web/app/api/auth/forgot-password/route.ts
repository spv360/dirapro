import { platformBackend } from "../../../lib/platform";
import { authorizeApi } from "../../../lib/platform/session";
import { createRecoveryFetch, createRecoveryHandlers } from "../../../lib/platform/supabase/recovery";
import { createSupabaseServerClient } from "../../../lib/platform/supabase/server";

export async function POST(request: Request) {
  const gate = await authorizeApi(request, { requireSession: false, skipOptionalSession: true });
  if (gate instanceof Response) {
    if (gate.status === 503) {
      console.error("Password recovery unavailable", {
        stage: "account_guard",
        backend: platformBackend === "supabase" ? "supabase" : "other",
        urlConfigured: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()),
        publicKeyConfigured: Boolean((process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)?.trim()),
        publishingDisabled: process.env.DIRA_PUBLISHING_DISABLED === "true",
        environment: ["preview", "production"].includes(process.env.VERCEL_ENV ?? "") ? process.env.VERCEL_ENV : "other",
        productionWritesEnabled: process.env.DIRA_ENABLE_ACCOUNT_WRITES === "true",
      });
    }
    return gate;
  }
  if (platformBackend !== "supabase") {
    console.error("Password recovery unavailable", { stage: "backend", reason: "supabase_not_selected" });
    return Response.json({ error: "Password recovery is not available in this environment." }, { status: 503 });
  }
  return createRecoveryHandlers(() => createSupabaseServerClient({
    requireWritableCookies: true,
    fetch: createRecoveryFetch(),
  })).request(request);
}
