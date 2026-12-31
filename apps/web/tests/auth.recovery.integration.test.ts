// Run against a production build; Supabase is replaced by a local HTTP fixture.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

type Locator = {
  fill(value: string): Promise<void>;
  click(): Promise<void>;
  waitFor(): Promise<void>;
  getByText(text: RegExp): Locator;
};
type Page = {
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  url(): string;
  getByLabel(name: string, options?: { exact: boolean }): Locator;
  getByRole(role: string, options?: { name: string }): Locator;
  getByText(text: string, options: { exact: boolean }): Locator;
  evaluate<T>(callback: () => T): Promise<T>;
};
type ApiResponse = { status(): number; headers(): Record<string, string> };
type BrowserContext = {
  newPage(): Promise<Page>;
  close(): Promise<void>;
  cookies(): Promise<{ name: string; httpOnly: boolean }[]>;
  request: {
    post(url: string, options: { headers: Record<string, string>; data: object }): Promise<ApiResponse>;
    get(url: string, options: { maxRedirects: number }): Promise<ApiResponse>;
  };
};
type Browser = {
  newContext(options?: { viewport: { width: number; height: number } }): Promise<BrowserContext>;
  close(): Promise<void>;
};

const { chromium }: { chromium: { launch(options: { headless: boolean }): Promise<Browser> } } =
  createRequire(import.meta.url)("playwright");

let supabase: Server;
let app: ChildProcess;
let browser: Browser;
let appUrl: string;
let used = false;
let password = "";
let requestedEmail = "";
let codeChallenge = "";
let recoveryRedirect = "";
let pkceUsed = false;
const user = { id: "5fb59f48-8888-4c12-8f46-78787ff133a2", email: "doctor@example.com", aud: "authenticated", role: "authenticated" };
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600, role: "authenticated" })}.fixture`;
const session = { access_token: jwt, refresh_token: "fixture-refresh-token", expires_in: 3600, token_type: "bearer", user };

before(async () => {
  supabase = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader("Content-Type", "application/json");
    if (req.url?.startsWith("/auth/v1/recover")) {
      requestedEmail = body.email;
      codeChallenge = body.code_challenge;
      recoveryRedirect = new URL(req.url, "http://localhost").searchParams.get("redirect_to") ?? "";
      if (body.email === "service-failure@example.com") {
        res.writeHead(500).end(JSON.stringify({ code: "unexpected_failure", msg: "Mail service unavailable" }));
      } else {
        res.end("{}");
      }
    } else if (req.url === "/auth/v1/token?grant_type=password") {
      if (body.email !== user.email || body.password !== "existing-password-1") {
        res.writeHead(400).end(JSON.stringify({ code: "invalid_credentials", msg: "Invalid login credentials" }));
      } else {
        res.end(JSON.stringify(session));
      }
    } else if (req.url === "/auth/v1/token?grant_type=pkce") {
      const challenge = createHash("sha256").update(body.code_verifier ?? "").digest("base64url");
      if (body.auth_code !== "valid-code" || challenge !== codeChallenge || pkceUsed) {
        res.writeHead(400).end(JSON.stringify({ code: "bad_code_verifier", msg: "Invalid code" }));
      } else {
        pkceUsed = true;
        res.end(JSON.stringify(session));
      }
    } else if (req.url === "/auth/v1/verify") {
      if (body.type !== "recovery" || body.token_hash !== "valid-token" || used) {
        res.writeHead(403).end(JSON.stringify({ code: "otp_expired", msg: "Expired" }));
      } else {
        used = true;
        res.end(JSON.stringify(session));
      }
    } else if (req.url === "/auth/v1/user" && req.method === "GET") {
      if (req.headers.authorization !== `Bearer ${jwt}`) res.writeHead(401).end("{}");
      else res.end(JSON.stringify(user));
    } else if (req.url === "/auth/v1/user" && req.method === "PUT") {
      if (req.headers.authorization !== `Bearer ${jwt}`) res.writeHead(401).end("{}");
      else {
        password = body.password;
        res.end(JSON.stringify(user));
      }
    } else {
      res.writeHead(404).end(JSON.stringify({ error: `Unexpected fixture request: ${req.method} ${req.url}` }));
    }
  });
  await new Promise<void>((resolve) => supabase.listen(0, "127.0.0.1", resolve));
  const address = supabase.address();
  if (!address || typeof address === "string") throw new Error("Supabase fixture did not start");
  const portServer = createServer();
  await new Promise<void>((resolve) => portServer.listen(0, "127.0.0.1", resolve));
  const portAddress = portServer.address();
  if (!portAddress || typeof portAddress === "string") throw new Error("Could not allocate app port");
  const port = portAddress.port;
  await new Promise<void>((resolve, reject) => portServer.close((error) => error ? reject(error) : resolve()));
  appUrl = `http://localhost:${port}`;
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      DIRA_BACKEND: "supabase",
      DIRA_PUBLISHING_DISABLED: "false",
      VERCEL: "",
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${address.port}`,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "public-test-key",
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${appUrl}/forgot-password`)).ok) break;
    } catch { /* Wait for the production server. */ }
    if (app.exitCode !== null) throw new Error("Production server exited during startup");
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (i === 79) throw new Error("Production server did not start");
  }
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  app?.kill();
  if (supabase) await new Promise<void>((resolve, reject) => supabase.close((error) => error ? reject(error) : resolve()));
});

