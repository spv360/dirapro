import { validateEmail, validatePassword } from "../validation.ts";
import { SupabaseConfigError } from "./config.ts";

type RecoveryError = { code?: string; message: string; status?: number; name?: string } | null;
type SessionResult = { data: { session: unknown | null }; error: RecoveryError };

export type RecoveryClient = {
  auth: {
    resetPasswordForEmail(email: string, options: { redirectTo: string }): Promise<{ error: RecoveryError }>;
    verifyOtp(input: { token_hash: string; type: "recovery" }): Promise<SessionResult>;
    exchangeCodeForSession(code: string, options?: { flowId?: string }): Promise<SessionResult>;
    setSession(input: { access_token: string; refresh_token: string }): Promise<SessionResult>;
    updateUser(input: { password: string }): Promise<{ error: RecoveryError }>;
  };
};

type RecoverySessionDependencies = {
  authorized(): Promise<boolean>;
  clear(): Promise<void>;
};

const noStore = { "Cache-Control": "private, no-store" };
const invalidLink = "This recovery link is invalid, expired or has already been used. Request a new link.";

const networkCodes = new Set([
  "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH",
  "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);
const authCodes = new Set([
  "over_request_rate_limit", "over_email_send_rate_limit", "too_many_requests",
  "weak_password", "same_password", "email_provider_disabled", "unexpected_failure",
  "validation_failed", "email_address_invalid",
]);

export function createRecoveryFetch(fetcher: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await fetcher(input, init);
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
      console.error("Supabase recovery network failure", {
        code: typeof code === "string" && networkCodes.has(code) ? code : "unknown",
      });
      throw error;
    }
  };
}

function logFailure(stage: "client_initialization" | "request" | "reset", error: unknown) {
  if (error instanceof SupabaseConfigError) {
    console.error("Supabase recovery failure", { stage, kind: "configuration", reason: error.reason });
    return;
  }
  if (error && typeof error === "object") {
    const details = error as { name?: unknown; code?: unknown; status?: unknown };
    const name = typeof details.name === "string" && ["AuthApiError", "AuthRetryableFetchError", "AuthUnknownError"].includes(details.name)
      ? details.name : "other";
    const code = typeof details.code === "string" && authCodes.has(details.code) ? details.code : "other";
    const status = typeof details.status === "number" && Number.isInteger(details.status) && details.status >= 0 && details.status <= 599
      ? details.status : undefined;
    console.error("Supabase recovery failure", { stage, kind: name, code, ...(status === undefined ? {} : { status }) });
    return;
  }
  console.error("Supabase recovery failure", { stage, kind: "other" });
}

function failure(error: string, status: number, code?: string) {
  return Response.json({ error, ...(code ? { code } : {}) }, { status, headers: noStore });
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function token(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 8192;
}

function recoveryOrigin(request: Request): { origin: string } | { error: "configuration" | "origin" } {
  let previewOrigin: string | undefined;
  if (process.env.VERCEL_ENV === "preview") {
    const host = process.env.VERCEL_URL;
    try {
      if (!host) return { error: "configuration" };
      const url = new URL(`https://${host}`);
      if (url.hostname !== host || url.href !== `https://${host}/` || url.origin === "https://www.dira.world") {
        return { error: "configuration" };
      }
      previewOrigin = url.origin;
    } catch {
      return { error: "configuration" };
    }
  }

  const origin = request.headers.get("origin");
  if (!origin) return { error: "origin" };
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return { error: "origin" };
  }
  if (url.origin !== origin || !["http:", "https:"].includes(url.protocol)) return { error: "origin" };

  if (process.env.VERCEL_ENV === "preview") {
    return origin === previewOrigin ? { origin } : { error: "origin" };
  }
  if (process.env.VERCEL_ENV === "production") {
    return origin === "https://www.dira.world" ? { origin } : { error: "origin" };
  }
  if (!process.env.VERCEL) {
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? { origin } : { error: "origin" };
  }
  return { error: "configuration" };
}

function serviceFailure(error: NonNullable<RecoveryError>, stage: "request" | "reset") {
  logFailure(stage, error);
  if (error.status === 429 || ["over_request_rate_limit", "over_email_send_rate_limit", "too_many_requests"].includes(error.code ?? "")) {
    return failure("Too many attempts. Please wait and try again.", 429);
  }
  if (error.code === "weak_password" || error.code === "same_password") {
    return failure(error.code === "same_password" ? "Choose a password different from your current password." : "Choose a stronger password.", 422);
  }
  return failure("The authentication service is temporarily unavailable. Please try again.", 503);
}

