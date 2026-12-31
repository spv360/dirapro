import { cookies } from "next/headers";
import { platformBackend } from "../../../lib/platform";
import { authorizeApi } from "../../../lib/platform/session";
import { RECOVERY_GRANT_COOKIE, validRecoveryGrant } from "../../../lib/platform/supabase/recovery-grant";
import { createRecoveryHandlers } from "../../../lib/platform/supabase/recovery";
import { createSupabaseServerClient } from "../../../lib/platform/supabase/server";

export async function POST(request: Request) {
  const gate = await authorizeApi(request, { requireSession: false });
  if (gate instanceof Response) return gate;
  if (platformBackend !== "supabase") return Response.json({ error: "Password recovery is not available in this environment." }, { status: 503 });
  return createRecoveryHandlers(() => createSupabaseServerClient({ requireWritableCookies: true }), {
    authorized: async () => {
      const grant = (await cookies()).get(RECOVERY_GRANT_COOKIE)?.value;
      if (!grant) return false;
      const client = await createSupabaseServerClient({ requireWritableCookies: true });
      const { data: sessionData, error: sessionError } = await client.auth.getSession();
      if (sessionError) throw new Error("Unable to read the recovery session.");
      if (!sessionData.session) return false;
      const { data: userData, error: userError } = await client.auth.getUser();
      if (userError) {
        if (userError.status === 401 || userError.name === "AuthSessionMissingError") return false;
        throw new Error("Unable to validate the recovery session.");
      }
      return Boolean(userData.user && validRecoveryGrant(grant, sessionData.session.refresh_token, userData.user.id));
    },
    clear: async () => { (await cookies()).delete(RECOVERY_GRANT_COOKIE); },
  }).reset(request);
}
