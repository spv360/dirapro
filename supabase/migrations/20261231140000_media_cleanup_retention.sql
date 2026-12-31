-- Coordinates unused-media cleanup with saves so a claimed file can never be referenced again.
-- Grace periods: 30 days without a reference and 7 days since upload.

-- No foreign key on profile_id: deleting an account must not be blocked, and its media is never claimed.
create table public.media_retention (
  path text primary key,
  profile_id uuid not null,
  unreferenced_since timestamptz not null,
  last_referenced_at timestamptz,
  claimed_at timestamptz
);
create index media_retention_profile_idx on public.media_retention(profile_id);
alter table public.media_retention enable row level security;
revoke all on public.media_retention from public, anon, authenticated;

-- Held until the surrounding transaction commits or rolls back.
create function public.lock_profile_media(p_profile_id uuid)
returns void
language sql
set search_path = ''
as $$
  select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('dira-media:' || p_profile_id::text, 0));
$$;

create function public.guard_media_reference()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  column_name text;
  new_path text;
  claimed timestamptz;
begin
  foreach column_name in array tg_argv loop
    new_path := pg_catalog.to_jsonb(new) ->> column_name;
    if new_path is null then
      continue;
    end if;
    if tg_op = 'UPDATE' then
      if new_path is not distinct from pg_catalog.to_jsonb(old) ->> column_name then
        continue;
      end if;
    end if;
    -- Constraints run after this trigger, so leave malformed paths for them to reject.
    if new_path !~ '^(profile|journey)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/' then
      continue;
    end if;
    perform public.lock_profile_media(pg_catalog.split_part(new_path, '/', 2)::uuid);
    -- Deleting first also makes a stale snapshot fail with a serialization error.
    claimed := null;
    delete from public.media_retention where path = new_path returning claimed_at into claimed;
    if claimed is not null then
      raise exception 'Image not found.' using errcode = 'DM001';
    end if;
  end loop;
  return new;
end;
$$;

create function public.record_media_dereference()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  column_name text;
  old_path text;
begin
  foreach column_name in array tg_argv loop
    old_path := pg_catalog.to_jsonb(old) ->> column_name;
    if old_path is null then
      continue;
    end if;
    if tg_op = 'UPDATE' then
      if old_path is not distinct from pg_catalog.to_jsonb(new) ->> column_name then
        continue;
      end if;
    end if;
    perform public.lock_profile_media(pg_catalog.split_part(old_path, '/', 2)::uuid);
    insert into public.media_retention (path, profile_id, unreferenced_since, last_referenced_at)
    values (old_path, pg_catalog.split_part(old_path, '/', 2)::uuid,
            pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp())
    on conflict (path) do update
      set unreferenced_since = excluded.unreferenced_since,
          last_referenced_at = excluded.last_referenced_at
      where media_retention.claimed_at is null;
  end loop;
  return null;
end;
$$;

create trigger profiles_media_guard
before insert or update of profile_image_path, cover_image_path on public.profiles
for each row execute function public.guard_media_reference('profile_image_path', 'cover_image_path');
create trigger profiles_media_dereference
after delete or update of profile_image_path, cover_image_path on public.profiles
for each row execute function public.record_media_dereference('profile_image_path', 'cover_image_path');
create trigger contributions_media_guard
before insert or update of media_path on public.contributions
for each row execute function public.guard_media_reference('media_path');
create trigger contributions_media_dereference
after delete or update of media_path on public.contributions
for each row execute function public.record_media_dereference('media_path');
create trigger portfolio_media_guard
before insert or update of media_path on public.portfolio
for each row execute function public.guard_media_reference('media_path');
create trigger portfolio_media_dereference
after delete or update of media_path on public.portfolio
for each row execute function public.record_media_dereference('media_path');
create trigger journey_media_media_guard
before insert or update of storage_path on public.journey_media
for each row execute function public.guard_media_reference('storage_path');
create trigger journey_media_media_dereference
after delete or update of storage_path on public.journey_media
for each row execute function public.record_media_dereference('storage_path');

-- Every column that points into the media bucket. A new one needs a line here and both triggers above.
create function public.referenced_media_paths(p_profile_id uuid)
returns setof text
language sql
stable
set search_path = ''
as $$
  select profile_image_path from public.profiles where id = p_profile_id and profile_image_path is not null
  union select cover_image_path from public.profiles where id = p_profile_id and cover_image_path is not null
  union select media_path from public.contributions where profile_id = p_profile_id and media_path is not null
  union select media_path from public.portfolio where profile_id = p_profile_id and media_path is not null
  union select storage_path from public.journey_media where profile_id = p_profile_id;
$$;