export function createRecoveryHandlers(createClient: () => Promise<RecoveryClient>, recoverySession?: RecoverySessionDependencies) {
  return {
    async request(request: Request): Promise<Response> {
      const body = object(await request.json().catch(() => null));
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const emailError = validateEmail(email);
      if (emailError) return failure(emailError, 422);
      const destination = recoveryOrigin(request);
      if ("error" in destination) {
        console.error("Supabase recovery failure", { stage: "origin_validation", kind: destination.error });
        return destination.error === "configuration"
          ? failure("Password recovery is unavailable because the deployment address is not configured correctly.", 503)
          : failure("Invalid or missing recovery origin. Open the current deployment and try again.", 403);
      }
      let client: RecoveryClient;
      try {
        client = await createClient();
      } catch (error) {
        logFailure("client_initialization", error);
        return failure("The authentication service is temporarily unavailable. Please try again.", 503);
      }
      try {
        const callback = new URL("/auth/confirm", destination.origin);
        callback.searchParams.set("next", "/reset-password");
        const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: callback.toString() });
        if (error && !["user_not_found", "email_not_found"].includes(error.code ?? "")) return serviceFailure(error, "request");
        return Response.json(
          { message: "If an account exists for this email, we’ll send a password recovery link." },
          { headers: noStore },
        );
      } catch (error) {
        logFailure("request", error);
        return failure("The authentication service is temporarily unavailable. Please try again.", 503);
      }
    },

    async reset(request: Request): Promise<Response> {
      const body = object(await request.json().catch(() => null));
      const password = typeof body.password === "string" ? body.password : "";
      const passwordError = validatePassword(password);
      if (passwordError) return failure(passwordError, 422);

      const proof = object(body.proof);
      const kind = proof.kind;
      if (
        !((kind === "token_hash" && token(proof.token)) ||
          (kind === "code" && token(proof.code)) ||
          (kind === "session" && token(proof.access_token) && token(proof.refresh_token)) ||
          kind === "recovery_session")
      ) return failure(invalidLink, 400, "INVALID_RECOVERY_LINK");

      try {
        const client = await createClient();
        let verified: SessionResult;
        if (kind === "recovery_session") {
          if (!recoverySession || !(await recoverySession.authorized())) {
            if (recoverySession) await recoverySession.clear();
            return failure(invalidLink, 400, "INVALID_RECOVERY_LINK");
          }
          const { error } = await client.auth.updateUser({ password });
          if (error) {
            await recoverySession.clear();
            const response = serviceFailure(error, "reset");
            return failure(`${(await response.json()).error} Request a new recovery link before trying again.`, response.status, "RECOVERY_CONSUMED");
          }
          await recoverySession.clear();
          return Response.json({ message: "Your password has been updated." }, { headers: noStore });
        }
        if (kind === "token_hash" && token(proof.token)) {
          verified = await client.auth.verifyOtp({ token_hash: proof.token, type: "recovery" });
        } else if (kind === "code" && token(proof.code)) {
          verified = await client.auth.exchangeCodeForSession(proof.code, token(proof.flowId) ? { flowId: proof.flowId } : undefined);
        } else if (kind === "session" && token(proof.access_token) && token(proof.refresh_token)) {
          verified = await client.auth.setSession({ access_token: proof.access_token, refresh_token: proof.refresh_token });
        } else {
          return failure(invalidLink, 400, "INVALID_RECOVERY_LINK");
        }
        if (verified.error) {
          if (verified.error.name === "AuthRetryableFetchError" || (verified.error.status ?? 0) >= 500 || verified.error.status === 429) {
            return serviceFailure(verified.error, "reset");
          }
          return failure(invalidLink, 400, "INVALID_RECOVERY_LINK");
        }
        if (!verified.data.session) return failure(invalidLink, 400, "INVALID_RECOVERY_LINK");

        const { error } = await client.auth.updateUser({ password });
        if (error) {
          // Verification consumes the recovery proof, so another attempt needs a new link.
          const response = serviceFailure(error, "reset");
          return failure(`${(await response.json()).error} Request a new recovery link before trying again.`, response.status, "RECOVERY_CONSUMED");
        }
        return Response.json({ message: "Your password has been updated." }, { headers: noStore });
      } catch (error) {
        logFailure("reset", error);
        return failure("We could not complete the reset. If the link no longer works, request a new one.", 503);
      }
    },
  };
}
