// Run against a production build: node --test tests/profile.public.integration.test.ts
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

type Locator = {
  click(): Promise<void>;
  focus(): Promise<void>;
  count(): Promise<number>;
  waitFor(options: { state: "detached" }): Promise<void>;
};
type Page = {
  goto(url: string): Promise<unknown>;
  locator(selector: string): Locator;
  keyboard: { press(key: string): Promise<void> };
  evaluate<T>(callback: () => T): Promise<T>;
  close(): Promise<void>;
};
type Browser = {
  newPage(options: { viewport: { width: number; height: number }; reducedMotion: "reduce" }): Promise<Page>;
  close(): Promise<void>;
};

const { chromium }: { chromium: { launch(options: { headless: boolean }): Promise<Browser> } } =
  createRequire(import.meta.url)("playwright");

let app: ChildProcess;
let browser: Browser;
let dir: string;
let base: string;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "dira-profile-qa-"));
  const long = "InterdisciplinaryProfessionalOrganization".repeat(3);
  const profile = {
    id: "11111111-1111-4111-8111-111111111111",
    ownerId: "owner",
    username: "qa-long",
    fullName: "Professional Name",
    headline: `Principal ${long}`,
    biography: "",
    knownFor: "",
    location: "",
    profileImage: null,
    coverImage: null,
    status: "published",
  };
  const sections = {
    expertise: [], experience: [], recognition: [], contributions: [],
    knowledge: [], portfolio: [], links: [],
  };
  await writeFile(path.join(dir, "platform.json"), JSON.stringify({
    users: [],
    sessions: [],
    profiles: [
      {
        profile,
        ...sections,
        education: [{
          id: "education",
          institution: long,
          qualification: long,
          fieldOfStudy: "",
          startDate: "2000",
          endDate: "2008",
          description: long,
        }],
      },
      {
        profile: { ...profile, id: "22222222-2222-4222-8222-222222222222", username: "qa-sparse" },
        ...sections,
        education: [],
      },
    ],
  }));
  const socket = createServer();
  await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a test port");
  const port = address.port;
  await new Promise<void>((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  base = `http://127.0.0.1:${port}`;
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: { ...process.env, DIRA_BACKEND: "local", DIRA_DATA_DIR: dir, DIRA_PUBLISHING_DISABLED: "true" },
    stdio: "ignore",
  });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      if ((await fetch(`${base}/profile/qa-sparse`)).ok) {
        ready = true;
        break;
      }
    } catch {
      // The server may not yet be listening.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error("Profile test server did not start");
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (app && app.exitCode === null && app.signalCode === null) {
    const exited = new Promise<void>((resolve) => app.once("exit", () => resolve()));
    app.kill();
    await exited;
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("Escape closes sharing from the trigger and from inside the panel", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.goto(`${base}/profile/qa-sparse`);
    const trigger = page.locator(".profile-share-trigger");
    const panel = page.locator(".profile-share-panel");
    await trigger.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("profile-share-trigger")), true);
    await trigger.click();
    await page.locator(".profile-share-link input").focus();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
  } finally {
    await page.close();
  }
});

test("sparse profiles do not offer links to missing sections", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.goto(`${base}/profile/qa-sparse`);
    assert.equal(await page.locator(".profile-hero a[href='#biography']").count(), 0);
    assert.equal(await page.locator(".profile-hero a[href='#public-presence']").count(), 0);
  } finally {
    await page.close();
  }
});

test("long headlines and education fields stay inside their sections", async () => {
  for (const width of [390, 430, 768, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    try {
      await page.goto(`${base}/profile/qa-long`);
      const failures = await page.evaluate(() => {
        const selectors = [".profile-hero h2", "#education h3", "#education .appointment-organization", "#education .appointment-summary"];
        return selectors.filter((selector) => {
          const element = document.querySelector<HTMLElement>(selector);
          if (!element) return true;
          const section = element.closest("section")!.getBoundingClientRect();
          const bounds = element.getBoundingClientRect();
          return element.scrollWidth > element.clientWidth + 1 || bounds.right > section.right + 1;
        });
      });
      assert.deepEqual(failures, [], `${width}px`);
    } finally {
      await page.close();
    }
  }
});