-- The signed-in owner's stored media with upload date and, for recognised upload names, its scope.
create function public.owned_media_objects(p_profile_id uuid)
returns table (path text, uploaded_at timestamptz, recognized boolean)
language sql
stable
set search_path = ''
as $$
  select o.name,
         greatest(o.created_at, o.updated_at),
         o.name ~ ('^(profile/' || p_profile_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)'
                   || '|journey/' || p_profile_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|mp4|webm))$')
    from storage.objects o
   where o.bucket_id = 'dira-media'
     and (o.name like 'profile/' || p_profile_id::text || '/%'
          or o.name like 'journey/' || p_profile_id::text || '/%');
$$;

-- Read-only dry run. Takes no arguments so a caller can only ever see their own media.
create function public.media_cleanup_report()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  target uuid;
  report jsonb;
begin
  select id into target from public.profiles where owner_id = caller;
  if target is null then
    raise exception 'Profile not found or not owned by the current user.' using errcode = '42501';
  end if;

  with files as (
    select o.path, o.uploaded_at, o.recognized, r.last_referenced_at, r.unreferenced_since, r.claimed_at,
           o.path in (select public.referenced_media_paths(target)) as referenced,
           -- Null when the grace clock has not started or the upload date is unknown.
           case when r.unreferenced_since is not null and o.uploaded_at is not null
             then greatest(r.unreferenced_since + interval '30 days', o.uploaded_at + interval '7 days')
           end as eligible_at
      from public.owned_media_objects(target) o
      left join public.media_retention r on r.path = o.path
  ), classified as (
    select *, case
        when referenced then 'referenced'
        when not recognized then 'unrecognized'
        when claimed_at is not null then 'claimed'
        when unreferenced_since is null then 'untracked'
        when eligible_at <= pg_catalog.statement_timestamp() then 'eligible'
        else 'waiting'
      end as status
      from files
  )
  select pg_catalog.jsonb_build_object(
    'ownerId', caller,
    'profileId', target,
    'files', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'path', path,
      'ownerId', caller,
      'uploadedAt', uploaded_at,
      'lastReferencedAt', case when referenced then null else last_referenced_at end,
      'status', status,
      'eligible', status in ('eligible', 'claimed'),
      'eligibleAt', case when status in ('waiting', 'eligible', 'claimed') then eligible_at end
    ) order by path), '[]'::jsonb)
  ) into report from classified;
  return report;
end;
$$;

-- Claims one owner's eligible files. A claim is permanent; only claimed files may be deleted.
-- Executable only by the trusted server (service_role), which must pass the owner from a verified session.
create function public.claim_unused_media(p_owner_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  target uuid;
  claimed_paths jsonb;
begin
  -- Each statement after the lock must see saves committed while this call waited for it.
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Media can only be claimed at read committed isolation.' using errcode = '25001';
  end if;
  select id into target from public.profiles where owner_id = p_owner_id;
  if target is null then
    raise exception 'Profile not found or not owned by the current user.' using errcode = '42501';
  end if;
  perform public.lock_profile_media(target);

  -- Files never seen referenced start their grace period now.
  insert into public.media_retention (path, profile_id, unreferenced_since)
  select o.path, target, pg_catalog.clock_timestamp()
    from public.owned_media_objects(target) o
   where o.recognized and o.path not in (select public.referenced_media_paths(target))
  on conflict (path) do nothing;

  update public.media_retention r
     set claimed_at = pg_catalog.clock_timestamp()
    from public.owned_media_objects(target) o
   where r.path = o.path and r.profile_id = target and r.claimed_at is null
     and o.recognized
     and r.unreferenced_since <= pg_catalog.statement_timestamp() - interval '30 days'
     and o.uploaded_at <= pg_catalog.statement_timestamp() - interval '7 days'
     and o.path not in (select public.referenced_media_paths(target));

  -- Includes earlier claims whose storage deletion did not happen.
  select coalesce(pg_catalog.jsonb_agg(r.path order by r.path), '[]'::jsonb) into claimed_paths
    from public.media_retention r
    join public.owned_media_objects(target) o on o.path = r.path
   where r.profile_id = target and r.claimed_at is not null
     and r.path not in (select public.referenced_media_paths(target));

  return pg_catalog.jsonb_build_object('profileId', target, 'paths', claimed_paths);
end;
$$;

revoke all on function public.lock_profile_media(uuid) from public, anon, authenticated;
revoke all on function public.guard_media_reference() from public, anon, authenticated;
revoke all on function public.record_media_dereference() from public, anon, authenticated;
revoke all on function public.referenced_media_paths(uuid) from public, anon, authenticated;
revoke all on function public.owned_media_objects(uuid) from public, anon, authenticated;
revoke all on function public.media_cleanup_report() from public, anon, authenticated;
revoke all on function public.claim_unused_media(uuid) from public, anon, authenticated;
grant execute on function public.media_cleanup_report() to authenticated;
grant execute on function public.claim_unused_media(uuid) to service_role;