test("mobile recovery persists the Supabase session and rejects a reused link", async () => {
  const requester = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await requester.newPage();
    await page.goto(`${appUrl}/forgot-password`);
    const rejected = await requester.request.post(`${appUrl}/api/auth/forgot-password`, {
      headers: { Origin: "https://foreign.example" }, data: { email: "doctor@example.com" },
    });
    assert.equal(rejected.status(), 403);
    await page.getByLabel("Email").fill("doctor@example.com");
    await page.getByRole("button", { name: "Send recovery link" }).click();
    await page.getByRole("status").getByText(/If an account exists/).waitFor();
    assert.equal(requestedEmail, "doctor@example.com");
    assert.equal(recoveryRedirect, `${appUrl}/auth/confirm?next=%2Freset-password`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

    const recoveryPage = await context.newPage();
    await recoveryPage.goto(`${recoveryRedirect}&token_hash=valid-token&type=recovery`);
    await recoveryPage.getByLabel("New password", { exact: true }).waitFor();
    assert.equal(new URL(recoveryPage.url()).pathname, "/reset-password");
    assert.equal(new URL(recoveryPage.url()).search, "");
    await recoveryPage.reload();
    await recoveryPage.getByLabel("New password", { exact: true }).fill("new-password-123");
    await recoveryPage.getByLabel("Confirm new password").fill("new-password-123");
    assert.equal(await recoveryPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await recoveryPage.getByRole("button", { name: "Update password" }).click();
    await recoveryPage.getByText("Your password has been updated.", { exact: false }).waitFor();
    assert.equal(password, "new-password-123");
    const cookies = await context.cookies();
    assert.ok(cookies.some((cookie) => cookie.name.includes("auth-token") && cookie.httpOnly));
    const login = await context.request.get(`${appUrl}/login`, { maxRedirects: 0 });
    assert.equal(login.status(), 307);
    assert.equal(login.headers().location, "/dashboard");

    await recoveryPage.goto(`${recoveryRedirect}&token_hash=valid-token&type=recovery`);
    await recoveryPage.getByRole("alert").getByText(/invalid, expired or has already been used/).waitFor();
    assert.equal(password, "new-password-123");
  } finally {
    await requester.close();
    await context.close();
  }
});

test("the standard PKCE recovery callback works in the requesting browser", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${appUrl}/forgot-password`);
    await page.getByLabel("Email").fill("doctor@example.com");
    await page.getByRole("button", { name: "Send recovery link" }).click();
    await page.getByRole("status").getByText(/If an account exists/).waitFor();
    assert.ok(codeChallenge);
    await page.goto(`${recoveryRedirect}&code=valid-code`);
    await page.getByLabel("New password", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/reset-password");
    await page.reload();
    await page.getByLabel("New password", { exact: true }).fill("another-password-1");
    await page.getByLabel("Confirm new password").fill("another-password-1");
    await page.getByRole("button", { name: "Update password" }).click();
    await page.getByText("Your password has been updated.", { exact: false }).waitFor();
    assert.equal(password, "another-password-1");
    await page.goto(`${recoveryRedirect}&code=valid-code`);
    await page.getByRole("alert").getByText(/invalid, expired or has already been used/).waitFor();
  } finally {
    await context.close();
  }
});

test("a password sign-in session remains available after browser refresh and navigation", async () => {
  const context = await browser.newContext();
  try {
    const login = await context.request.post(`${appUrl}/api/auth/login`, {
      headers: { Origin: appUrl }, data: { identifier: user.email, password: "existing-password-1" },
    });

    assert.equal(login.status(), 200);
    const page = await context.newPage();
    await page.goto(`${appUrl}/forgot-password`);
    await page.reload();
    await page.goto(`${appUrl}/reset-password`);
    const response = await context.request.get(`${appUrl}/login`, { maxRedirects: 0 });
    assert.equal(response.status(), 307);
    assert.equal(response.headers().location, "/dashboard");
  } finally {
    await context.close();
  }
});

test("recovery service failures are shown to the user rather than reported as success", async () => {
  const context = await browser.newContext();
  try {
    const response = await context.request.post(`${appUrl}/api/auth/forgot-password`, {
      headers: { Origin: appUrl }, data: { email: "service-failure@example.com" },
    });
    assert.equal(response.status(), 503);
    const page = await context.newPage();
    await page.goto(`${appUrl}/forgot-password`);
    await page.getByLabel("Email").fill("service-failure@example.com");
    await page.getByRole("button", { name: "Send recovery link" }).click();
    await page.getByRole("alert").getByText(/authentication service is temporarily unavailable/).waitFor();
  } finally {
    await context.close();
  }
});

test("Preview rejects recovery safely when Supabase configuration is missing", async () => {
  const portServer = createServer();
  await new Promise<void>((resolve) => portServer.listen(0, "127.0.0.1", resolve));
  const address = portServer.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate app port");
  await new Promise<void>((resolve, reject) => portServer.close((error) => error ? reject(error) : resolve()));
  const base = `http://localhost:${address.port}`;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(address.port)], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      VERCEL: "1",
      VERCEL_ENV: "preview",
      DIRA_BACKEND: "supabase",
      DIRA_PUBLISHING_DISABLED: "false",
      NEXT_PUBLIC_SUPABASE_URL: "",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "",
    },
    stdio: "ignore",
  });
  try {
    let response: Response | undefined;
    for (let i = 0; i < 80; i++) {
      try {
        response = await fetch(`${base}/api/auth/forgot-password`, {
          method: "POST",
          headers: { Origin: base, "Content-Type": "application/json" },
          body: JSON.stringify({ email: "doctor@example.com" }),
        });
        break;
      } catch {
        if (server.exitCode !== null) throw new Error("Production server exited during startup");
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    assert.ok(response, "Production server did not start");
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, "ACCOUNTS_DISABLED");
    assert.match(body.error, /temporarily disabled/);
  } finally {
    server.kill();
  }
});
