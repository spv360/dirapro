-- Replace sections in one transaction, retaining IDs belonging to the owner.
create or replace function public.replace_profile_section(
  p_profile_id uuid,
  p_section text,
  p_items jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  table_name text;
  columns text[];
  column_names text;
  selected_columns text;
  update_columns text;
  entry jsonb;
  normalized jsonb;
  item_order bigint;
  item_id uuid;
  requested_id text;
  retained_ids uuid[] := '{}';
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication is required.' using errcode = '42501';
  end if;
  if p_items is null or pg_catalog.jsonb_typeof(p_items) <> 'array'
     or pg_catalog.jsonb_array_length(p_items) > 40 then
    raise exception 'Invalid profile section replacement.' using errcode = '22023';
  end if;

  case p_section
    when 'expertise' then
      table_name := 'expertise'; columns := array['name', 'category'];
    when 'experience' then
      table_name := 'experience'; columns := array['organization', 'title', 'employment_type', 'location', 'start_date', 'end_date', 'is_current', 'description'];
    when 'education' then
      table_name := 'education'; columns := array['institution', 'qualification', 'field_of_study', 'start_date', 'end_date', 'description'];
    when 'recognition' then
      table_name := 'recognition'; columns := array['kind', 'title', 'issuer', 'issue_date', 'credential_url', 'description'];
    when 'contributions' then
      table_name := 'contributions'; columns := array['title', 'type', 'description', 'url', 'media_path'];
    when 'knowledge' then
      table_name := 'knowledge'; columns := array['title', 'description', 'relevant_topics', 'url'];
    when 'portfolio' then
      table_name := 'portfolio'; columns := array['title', 'description', 'media_path', 'external_url', 'category'];
    when 'presence' then
      table_name := 'public_links'; columns := array['platform', 'label', 'url'];
    else
      raise exception 'Invalid profile section.' using errcode = '22023';
  end case;

  perform 1 from public.profiles p
   where p.id = p_profile_id and p.owner_id = (select auth.uid())
   for update;
  if not found then
    raise exception 'Profile not found or not owned by the current user.' using errcode = '42501';
  end if;

  select pg_catalog.string_agg(pg_catalog.format('%I', c), ', '),
         pg_catalog.string_agg(pg_catalog.format('r.%I', c), ', '),
         pg_catalog.string_agg(pg_catalog.format('%I = excluded.%I', c, c), ', ')
    into column_names, selected_columns, update_columns
    from pg_catalog.unnest(columns) as fields(c);

  for entry, item_order in
    select value, ordinality from pg_catalog.jsonb_array_elements(p_items) with ordinality
  loop
    if pg_catalog.jsonb_typeof(entry) <> 'object' then
      raise exception 'Invalid section entry.' using errcode = '22023';
    end if;
    requested_id := entry ->> 'id';
    item_id := null;
    if requested_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      execute pg_catalog.format('select id from public.%I where id = $1::uuid and profile_id = $2', table_name)
        into item_id using requested_id, p_profile_id;
    end if;
    item_id := coalesce(item_id, pg_catalog.gen_random_uuid());
    if item_id = any(retained_ids) then
      raise exception 'Duplicate section entry.' using errcode = '22023';
    end if;
    retained_ids := pg_catalog.array_append(retained_ids, item_id);
    normalized := entry || pg_catalog.jsonb_build_object(
      'id', item_id, 'profile_id', p_profile_id, 'sort_order', item_order - 1
    );
    if p_section = 'knowledge' then
      normalized := normalized || pg_catalog.jsonb_build_object('relevant_topics', entry -> 'relevantTopics');
    end if;
    execute pg_catalog.format(
      'insert into public.%1$I as target (id, profile_id, sort_order, %2$s)
       select r.id, r.profile_id, r.sort_order, %3$s
       from pg_catalog.jsonb_populate_record(null::public.%1$I, $1) r
       on conflict (id) do update set sort_order = excluded.sort_order, %4$s
       where target.profile_id = $2',
      table_name, column_names, selected_columns, update_columns
    ) using normalized, p_profile_id;
  end loop;

  execute pg_catalog.format('delete from public.%I where profile_id = $1 and not (id = any($2))', table_name)
    using p_profile_id, retained_ids;
  update public.profiles set updated_at = pg_catalog.now() where id = p_profile_id;
end;
$$;
