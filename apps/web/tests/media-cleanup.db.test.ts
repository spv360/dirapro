// Database tests for media cleanup. Needs psql and a DISPOSABLE PostgreSQL server:
//   DIRA_TEST_DATABASE_URL=postgresql://postgres@host:port/postgres npm run test:db
// Each run creates and drops its own database.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readdirSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";

const server = process.env.DIRA_TEST_DATABASE_URL;
const root = new URL("../../../supabase/", import.meta.url).pathname;
const database = `dira_cleanup_${process.pid}`;
const url = () => Object.assign(new URL(server!), { pathname: `/${database}` }).toString();
const psql = (target: string, ...args: string[]) =>
  execFileSync("psql", [target, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const sql = (statement: string) => psql(url(), "-c", statement);

const user = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** A separate backend, so two transactions can be interleaved deliberately. */
class Session {
  process: ChildProcessWithoutNullStreams;
  output = "";
  marker = 0;
  name: string;
  constructor(name: string) {
    this.name = name;
    this.process = spawn("psql", [url(), "-X", "-q", "-At"]);
    this.process.stdout.on("data", (chunk) => { this.output += chunk; });
    this.process.stderr.on("data", (chunk) => { this.output += chunk; });
    this.process.stdin.write(`set application_name = '${name}';\nset request.jwt.claim.sub = '${user}';\n`);
  }
  /** Resolves with the output once the statement finishes. */
  run(statement: string): Promise<string> {
    const done = `done-${++this.marker}`;
    this.output = "";
    this.process.stdin.write(`${statement};\n\\echo ${done}\n`);
    return this.until(() => this.output.includes(done)).then(() => this.output.replace(done, "").trim());
  }
  async until(condition: () => boolean) {
    for (let attempt = 0; attempt < 500; attempt++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Timed out in ${this.name}: ${this.output}`);
  }
  isWaitingForLock() {
    return sql(`select count(*) from pg_stat_activity where application_name = '${this.name}' and wait_event_type = 'Lock'`) === "1";
  }
  close() { this.process.kill(); }
}

describe("media cleanup database coordination", { skip: !server && "DIRA_TEST_DATABASE_URL is not set" }, () => {
  let profile = "";
  let image = "";
  const sessions: Session[] = [];
  const open = (name: string) => {
    const session = new Session(name);
    // Claiming sessions run as the trusted server role, as the application does.
    if (name === "cleanup") session.process.stdin.write("set role service_role;\n");
    sessions.push(session);
    return session;
  };
  const claim = `select public.claim_unused_media('${user}') -> 'paths'`;
  const attach = () => `update public.profiles set profile_image_path = '${image}' where id = '${profile}'`;
  const state = () => sql(`select coalesce((select case when claimed_at is null then 'unclaimed' else 'claimed' end
    from public.media_retention where path = '${image}'), 'none')
    || ' ' || coalesce((select profile_image_path from public.profiles where id = '${profile}'), 'unreferenced')`);

  before(() => {
    psql(server!, "-c", `create database ${database}`);
    psql(url(), "-f", `${root}tests/supabase_stub.sql`);
    for (const file of readdirSync(`${root}migrations`).sort()) psql(url(), "-f", `${root}migrations/${file}`);
  });
  after(() => {
    sessions.forEach((session) => session.close());
    psql(server!, "-c", `drop database if exists ${database} with (force)`);
  });
  // Each case starts with one unreferenced image that is past both grace periods.
  beforeEach(() => {
    sessions.splice(0).forEach((session) => session.close());
    sql(`delete from auth.users; delete from storage.objects; delete from public.media_retention`);
    sql(`insert into auth.users values ('${user}', '{"username":"alice-test","full_name":"Alice"}')`);
    profile = sql("select id from public.profiles");
    image = `profile/${profile}/11111111-1111-4111-8111-111111111111.png`;
    sql(`insert into storage.objects (bucket_id, name, created_at, updated_at)
      values ('dira-media', '${image}', now() - interval '90 days', now() - interval '90 days')`);
    sql(`insert into public.media_retention values ('${image}', '${profile}', now() - interval '31 days', null, null)`);
  });

  test("access, eligibility and reference rules", () => {
    sql("delete from auth.users; delete from storage.objects; delete from public.media_retention");
    psql(url(), "-f", `${root}tests/media_cleanup.sql`);
    psql(url(), "-f", `${root}tests/content_media_rls.sql`);
  });

  test("a save that is in progress when cleanup claims keeps its file", async () => {
    const save = open("save");
    const cleanup = open("cleanup");
    await save.run(`begin; ${attach()}`);
    const claiming = cleanup.run(claim);
    await cleanup.until(() => cleanup.isWaitingForLock());
    await save.run("commit");
    assert.equal(await claiming, "[]");
    assert.equal(state(), `none ${image}`);
  });

  test("a save that arrives while cleanup is claiming is rejected", async () => {
    const cleanup = open("cleanup");
    const save = open("save");
    assert.match(await cleanup.run(`begin; ${claim}`), /11111111/);
    const saving = save.run(attach());
    await save.until(() => save.isWaitingForLock());
    await cleanup.run("commit");
    assert.match(await saving, /Image not found/);
    assert.equal(state(), "claimed unreferenced");
  });

  test("a rolled back claim releases its lock and claims nothing", async () => {
    const cleanup = open("cleanup");
    const save = open("save");
    await cleanup.run(`begin; ${claim}`);
    const saving = save.run(attach());
    await save.until(() => save.isWaitingForLock());
    await cleanup.run("rollback");
    assert.equal(await saving, "");
    assert.equal(state(), `none ${image}`);
  });

  test("a failed claim transaction or dropped connection leaves nothing claimed or locked", async () => {
    const cleanup = open("cleanup");
    await cleanup.run(`begin; ${claim}; select 1 / 0`);
    assert.equal(state(), "unclaimed unreferenced");
    await cleanup.run("rollback");
    await cleanup.run(`begin; ${claim}`);
    cleanup.close();
    const save = open("save");
    assert.equal(await save.run(attach()), "");
    assert.equal(state(), `none ${image}`);
  });

  test("a failed save releases its lock and leaves the file claimable", async () => {
    const save = open("save");
    const cleanup = open("cleanup");
    await save.run(`begin; ${attach()}`);
    const claiming = cleanup.run(claim);
    await cleanup.until(() => cleanup.isWaitingForLock());
    await save.run("select 1 / 0");
    await save.run("rollback");
    assert.match(await claiming, /11111111/);
    assert.equal(state(), "claimed unreferenced");
  });

  test("a save using an older snapshot cannot reference a claimed file", async () => {
    const save = open("save");
    await save.run("begin isolation level repeatable read; select count(*) from public.media_retention");
    sql(`set request.jwt.claim.sub = '${user}'; ${claim}`);
    assert.match(await save.run(attach()), /could not serialize/);
    await save.run("rollback");
    assert.equal(state(), "claimed unreferenced");
  });

  test("claims are refused above read committed isolation", async () => {
    const cleanup = open("cleanup");
    assert.match(await cleanup.run(`begin isolation level repeatable read; ${claim}`), /read committed/);
  });
});
