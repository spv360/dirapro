import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  createConfirmationHandlers,
  safeConfirmationDestination,
  type ConfirmationClient,
} from "../app/lib/platform/supabase/confirmation.ts";

class FakeConfirmationClient implements ConfirmationClient {
  verified: { token_hash: string; type: "signup" | "recovery" } | null = null;
  exchangedCode: string | null = null;
  flowId: string | undefined;
  session: { access_token: string; refresh_token: string } | null = null;
  result: { error: { message: string } | null; data?: { session: { refresh_token: string; user: { id: string } } | null; redirectType?: string | null } } = { error: null };

  readonly auth = {
    verifyOtp: async (input: { token_hash: string; type: "signup" | "recovery" }) => {
      this.verified = input;
      return this.result;
    },
    exchangeCodeForSession: async (code: string, options?: { flowId?: string }) => {
      this.exchangedCode = code;
      this.flowId = options?.flowId;
      return this.result;
    },
    setSession: async (input: { access_token: string; refresh_token: string }) => {
      this.session = input;
      return this.result;
    },
  };
}

function handlers(client: FakeConfirmationClient, disabled = false) {
  return createConfirmationHandlers({
    accountsDisabled: () => disabled,
    createClient: async () => client,
    markRecovery: async () => {},
  });
}

function request(path: string, method = "GET", body?: unknown) {
  return new Request(`https://dira.example${path}`, {
    method,
    headers: {
      ...(method === "POST" ? { Origin: "https://dira.example", Host: "dira.example", "Content-Type": "application/json" } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("Supabase email confirmation callback", () => {
  test("preserves token_hash/type=signup verification", async () => {
    const client = new FakeConfirmationClient();
    const response = await handlers(client).GET(request("/auth/confirm?token_hash=otp-token&type=signup&next=%2Fdashboard"));

    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "https://dira.example/dashboard");
    assert.deepEqual(client.verified, { token_hash: "otp-token", type: "signup" });
  });

  test("accepts Supabase's ConfirmationURL redirect and establishes its fragment session", async () => {
    const client = new FakeConfirmationClient();
    const callback = handlers(client);
    const page = await callback.GET(request("/auth/confirm?next=%2Fonboarding"));
    const html = await page.text();

    assert.equal(page.status, 200);
    assert.match(html, /location\.hash/);
    assert.match(html, /access_token/);
    assert.match(html, /refresh_token/);

    const response = await callback.POST(request("/auth/confirm", "POST", {
      access_token: "confirmation-access-token",
      refresh_token: "confirmation-refresh-token",
      next: "/onboarding",
    }));
    assert.equal(response.status, 200);
    assert.deepEqual(client.session, {
      access_token: "confirmation-access-token",
      refresh_token: "confirmation-refresh-token",
    });
    assert.deepEqual(await response.json(), { redirectTo: "/onboarding" });
  });

  test("supports a Supabase PKCE code callback", async () => {
    const client = new FakeConfirmationClient();
    const response = await handlers(client).GET(request("/auth/confirm?code=auth-code"));

    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "https://dira.example/onboarding");
    assert.equal(client.exchangedCode, "auth-code");
  });

  test("recovery PKCE verifies the code and redirects to reset with a session grant", async () => {
    const client = new FakeConfirmationClient();
    const session = { refresh_token: "recovery-refresh", user: { id: "owner-id" } };
    client.result = { error: null, data: { session, redirectType: "recovery" } };
    let granted: typeof session | undefined;
    const callback = createConfirmationHandlers({
      accountsDisabled: () => false,
      createClient: async () => client,
      markRecovery: async (value) => { granted = value; },
    });
    const response = await callback.GET(request("/auth/confirm?next=%2Freset-password&code=valid-code&sb_flow_id=flow-id"));
    assert.equal(response.headers.get("location"), "https://dira.example/reset-password");
    assert.equal(client.exchangedCode, "valid-code");
    assert.equal(client.flowId, "flow-id");
    assert.deepEqual(granted, session);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  });

  test("recovery OTP verification supports another device and rejects expired or invalid links", async () => {
    const client = new FakeConfirmationClient();
    const session = { refresh_token: "recovery-refresh", user: { id: "owner-id" } };
    client.result = { error: null, data: { session } };
    const granted: (typeof session)[] = [];
    const callback = createConfirmationHandlers({
      accountsDisabled: () => false,
      createClient: async () => client,
      markRecovery: async (value) => { granted.push(value); },
    });

    const valid = await callback.GET(request("/auth/confirm?next=%2Freset-password&token_hash=valid&type=recovery"));
    assert.deepEqual(client.verified, { token_hash: "valid", type: "recovery" });
    assert.equal(valid.headers.get("location"), "https://dira.example/reset-password");
    assert.deepEqual(granted, [session]);
    client.result = { error: { message: "expired or already used" } };
    for (const path of [
      "/auth/confirm?next=%2Freset-password&code=expired",
      "/auth/confirm?next=%2Freset-password&token_hash=used&type=recovery",
      "/auth/confirm?next=%2Freset-password&error=access_denied",
    ]) {
      const failed = await callback.GET(request(path));
      assert.equal(failed.headers.get("location"), "https://dira.example/reset-password?recovery=failed");
    }
    assert.equal(granted.length, 1);
  });

  test("recovery fragment sessions continue to reset without changing signup confirmation", async () => {
    const client = new FakeConfirmationClient();
    const session = { refresh_token: "recovery-refresh", user: { id: "owner-id" } };
    client.result = { error: null, data: { session } };
    let granted = false;
    const callback = createConfirmationHandlers({
      accountsDisabled: () => false,
      createClient: async () => client,
      markRecovery: async () => { granted = true; },
    });
    const response = await callback.POST(request("/auth/confirm", "POST", {
      access_token: "access",
      refresh_token: "refresh",
      next: "/reset-password",
      type: "recovery",
    }));
    assert.deepEqual(await response.json(), { redirectTo: "/reset-password" });
    assert.equal(granted, true);
  });

  test("rejects open redirects and cross-origin session establishment", async () => {
    const callback = handlers(new FakeConfirmationClient());
    const destinationRequest = request("/auth/confirm");
    assert.equal(safeConfirmationDestination(destinationRequest, "https://attacker.example"), "/onboarding");
    assert.equal(safeConfirmationDestination(destinationRequest, "//attacker.example"), "/onboarding");

    for (const origin of ["https://attacker.example", "http://dira.example", "not a URL"]) {
      const response = await callback.POST(new Request("https://dira.example/auth/confirm", {
        method: "POST",
        headers: { Origin: origin, Host: "dira.example", "Content-Type": "application/json" },
        body: JSON.stringify({ access_token: "a", refresh_token: "r" }),
      }));
      assert.equal(response.status, 403);
    }
  });

  test("confirmation respects production account disablement", async () => {
    const client = new FakeConfirmationClient();
    const callback = handlers(client, true);
    const get = await callback.GET(request("/auth/confirm?token_hash=otp-token&type=signup"));
    const post = await callback.POST(request("/auth/confirm", "POST", {
      access_token: "access",
      refresh_token: "refresh",
    }));

    assert.equal(get.headers.get("location"), "https://dira.example/login?verification=unavailable");
    assert.equal(post.status, 503);
    assert.equal(client.verified, null);
    assert.equal(client.session, null);
  });
});
