import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { canPublish, profileAreas, profileCompletion, validateAbout, validateList, validatePassword, validateRegistration, validateUsername } from "../app/lib/platform/validation.ts";
import { toDiraProfile } from "../app/lib/platform/to-profile.ts";
import type { ProfileAggregate } from "../app/lib/platform/types.ts";

const valid = { fullName: "Dr Asha Rao", email: "Asha@Example.com", username: "asha-rao", password: "correct-horse-9", terms: true };

describe("registration validation", () => {
  test("accepts a valid registration and normalises email", () => {
    const result = validateRegistration(valid);
    assert.ok(result.ok);
    if (result.ok) assert.equal(result.value.email, "asha@example.com");
  });
  test("requires terms, a strong password and a valid email", () => {
    const result = validateRegistration({ ...valid, terms: false, password: "short", email: "nope" });
    assert.ok(!result.ok);
    if (!result.ok) assert.deepEqual(Object.keys(result.errors).sort(), ["email", "password", "terms"]);
  });
  test("rejects passwords containing the username", () => {
    assert.ok(!validateRegistration({ ...valid, password: "asha-rao12345" }).ok);
  });
});

describe("username and password rules", () => {
  test("reserved, malformed and short usernames are rejected", () => {
    for (const bad of ["alex-morgan", "admin", "login", "ab", "Has Space", "-lead", "trail-", "a--b", "x".repeat(31)]) {
      assert.ok(validateUsername(bad), bad);
    }
    assert.equal(validateUsername("asha-rao"), null);
  });
  test("passwords need length, a letter and a number", () => {
    assert.ok(validatePassword("abcdefghij"));
    assert.ok(validatePassword("1234567890"));
    assert.equal(validatePassword("abcdefghi1"), null);
  });
});

describe("section validation", () => {
  test("rejects unsafe URLs and bad dates", () => {
    const result = validateList("presence", [{ platform: "Website", label: "x", url: "javascript:alert(1)" }]);
    assert.ok(!result.ok);
    const exp = validateList("experience", [{ title: "A", organization: "B", startDate: "2022-05", endDate: "2021-01" }]);
    assert.ok(!exp.ok);
  });
  test("drops end date for current roles and ignores unknown media", () => {
    const result = validateList("experience", [{ title: "A", organization: "B", startDate: "2022-05", endDate: "2023-01", current: true }]);
    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.value[0].endDate, "");
      assert.equal(result.value[0].employmentType, "Full-time");
    }
    assert.ok(!validateList("experience", [{ title: "A", organization: "B", employmentType: "invalid" }]).ok);
    assert.ok(!validateList("contributions", [{ title: "T", media: { file: "../../etc/passwd", mimeType: "image/png", size: 1 } }]).ok);
  });
  test("caps list length and trims interests", () => {
    assert.ok(!validateList("expertise", Array.from({ length: 41 }, () => ({ name: "x" }))).ok);
    const about = validateAbout({ biography: " hi ", interests: [" a ", "a", ""] });
    assert.ok(about.ok);
    if (about.ok) assert.deepEqual(about.value.interests, ["a"]);
  });
  test("validates and normalizes knowledge entries", () => {
    const result = validateList("knowledge", [{
      title: "  AI governance  ",
      description: "  A practical guide. ",
      relevantTopics: [" AI ", "governance", "AI", ""],
      url: "https://example.com/guide",
    }]);
    assert.ok(result.ok);
    if (result.ok) {
      assert.deepEqual(result.value[0], {
        id: undefined,
        title: "AI governance",
        description: "A practical guide.",
        relevantTopics: ["AI", "governance"],
        url: "https://example.com/guide",
      });
    }
  });
  test("requires a knowledge title and rejects unsafe URLs and excessive topics", () => {
    assert.ok(!validateList("knowledge", [{ title: "", url: "javascript:alert(1)" }]).ok);
    assert.ok(!validateList("knowledge", [{
      title: "Research",
      relevantTopics: Array.from({ length: 13 }, (_, i) => `topic-${i}`),
    }]).ok);
  });
  test("validates portfolio items and requires an image or supporting URL", () => {
    const external = validateList("portfolio", [{
      title: "  Research archive ",
      description: "Selected work.",
      url: "https://example.com/archive",
      category: "Research",
    }]);
    assert.ok(external.ok);
    if (external.ok) {
      assert.equal(external.value[0].title, "Research archive");
      assert.equal(external.value[0].url, "https://example.com/archive");
      assert.equal(external.value[0].category, "Research");
      assert.equal(external.value[0].media, null);
    }
    assert.ok(!validateList("portfolio", [{ title: "Missing reference" }]).ok);
    assert.ok(!validateList("portfolio", [{ title: "Unsafe URL", url: "javascript:alert(1)" }]).ok);
  });
});

