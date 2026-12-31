\set ON_ERROR_STOP on
-- Run only against a disposable migrated database with the Supabase auth/storage schema.
begin;
insert into auth.users values
('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '{"username":"alice-test","full_name":"Alice"}'),
('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '{"username":"bob-test","full_name":"Bob"}');
select id as alice from public.profiles where username = 'alice-test' \gset
select id as bob from public.profiles where username = 'bob-test' \gset
set test.alice = :'alice';
set test.bob = :'bob';

create function pg_temp.media(p_owner text, p_digit text, p_scope text default 'profile') returns text language sql as $$
  select p_scope || '/' || current_setting('test.' || p_owner) || '/' || repeat(p_digit, 8) || '-'
    || repeat(p_digit, 4) || '-4' || repeat(p_digit, 3) || '-8' || repeat(p_digit, 3) || '-' || repeat(p_digit, 12) || '.png'
$$;
create function pg_temp.status(p_path text) returns text language sql as $$
  select item ->> 'status' from jsonb_array_elements(public.media_cleanup_report() -> 'files') item
   where item ->> 'path' = p_path
$$;
create function pg_temp.claimed() returns jsonb language sql as $$
  select public.claim_unused_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') -> 'paths'
$$;

-- 1: referenced, 2: old orphan, 3: fresh upload, 4: Bob's orphan.
insert into storage.objects (bucket_id, name, created_at, updated_at)
select 'dira-media', path, at, at from (values
  (pg_temp.media('alice', '1'), now() - interval '90 days'),
  (pg_temp.media('alice', '2'), now() - interval '90 days'),
  (pg_temp.media('alice', '3'), now()),
  (pg_temp.media('bob', '4'), now() - interval '90 days')) as files(path, at);
update public.profiles set profile_image_path = pg_temp.media('alice', '1') where id = :'alice';

-- Only the trusted server role can claim; API users cannot touch the retention table or helpers.
do $$ begin
  if has_function_privilege('authenticated', 'public.claim_unused_media(uuid)', 'execute')
     or has_function_privilege('anon', 'public.claim_unused_media(uuid)', 'execute')
     or not has_function_privilege('service_role', 'public.claim_unused_media(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.media_cleanup_report()', 'execute')
     or has_function_privilege('anon', 'public.media_cleanup_report()', 'execute')
     or has_function_privilege('authenticated', 'public.referenced_media_paths(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.owned_media_objects(uuid)', 'execute')
     or has_table_privilege('authenticated', 'public.media_retention', 'select, insert, update, delete')
  then raise exception 'Cleanup privileges are too broad'; end if;
end $$;

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $$
declare report jsonb := public.media_cleanup_report(); entry jsonb;
begin
  if jsonb_array_length(report -> 'files') <> 3 or report ->> 'ownerId' <> 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  then raise exception 'Report is not scoped to the owner: %', report; end if;
  if pg_temp.status(pg_temp.media('alice', '1')) <> 'referenced'
     or pg_temp.status(pg_temp.media('alice', '2')) <> 'untracked'
  then raise exception 'Wrong initial status: %', report; end if;
  select item into entry from jsonb_array_elements(report -> 'files') item where item ->> 'path' = pg_temp.media('alice', '2');
  if not (entry ?& array['ownerId', 'uploadedAt', 'lastReferencedAt', 'eligible', 'eligibleAt'])
     or (entry ->> 'eligible')::boolean
  then raise exception 'Incomplete report entry: %', entry; end if;
end $$;
reset role;
do $$ begin
  if exists (select 1 from public.media_retention) then raise exception 'Dry run wrote data'; end if;
end $$;

-- A signed-in user cannot claim, their own files or anyone else's, even when eligible.
insert into public.media_retention values
  (pg_temp.media('alice', '2'), :'alice', now() - interval '31 days', null, null);
set role authenticated;
do $$
declare target uuid;
begin
  foreach target in array array['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']::uuid[] loop
    begin
      perform public.claim_unused_media(target);
      raise exception 'A signed-in user claimed media';
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;
set role anon;
do $$ begin
  begin
    perform public.claim_unused_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    raise exception 'An anonymous user claimed media';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
do $$ begin
  if exists (select 1 from public.media_retention where claimed_at is not null)
  then raise exception 'Denied claim left data'; end if;
end $$;

-- The server role has no user session, and claims only the named owner's eligible files.
set role service_role;
set request.jwt.claim.sub = '';
select public.claim_unused_media('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') -> 'paths' as server_claim \gset
reset role;
set test.server_claim = :'server_claim';
do $$ begin
  if current_setting('test.server_claim')::jsonb <> jsonb_build_array(pg_temp.media('alice', '2'))
  then raise exception 'Server claim failed: %', current_setting('test.server_claim'); end if;
end $$;
delete from public.media_retention;
set request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

-- First claim only starts the clock, even for old files.
do $$ begin
  if pg_temp.claimed() <> '[]'::jsonb then raise exception 'Claimed without a grace period'; end if;
  if pg_temp.status(pg_temp.media('alice', '2')) <> 'waiting' then raise exception 'Clock not started'; end if;
end $$;

-- Replacement records the last reference and restarts the grace period.
update public.profiles set profile_image_path = pg_temp.media('alice', '3') where id = :'alice';
do $$ begin
  if not exists (select 1 from public.media_retention where path = pg_temp.media('alice', '1') and last_referenced_at is not null)
  then raise exception 'Replacement not recorded'; end if;
  if pg_temp.claimed() <> '[]'::jsonb then raise exception 'Claimed a just-replaced image'; end if;
end $$;
update public.media_retention set unreferenced_since = now() - interval '29 days';
do $$ begin
  if pg_temp.claimed() <> '[]'::jsonb then raise exception 'Claimed before 30 days'; end if;
end $$;
-- Restoring the reference inside the grace period cancels it.
update public.profiles set profile_image_path = pg_temp.media('alice', '1') where id = :'alice';
update public.media_retention set unreferenced_since = now() - interval '31 days';
-- An old clock does not override a recent upload; image 3 was replaced just now, so backdate it too.
do $$ begin
  if pg_temp.claimed() <> jsonb_build_array(pg_temp.media('alice', '2'))
  then raise exception 'Unexpected claim: %', pg_temp.claimed(); end if;
  if pg_temp.status(pg_temp.media('alice', '2')) <> 'claimed'
     or pg_temp.status(pg_temp.media('alice', '1')) <> 'referenced'
  then raise exception 'Wrong status after claim'; end if;
  if exists (select 1 from public.media_retention where profile_id = current_setting('test.bob')::uuid)
  then raise exception 'Touched another user'; end if;
end $$;

-- A claimed file can never be referenced again, through any of the five fields.
do $$
declare statement text;
begin
  foreach statement in array array[
    'update public.profiles set profile_image_path = %L where id = %L',
    'update public.profiles set cover_image_path = %L where id = %L',
    'insert into public.contributions (media_path, profile_id, title) values (%L, %L, ''x'')',
    'insert into public.portfolio (media_path, profile_id, title) values (%L, %L, ''x'')'
  ] loop
    begin
      execute format(statement, pg_temp.media('alice', '2'), current_setting('test.alice'));
      raise exception 'Referenced a claimed file: %', statement;
    exception when sqlstate 'DM001' then null;
    end;
  end loop;
end $$;
select pg_temp.media('alice', '5', 'journey') as video \gset
insert into storage.objects (bucket_id, name, metadata, created_at, updated_at)
values ('dira-media', :'video', '{"mimetype":"image/png","size":8}', now() - interval '90 days', now() - interval '90 days');
select pg_temp.claimed();
update public.media_retention set unreferenced_since = now() - interval '31 days' where path = :'video';
select pg_temp.claimed();
set role authenticated;
do $$ begin
  begin
    perform public.save_journey_item(current_setting('test.alice')::uuid, null, jsonb_build_object(
      'type', 'Insight', 'title', 'Late', 'description', '', 'date', '2026-01-01', 'organization', '', 'externalUrl', '',
      'tags', '[]'::jsonb, 'visibility', 'public', 'status', 'draft', 'featured', false, 'currentMoment', false,
      'media', jsonb_build_object('file', split_part(pg_temp.media('alice', '5', 'journey'), '/', 3),
                                  'kind', 'image', 'mimeType', 'image/png', 'size', 8)));
    raise exception 'Journey referenced a claimed file';
  exception when sqlstate 'DM001' then null;
  end;
  if exists (select 1 from public.journey_items) then raise exception 'Rejected save left an item'; end if;
end $$;
reset role;

-- Removing a Journey item records its media, including through the cascade.
select pg_temp.media('alice', '6', 'journey') as kept \gset
insert into storage.objects (bucket_id, name, metadata) values ('dira-media', :'kept', '{"mimetype":"image/png","size":8}');
set role authenticated;
select public.save_journey_item(:'alice', null, jsonb_build_object(
  'type', 'Insight', 'title', 'Kept', 'description', '', 'date', '2026-01-01', 'organization', '', 'externalUrl', '',
  'tags', '[]'::jsonb, 'visibility', 'public', 'status', 'draft', 'featured', false, 'currentMoment', false,
  'media', jsonb_build_object('file', split_part(:'kept', '/', 3), 'kind', 'image', 'mimeType', 'image/png', 'size', 8))) as item \gset
delete from public.journey_items where id = :'item';
reset role;
do $$ begin
  if not exists (select 1 from public.media_retention where path = pg_temp.media('alice', '6', 'journey') and last_referenced_at is not null)
  then raise exception 'Journey deletion not recorded'; end if;
end $$;

-- Deleting an account is not blocked, and its files are never claimed by anyone else.
update public.profiles set profile_image_path = pg_temp.media('bob', '4') where id = :'bob';
delete from auth.users where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
update public.media_retention set unreferenced_since = now() - interval '31 days'
 where profile_id = :'bob';
do $$ begin
  if pg_temp.claimed()::text like '%' || current_setting('test.bob') || '%'
     or exists (select 1 from public.media_retention where profile_id = current_setting('test.bob')::uuid and claimed_at is not null)
  then raise exception 'Deleted-account media was claimed'; end if;
end $$;
set request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $$ begin
  begin
    perform public.claim_unused_media('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    raise exception 'Deleted account could claim';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
