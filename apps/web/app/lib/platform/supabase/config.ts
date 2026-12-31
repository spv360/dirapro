export class SupabaseConfigError extends Error {
  readonly reason: "missing_url" | "missing_public_key";

  constructor(reason: "missing_url" | "missing_public_key") {
    super("Supabase public configuration is incomplete.");
    this.name = "SupabaseConfigError";
    this.reason = reason;
  }
}

export function supabasePublicConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url?.trim()) throw new SupabaseConfigError("missing_url");
  if (!key?.trim()) throw new SupabaseConfigError("missing_public_key");
  return { url, key };
}

export const supabaseCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
};