describe("completion and mapping", () => {
  const empty: ProfileAggregate = {
    profile: { id: "p", ownerId: "o", username: "asha-rao", fullName: "Asha Rao", headline: "", biography: "", knownFor: "", interests: [], careerFocus: "", location: "", profileImage: null, coverImage: null, status: "draft", onboardingStep: 0, createdAt: "", updatedAt: "", publishedAt: null },
    expertise: [], experience: [], education: [], recognition: [], contributions: [], knowledge: [], portfolio: [], links: [],
  };
  test("a new profile cannot publish and is 0% complete", () => {
    assert.equal(canPublish(empty), false);
    assert.equal(profileCompletion(empty).percent, 0);
  });
  const noJourney = { published: 0, total: 0 };
  const coreFilled: ProfileAggregate = {
    ...empty,
    profile: { ...empty.profile, headline: "Cardiologist", location: "Pune", biography: "Bio.", profileImage: { file: "a.png" } as never },
    expertise: [{ name: "Cardiology" } as never],
  };
  test("empty optional sections do not block completion", () => {
    assert.equal(profileCompletion(coreFilled).percent, 100);
    const areas = profileAreas(coreFilled, noJourney);
    assert.equal(areas.length, 10);
    assert.ok(areas.filter((a) => a.core).every((a) => a.state === "complete"));
    assert.ok(areas.filter((a) => !a.core).every((a) => a.state === "empty"));
  });
  test("a fully completed profile has all ten areas complete", () => {
    const full = {
      ...coreFilled,
      experience: [{}], education: [{}], recognition: [{}], contributions: [{}], knowledge: [{}], links: [{}],
    } as unknown as ProfileAggregate;
    assert.ok(profileAreas(full, { published: 1, total: 1 }).every((a) => a.state === "complete"));
    assert.deepEqual(profileCompletion(full), { percent: 100, missing: [] });
  });
  test("a partial profile names what is missing and where to add it", () => {
    const partial = { ...coreFilled, profile: { ...coreFilled.profile, biography: "", profileImage: null } };
    const [identity, story] = profileAreas(partial, noJourney);
    assert.equal(profileCompletion(partial).percent, 65);
    assert.deepEqual([identity.state, identity.summary], ["partial", "Add your profile photograph."]);
    assert.deepEqual([story.state, story.actions], ["partial", ["about"]]);
  });
  test("known-for text satisfies expertise, and only public Journey updates count", () => {
    const knownFor = { ...coreFilled, expertise: [], profile: { ...coreFilled.profile, knownFor: "Preventive care" } };
    assert.equal(profileCompletion(knownFor).percent, 100);
    const journey = (published: number, total: number) => profileAreas(knownFor, { published, total }).find((a) => a.id === "journey")!;
    assert.equal(journey(0, 2).state, "empty");
    assert.match(journey(0, 2).summary, /not public yet/);
    assert.equal(journey(1, 2).state, "complete");
  });
  test("percentage, missing list and workspace areas agree for every core combination", () => {
    const fields = ["fullName", "location", "profileImage", "headline", "biography", "knownFor"] as const;
    for (let mask = 0; mask < 1 << fields.length; mask++) {
      const profile = { ...empty.profile } as Record<string, unknown>;
      fields.forEach((field, i) => { profile[field] = mask & (1 << i) ? "x" : field === "profileImage" ? null : ""; });
      const agg = { ...empty, profile } as unknown as ProfileAggregate;
      const { percent, missing } = profileCompletion(agg);
      const core = profileAreas(agg, noJourney).filter((a) => a.core);
      assert.equal(percent === 100, core.every((a) => a.state === "complete"), `mask ${mask}`);
      assert.equal(missing.includes("Expertise"), core[2].state !== "complete", `mask ${mask}`);
    }
  });
  test("maps an empty profile without sections that would crash renderers", () => {
    const mapped = toDiraProfile({ ...empty, profile: { ...empty.profile, headline: "Cardiologist" } });
    assert.equal(mapped.identity.initials, "AR");
    assert.equal(mapped.publicMoments.length + mapped.knowledge.length + mapped.media.length, 0);
    assert.equal(mapped.evidence.length, 0);
  });
  test("maps profile knowledge to the public knowledge shape", () => {
    const mapped = toDiraProfile({
      ...empty,
      knowledge: [{
        id: "knowledge-1",
        profileId: "p",
        sortOrder: 0,
        title: "AI governance",
        description: "A practical guide.",
        relevantTopics: ["AI", "governance"],
        url: "https://example.com/guide",
      }],
    });
    assert.deepEqual(mapped.knowledge[0], {
      id: "knowledge-1",
      title: "AI governance",
      format: "Knowledge",
      venue: "",
      date: "",
      summary: "A practical guide.",
      link: "https://example.com/guide",
      relevantTopics: ["AI", "governance"],
    });
  });
  test("maps portfolio entries and profile media URLs to the public shape", () => {
    const mapped = toDiraProfile({
      ...empty,
      portfolio: [{
        id: "portfolio-1",
        profileId: "p",
        sortOrder: 0,
        title: "Community clinic",
        description: "A public health initiative.",
        media: { file: "12345678-1234-1234-1234-123456789012.png", mimeType: "image/png", size: 128 },
        url: "https://example.com/clinic",
        category: "Healthcare",
      }],
    });
    assert.deepEqual(mapped.portfolio[0], {
      id: "portfolio-1",
      title: "Community clinic",
      description: "A public health initiative.",
      category: "Healthcare",
      image: "/api/media/profile/p/12345678-1234-1234-1234-123456789012.png",
      url: "https://example.com/clinic",
    });
  });
});
