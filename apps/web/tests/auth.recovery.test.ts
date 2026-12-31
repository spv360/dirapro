import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import { supabasePublicConfig } from "../app/lib/platform/supabase/config.ts";
import { createRecoveryFetch, createRecoveryHandlers, type RecoveryClient } from "../app/lib/platform/supabase/recovery.ts";
import { createRecoveryGrant, RECOVERY_GRANT_TTL, validRecoveryGrant } from "../app/lib/platform/supabase/recovery-grant.ts";

class FakeRecoveryClient implements RecoveryClient {
  requestInput: { email: string; redirectTo: string } | null = null;
  verified = "";
  updated = "";
  used = false;
  requestError: { code?: string; message: string; status?: number } | null = null;
  updateError: { code?: string; message: string; status?: number } | null = null;
  readonly auth = {
    resetPasswordForEmail: async (email: string, options: { redirectTo: string }) => {
      this.requestInput = { email, ...options };
      return { error: this.requestError };
    },
    verifyOtp: async (input: { token_hash: string; type: "recovery" }) => {
      this.verified = `${input.type}:${input.token_hash}`;
      if (this.used || input.token_hash !== "valid") {
        return { data: { session: null }, error: { code: "otp_expired", message: "Invalid token", status: 403 } };
      }
      this.used = true;
      return { data: { session: {} }, error: null };
    },
    exchangeCodeForSession: async (code: string, options?: { flowId?: string }) => {
      this.verified = `code:${code}:${options?.flowId ?? ""}`;
      return { data: { session: {} }, error: null };
    },
    setSession: async (input: { access_token: string; refresh_token: string }) => {
      this.verified = `session:${input.access_token}:${input.refresh_token}`;
      return { data: { session: {} }, error: null };
    },
    updateUser: async (input: { password: string }) => {
      this.updated = input.password;
      return { error: this.updateError };
    },
  };
}

function request(path: string, body: unknown) {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
    body: JSON.stringify(body),
  });
}

