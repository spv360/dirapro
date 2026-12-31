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

-- Published identity integrity, exercised through direct owner updates.
-- Draft writes are read back so an update that silently matches no row fails.
do $$
declare
  target uuid := current_setting('test.alice_profile')::uuid;
  -- Every character removed by JavaScript String.prototype.trim().
  codes integer[] := array[9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199,
    8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279];
  blanks text[];
  blank text;
  padded text := chr(160) || 'Cardiologist' || chr(65279);
begin
  blanks := array['', '   ', E'\t\n'] || array(select chr(code) from unnest(codes) as code);

  foreach blank in array blanks loop
    update public.profiles set headline = blank where id = target;
    if not exists (select 1 from public.profiles where id = target and status = 'draft' and headline = blank)
    then raise exception 'Draft headline was not saved'; end if;
    begin
      perform public.set_profile_published(target, true);
      raise exception 'Published with a blank headline';
    exception when check_violation then null;
    end;
  end loop;

  update public.profiles set headline = 'Physician' where id = target;
  -- Empty and space-only names are rejected even for drafts by the original column check.
  foreach blank in array array(select chr(code) from unnest(codes) as code where code <> 32) loop
    update public.profiles set full_name = blank where id = target;
    if not exists (select 1 from public.profiles where id = target and status = 'draft' and full_name = blank)
    then raise exception 'Draft name was not saved'; end if;
    begin
      perform public.set_profile_published(target, true);
      raise exception 'Published with a blank name';
    exception when check_violation then null;
    end;
  end loop;

  update public.profiles set full_name = 'Dr Alice', headline = padded where id = target;
  perform public.set_profile_published(target, true);
  if not exists (select 1 from public.profiles where id = target and status = 'published' and headline = padded)
  then raise exception 'A valid profile was not published'; end if;

  foreach blank in array blanks loop
    begin
      update public.profiles set headline = blank where id = target;
      raise exception 'Published profile accepted a blank headline';
    exception when check_violation then null;
    end;
    begin
      update public.profiles set full_name = blank where id = target;
      raise exception 'Published profile accepted a blank name';
    exception when check_violation then null;
    end;
  end loop;
  if not exists (select 1 from public.profiles where id = target and full_name = 'Dr Alice' and headline = padded)
  then raise exception 'Rejected update changed the profile'; end if;

  perform public.set_profile_published(target, false);
  update public.profiles set full_name = chr(160), headline = '' where id = target;
  if not exists (select 1 from public.profiles
                  where id = target and status = 'draft' and full_name = chr(160) and headline = '')
  then raise exception 'Unpublished draft was not saved'; end if;
end $$;
rollback;
