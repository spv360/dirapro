import assert from "node:assert/strict";
import { test } from "node:test";
import { profileMetadata, publicProfileUrl, shareTargets, siteOrigin } from "../app/lib/share.ts";

test("canonical origin follows the deployment, not the request", () => {
  assert.equal(siteOrigin({ NODE_ENV: "production" }), "https://www.dira.world");
  assert.equal(siteOrigin({ VERCEL_ENV: "production", VERCEL_URL: "x.vercel.app" }), "https://www.dira.world");
  assert.equal(siteOrigin({ VERCEL_ENV: "preview", VERCEL_URL: "x.vercel.app" }), "https://x.vercel.app");
  assert.equal(siteOrigin({ NODE_ENV: "development", PORT: "3090" }), "http://localhost:3090");
});

test("share links encode the URL and text for every platform", () => {
  const url = "https://www.dira.world/profile/ana";
  const name = "Ana & Co #1?";
  const headline = "R+D = 100% café";
  const title = `${name} — ${headline}`;
  const links = Object.fromEntries(shareTargets({ url, name, headline }).map((t) => [t.label, new URL(t.href)]));

  assert.deepEqual(Object.keys(links), ["WhatsApp", "LinkedIn", "Facebook", "X", "Telegram", "Email"]);
  assert.equal(links.WhatsApp!.searchParams.get("text"), `${title} ${url}`);
  assert.equal(links.LinkedIn!.searchParams.get("url"), url);
  assert.equal(links.Facebook!.searchParams.get("u"), url);
  assert.equal(links.X!.searchParams.get("url"), url);
  assert.equal(links.X!.searchParams.get("text"), title);
  assert.equal(links.Telegram!.searchParams.get("url"), url);
  assert.equal(links.Telegram!.searchParams.get("text"), title);
  // Mail clients do not decode "+" as a space.
  assert.ok(!links.Email!.search.includes("+"));
  assert.equal(links.Email!.searchParams.get("subject"), title);
  assert.equal(links.Email!.searchParams.get("body"), `${title}\n\n${url}`);

  assert.equal(shareTargets({ url, name: "Ana", headline: "" })[3]!.href.includes("text=Ana&"), true);
});

test("metadata uses the introduction and image, with safe fallbacks", () => {
  const origin = "https://www.dira.world";
  const identity = { name: "Ana", headline: "Surgeon", knownFor: "", shortSummary: `${"word ".repeat(80)}end` };

  const plain = profileMetadata("ana", identity, origin);
  assert.ok(plain.description!.length <= 200 && plain.description!.endsWith("word…"));
  assert.equal(plain.alternates!.canonical, publicProfileUrl("ana", origin));
  assert.match(JSON.stringify(plain.openGraph!.images), /dira\.world\/og-profile/);

  const rich = profileMetadata("ana", { ...identity, knownFor: "Keyhole surgery", image: "/api/media/profile/p/f.png" }, origin);
  assert.equal(rich.description, "Keyhole surgery");
  assert.match(JSON.stringify(rich.twitter), /"card":"summary".*dira\.world\/api\/media\/profile\/p\/f\.png/);

  const empty = profileMetadata("ana", { ...identity, headline: "", shortSummary: "" }, origin);
  assert.equal(empty.description, "Ana's professional identity on DiraPro.");
});