describe("Supabase password recovery", () => {
  test("requests an email without revealing whether the account exists", async () => {
    const client = new FakeRecoveryClient();
    const handlers = createRecoveryHandlers(async () => client);
    const first = await handlers.request(request("/api/auth/forgot-password", { email: "  Doctor@Example.com " }));
    assert.equal(first.status, 200);
    assert.deepEqual(client.requestInput, { email: "doctor@example.com", redirectTo: "http://localhost:3000/auth/confirm?next=%2Freset-password" });
    client.requestError = { code: "user_not_found", message: "Unknown user" };
    const missing = await handlers.request(request("/api/auth/forgot-password", { email: "missing@example.com" }));
    assert.deepEqual(await first.json(), await missing.json());
    assert.equal((await handlers.request(request("/api/auth/forgot-password", { email: "not-an-email" }))).status, 422);
    client.requestError = { code: "over_email_send_rate_limit", message: "rate limited", status: 429 };
    assert.equal((await handlers.request(request("/api/auth/forgot-password", { email: "doctor@example.com" }))).status, 429);
  });

  test("recovery redirect uses the request origin in Preview and Production", async () => {
    const saved = {
      VERCEL: process.env.VERCEL,
      VERCEL_ENV: process.env.VERCEL_ENV,
      VERCEL_URL: process.env.VERCEL_URL,
      VERCEL_BRANCH_URL: process.env.VERCEL_BRANCH_URL,
    };
    const preview = "dirapro-mwscp1dq5-spherevista360-6451s-projects.vercel.app";
    try {
      process.env.VERCEL = "1";
      process.env.VERCEL_URL = preview;
      delete process.env.VERCEL_BRANCH_URL;
      for (const [environment, origin] of [
        ["preview", `https://${preview}`],
        ["production", "https://www.dira.world"],
      ]) {
        process.env.VERCEL_ENV = environment;
        const client = new FakeRecoveryClient();
        const response = await createRecoveryHandlers(async () => client).request(new Request("http://internal/api/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: origin },
          body: JSON.stringify({ email: "doctor@example.com" }),
        }));
        assert.equal(response.status, 200);
        assert.equal(client.requestInput?.redirectTo, `${origin}/auth/confirm?next=%2Freset-password`);
      }
      process.env.VERCEL_URL = "production-deployment.example";
      const productionClient = new FakeRecoveryClient();
      const productionAlias = await createRecoveryHandlers(async () => productionClient).request(new Request("http://internal/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://production-deployment.example" },
        body: JSON.stringify({ email: "doctor@example.com" }),
      }));
      assert.equal(productionAlias.status, 403);
      assert.equal(productionClient.requestInput, null);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  test("recovery rejects untrusted, malformed and production origins in Preview", async () => {
    const saved = {
      VERCEL: process.env.VERCEL,
      VERCEL_ENV: process.env.VERCEL_ENV,
      VERCEL_URL: process.env.VERCEL_URL,
      VERCEL_BRANCH_URL: process.env.VERCEL_BRANCH_URL,
    };
    try {
      process.env.VERCEL = "1";
      process.env.VERCEL_ENV = "preview";
      process.env.VERCEL_URL = "preview.example";
      process.env.VERCEL_BRANCH_URL = "branch-preview.example";
      for (const origin of [
        "https://attacker.example", "https://preview.example.attacker.example",
        "http://preview.example", "https://preview.example:444",
        "https://preview.example/path", "https://www.dira.world", "https://branch-preview.example", "null", "",
      ]) {
        let initialized = false;
        const response = await createRecoveryHandlers(async () => {
          initialized = true;
          return new FakeRecoveryClient();
        }).request(new Request("https://preview.example/api/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: origin },
          body: JSON.stringify({ email: "doctor@example.com" }),
        }));
        assert.equal(response.status, 403, origin);
        assert.match((await response.json()).error, /Invalid or missing recovery origin/);
        assert.equal(initialized, false);
      }
      for (const host of [undefined, "https://preview.example", "preview.example/path", "preview.example:443", "www.dira.world"]) {
        if (host === undefined) delete process.env.VERCEL_URL; else process.env.VERCEL_URL = host;
        const client = new FakeRecoveryClient();
        const response = await createRecoveryHandlers(async () => client).request(new Request("https://preview.example/api/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "https://preview.example" },
          body: JSON.stringify({ email: "doctor@example.com" }),
        }));
        assert.equal(response.status, 503, host);
        assert.match((await response.json()).error, /deployment address is not configured correctly/);
        assert.equal(client.requestInput, null);
      }
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  test("callback recovery grants are time-limited and bound to the session and user", () => {
    const issued = 1_800_000_000_000;
    const grant = createRecoveryGrant("refresh-token", "user-id", issued);
    assert.equal(validRecoveryGrant(grant, "refresh-token", "user-id", issued), true);
    assert.equal(validRecoveryGrant(grant, "other-token", "user-id", issued), false);
    assert.equal(validRecoveryGrant(grant, "refresh-token", "other-user", issued), false);
    assert.equal(validRecoveryGrant(grant, "refresh-token", "user-id", issued + (RECOVERY_GRANT_TTL + 1) * 1000), false);
    assert.equal(validRecoveryGrant(grant, "refresh-token", "user-id", issued - 1000), false);
    assert.equal(validRecoveryGrant("invalid", "refresh-token", "user-id", issued), false);
  });

  test("callback recovery requires a valid session grant and clears it after use", async () => {
    const client = new FakeRecoveryClient();
    let authorized = false;
    let cleared = 0;
    const handlers = createRecoveryHandlers(async () => client, {
      authorized: async () => authorized,
      clear: async () => { cleared++; },
    });
    const body = { password: "new-password-123", proof: { kind: "recovery_session" } };
    assert.equal((await handlers.reset(request("/api/auth/reset-password", body))).status, 400);
    assert.equal(client.updated, "");
    authorized = true;
    assert.equal((await handlers.reset(request("/api/auth/reset-password", body))).status, 200);
    assert.equal(client.updated, body.password);
    assert.equal(cleared, 2);
  });

  test("validates the password before consuming the recovery token, then rejects reuse", async () => {
    const client = new FakeRecoveryClient();
    const handlers = createRecoveryHandlers(async () => client);
    const proof = { kind: "token_hash", token: "valid" };
    assert.equal((await handlers.reset(request("/api/auth/reset-password", { password: "short", proof }))).status, 422);
    assert.equal(client.verified, "");
    const response = await handlers.reset(request("/api/auth/reset-password", { password: "new-password-123", proof }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(client.verified, "recovery:valid");
    assert.equal(client.updated, "new-password-123");
    client.updated = "";
    const reused = await handlers.reset(request("/api/auth/reset-password", { password: "new-password-456", proof }));
    assert.equal(reused.status, 400);
    assert.equal((await reused.json()).code, "INVALID_RECOVERY_LINK");
    assert.equal(client.updated, "");
  });

  test("handles PKCE and legacy fragment callbacks, and rejects invalid proofs", async () => {
    const client = new FakeRecoveryClient();
    const handlers = createRecoveryHandlers(async () => client);
    const password = "new-password-123";
    assert.equal((await handlers.reset(request("/api/auth/reset-password", { password, proof: { kind: "code", code: "abc", flowId: "flow" } }))).status, 200);
    assert.equal(client.verified, "code:abc:flow");
    assert.equal((await handlers.reset(request("/api/auth/reset-password", { password, proof: { kind: "session", access_token: "a", refresh_token: "r" } }))).status, 200);
    assert.equal(client.verified, "session:a:r");
    client.updated = "";
    for (const proof of [{}, { kind: "session", access_token: "a" }, { kind: "token_hash", token: "expired" }]) {
      const response = await handlers.reset(request("/api/auth/reset-password", { password, proof }));
      assert.equal(response.status, 400);
      assert.equal(client.updated, "");
    }
  });

  test("reports a consumed link when Supabase refuses the new password", async () => {
    const client = new FakeRecoveryClient();
    client.updateError = { code: "same_password", message: "same password", status: 422 };
    const response = await createRecoveryHandlers(async () => client).reset(request("/api/auth/reset-password", {
      password: "existing-password-1", proof: { kind: "token_hash", token: "valid" },
    }));
    assert.equal(response.status, 422);
    const body = await response.json();
    assert.equal(body.code, "RECOVERY_CONSUMED");
    assert.match(body.error, /new recovery link/);
  });

  test("reports service failures instead of claiming an email was sent", async () => {
    const handlers = createRecoveryHandlers(async () => { throw new Error("offline"); });
    const response = await handlers.request(request("/api/auth/forgot-password", { email: "doctor@example.com" }));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "The authentication service is temporarily unavailable. Please try again." });
  });

  test("missing Supabase configuration fails safely and logs which setting is missing", async () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    const logs: unknown[][] = [];
    const logger = mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
    try {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
      const handlers = createRecoveryHandlers(async () => {
        supabasePublicConfig();
        throw new Error("Client must not initialize");
      });
      const missingUrl = await handlers.request(request("/api/auth/forgot-password", { email: "doctor@example.com" }));
      assert.equal(missingUrl.status, 503);
      assert.match(JSON.stringify(logs), /missing_url/);

      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      const missingKey = await handlers.request(request("/api/auth/forgot-password", { email: "doctor@example.com" }));
      assert.equal(missingKey.status, 503);
      assert.match(JSON.stringify(logs), /missing_public_key/);

      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "";
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-public-key";
      assert.equal(supabasePublicConfig().key, "test-public-key");
    } finally {
      if (url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = url;
      if (anon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
      if (publishable === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = publishable;
      logger.mock.restore();
    }
  });

  test("invalid email is rejected before client initialization", async () => {
    let initialized = false;
    const handlers = createRecoveryHandlers(async () => {
      initialized = true;
      throw new Error("Unexpected initialization");
    });
    const response = await handlers.request(request("/api/auth/forgot-password", { email: "invalid" }));
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "Enter a valid email address." });
    assert.equal(initialized, false);
  });

  test("initialization and Supabase service errors return 503 without leaking secrets to logs", async () => {
    const secret = "secret-token-and-user-data";
    const logs: unknown[][] = [];
    const logger = mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
    try {
      const failedInit = createRecoveryHandlers(async () => { throw new Error(secret); });
      const initResponse = await failedInit.request(request("/api/auth/forgot-password", { email: "doctor@example.com" }));
      assert.equal(initResponse.status, 503);
      assert.match((await initResponse.json()).error, /temporarily unavailable/);
      assert.match(JSON.stringify(logs), /"stage":"client_initialization"/);

      const client = new FakeRecoveryClient();
      client.requestError = { code: secret, message: secret, status: 500 };
      const serviceResponse = await createRecoveryHandlers(async () => client).request(request("/api/auth/forgot-password", { email: "doctor@example.com" }));
      assert.equal(serviceResponse.status, 503);
      assert.match((await serviceResponse.json()).error, /temporarily unavailable/);
      assert.doesNotMatch(JSON.stringify(logs), new RegExp(secret));
      assert.match(JSON.stringify(logs), /"stage":"request"/);
      assert.match(JSON.stringify(logs), /"status":500/);
    } finally {
      logger.mock.restore();
    }
  });

  test("network diagnostics retain a safe DNS error code, not the underlying error details", async () => {
    const logs: unknown[][] = [];
    const logger = mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
    const error = new TypeError("private-message", { cause: { code: "ENOTFOUND", hostname: "private-host" } });
    try {
      const diagnosticFetch = createRecoveryFetch(async () => { throw error; });
      await assert.rejects(diagnosticFetch("https://example.test"), (thrown) => thrown === error);
      assert.match(JSON.stringify(logs), /ENOTFOUND/);
      assert.doesNotMatch(JSON.stringify(logs), /private-message|private-host/);
    } finally {
      logger.mock.restore();
    }
  });
});
