\set ON_ERROR_STOP on
-- Run only against a disposable migrated database with the Supabase auth/storage schema.
begin;
insert into auth.users values
('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '{"username":"alice-test","full_name":"Alice"}'),
('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '{"username":"bob-test","full_name":"Bob"}');
select id as alice_profile from public.profiles where username = 'alice-test' \gset
select id as bob_profile from public.profiles where username = 'bob-test' \gset
set test.alice_profile = :'alice_profile';
set test.journey_id = '';
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select public.replace_profile_section(:'alice_profile', 'experience', '[{"organization":"Hospital","title":"Doctor","employment_type":"Full-time","location":"","start_date":"","end_date":"","is_current":true,"description":""}]');
select public.replace_profile_section(:'alice_profile', 'education', '[{"institution":"University","qualification":"","field_of_study":"","start_date":"","end_date":"","description":""}]');
select public.replace_profile_section(:'alice_profile', 'recognition', '[{"kind":"award","title":"Award","issuer":"","issue_date":"","credential_url":"","description":""}]');
select public.replace_profile_section(:'alice_profile', 'contributions', '[{"title":"Project","type":"project","description":"","url":"","media_path":null}]');
select public.replace_profile_section(:'alice_profile', 'expertise', '[{"name":"Medicine","category":"expertise"}]');
select public.replace_profile_section(:'alice_profile', 'knowledge', '[{"title":"Paper","description":"","relevantTopics":["health"],"url":""}]');
select public.replace_profile_section(:'alice_profile', 'portfolio', '[{"title":"Work","description":"","media_path":null,"external_url":"https://example.com","category":""}]');
select public.replace_profile_section(:'alice_profile', 'presence', '[{"platform":"Website","label":"Official","url":"https://example.com"}]');
do $$
begin
 if (select count(*) from public.experience) <> 1
 or (select count(*) from public.education) <> 1
 or (select count(*) from public.recognition) <> 1
 or (select count(*) from public.contributions) <> 1
 or (select count(*) from public.expertise) <> 1
 or (select count(*) from public.knowledge) <> 1
 or (select count(*) from public.portfolio) <> 1
 or (select count(*) from public.public_links) <> 1
 then raise exception 'Section write failed'; end if;
end $$;
update public.profiles set headline = 'Physician' where id = :'alice_profile';
select public.set_profile_published(:'alice_profile', true);
insert into storage.objects (bucket_id, name, metadata)
values ('dira-media', 'journey/' || :'alice_profile' || '/cccccccc-cccc-4ccc-8ccc-cccccccccccc.png',
        '{"mimetype":"image/png","size":8}');
select public.save_journey_item(:'alice_profile', null,
  '{"type":"Insight","title":"Draft","description":"","date":"2026-01-01","organization":"","externalUrl":"","tags":[],"visibility":"public","status":"draft","featured":true,"currentMoment":true,"media":{"file":"cccccccc-cccc-4ccc-8ccc-cccccccccccc.png","kind":"image","mimeType":"image/png","size":8}}') as journey_id \gset
set test.journey_id = :'journey_id';
do $$ begin
 if (select count(*) from public.current_moment_refs) <> 1 then raise exception 'Missing Current Moment'; end if;
end $$;
set role anon;
set request.jwt.claim.sub = '';
do $$ begin
 if exists (select 1 from public.journey_items) or exists (select 1 from storage.objects)
 then raise exception 'Draft is public'; end if;
end $$;
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $$ begin
 if exists (select 1 from public.journey_items) or exists (select 1 from storage.objects)
 then raise exception 'Cross-user draft access'; end if;
end $$;
delete from public.journey_items where id = :'journey_id';
do $$ begin
 begin
   perform public.save_journey_item(current_setting('test.alice_profile')::uuid, current_setting('test.journey_id')::uuid, '{}'::jsonb);
   raise exception 'Cross-user write unexpectedly succeeded';
 exception when insufficient_privilege then null;
 end;
 begin
   insert into storage.objects (bucket_id, name) values ('dira-media', 'journey/' || current_setting('test.alice_profile') || '/dddddddd-dddd-4ddd-8ddd-dddddddddddd.png');
   raise exception 'Cross-user upload unexpectedly succeeded';
 exception when insufficient_privilege then null;
 end;
end $$;
set request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $$ begin
 begin
   perform public.save_journey_item(current_setting('test.alice_profile')::uuid, current_setting('test.journey_id')::uuid,
    '{"type":"Insight","title":"Invalid","description":"","date":"2026-01-01","organization":"","externalUrl":"","tags":[],"visibility":"public","status":"published","featured":true,"currentMoment":true,"media":{"file":"cccccccc-cccc-4ccc-8ccc-cccccccccccc.png","kind":"image","mimeType":"image/png","size":9}}'::jsonb);
   raise exception 'Invalid media unexpectedly succeeded';
 exception when invalid_parameter_value then null;
 end;
 if not exists (select 1 from public.journey_items where title = 'Draft' and status = 'draft')
 or (select count(*) from public.current_moment_refs) <> 1
 then raise exception 'Failed save modified the item'; end if;
end $$;
select public.save_journey_item(:'alice_profile', :'journey_id',
  '{"type":"Insight","title":"Published","description":"","date":"2026-01-01","organization":"","externalUrl":"","tags":[],"visibility":"public","status":"published","featured":true,"currentMoment":true,"media":{"file":"cccccccc-cccc-4ccc-8ccc-cccccccccccc.png","kind":"image","mimeType":"image/png","size":8}}');
set role anon;
set request.jwt.claim.sub = '';
do $$ begin
 if (select count(*) from public.journey_items) <> 1
 or (select count(*) from public.current_moment_refs) <> 1
 or (select count(*) from storage.objects) <> 1
 then raise exception 'Published Journey is not public'; end if;
end $$;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select public.set_profile_published(:'alice_profile', false);
set role anon;
set request.jwt.claim.sub = '';
do $$ begin
 if exists (select 1 from public.journey_items) or exists (select 1 from storage.objects)
 then raise exception 'Unpublished profile leaked Journey'; end if;
end $$;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select public.save_journey_item(:'alice_profile', :'journey_id',
  '{"type":"Insight","title":"Removed media","description":"","date":"2026-01-01","organization":"","externalUrl":"","tags":[],"visibility":"public","status":"draft","featured":false,"currentMoment":false,"media":null}');
do $$ begin
 if exists (select 1 from public.current_moment_refs) or exists (select 1 from public.journey_media)
 then raise exception 'Media/reference removal failed'; end if;
end $$;
delete from public.journey_items where id = :'journey_id';
rollback;
