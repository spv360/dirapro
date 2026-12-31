import { cookies } from "next/headers";
import { accountsDisabled } from "../../lib/platform/session";
import { supabaseCookieOptions } from "../../lib/platform/supabase/config";
import { createSupabaseServerClient } from "../../lib/platform/supabase/server";
import { createConfirmationHandlers } from "../../lib/platform/supabase/confirmation";
import { createRecoveryGrant, RECOVERY_GRANT_COOKIE, RECOVERY_GRANT_TTL } from "../../lib/platform/supabase/recovery-grant";

const handlers = createConfirmationHandlers({
  accountsDisabled,
  createClient: async (requireWritableCookies) =>
    createSupabaseServerClient({ requireWritableCookies }),
  markRecovery: async (session) => {
    (await cookies()).set(
      RECOVERY_GRANT_COOKIE,
      createRecoveryGrant(session.refresh_token, session.user.id),
      { ...supabaseCookieOptions, maxAge: RECOVERY_GRANT_TTL },
    );
  },
});

export const GET = handlers.GET;
export const POST = handlers.POST;
