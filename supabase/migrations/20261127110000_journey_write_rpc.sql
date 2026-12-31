-- Keep the item, attachment, featured flag and Current Moment reference atomic.
-- SECURITY INVOKER deliberately retains the caller's table and storage RLS.
create function public.save_journey_item(p_profile_id uuid, p_item_id uuid, p_item jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  item_id uuid := p_item_id;
  attachment jsonb := p_item -> 'media';
  attachment_path text;
  stored_metadata jsonb;
begin
  if (select auth.uid()) is null or not public.is_profile_owner(p_profile_id) then
    raise exception 'Profile not found or not owned by the current user.' using errcode = '42501';
  end if;
  if pg_catalog.jsonb_typeof(p_item) is distinct from 'object' then
    raise exception 'Invalid Journey item.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_profile_id::text, 0));
  if item_id is not null and not exists (
    select 1 from public.journey_items where id = item_id and profile_id = p_profile_id
  ) then
    return null;
  end if;

  if attachment is not null and attachment <> 'null'::jsonb then
    attachment_path := 'journey/' || p_profile_id::text || '/' || (attachment ->> 'file');
    if not public.can_manage_media(attachment_path) then
      raise exception 'Invalid attachment.' using errcode = '22023';
    end if;
    select metadata into stored_metadata from storage.objects
     where bucket_id = 'dira-media' and name = attachment_path;
    if not found or stored_metadata ->> 'mimetype' is distinct from attachment ->> 'mimeType'
       or stored_metadata ->> 'size' is distinct from attachment ->> 'size' then
      raise exception 'Uploaded media was not found or does not match.' using errcode = '22023';
    end if;
  end if;

  if coalesce((p_item ->> 'featured')::boolean, false) then
    update public.journey_items set featured = false
     where profile_id = p_profile_id and featured and id is distinct from item_id;
  end if;

  if item_id is null then
    insert into public.journey_items
      (profile_id, type, title, description, item_date, organization, external_url, tags, visibility, status, featured)
    values
      (p_profile_id, p_item ->> 'type', p_item ->> 'title', p_item ->> 'description',
       (p_item ->> 'date')::date, p_item ->> 'organization', p_item ->> 'externalUrl',
       array(select pg_catalog.jsonb_array_elements_text(p_item -> 'tags')),
       p_item ->> 'visibility', p_item ->> 'status', (p_item ->> 'featured')::boolean)
    returning id into item_id;
  else
    update public.journey_items
       set type = p_item ->> 'type', title = p_item ->> 'title',
           description = p_item ->> 'description', item_date = (p_item ->> 'date')::date,
           organization = p_item ->> 'organization', external_url = p_item ->> 'externalUrl',
           tags = array(select pg_catalog.jsonb_array_elements_text(p_item -> 'tags')),
           visibility = p_item ->> 'visibility', status = p_item ->> 'status',
           featured = (p_item ->> 'featured')::boolean
     where id = item_id and profile_id = p_profile_id;
  end if;

  if not coalesce((p_item ->> 'currentMoment')::boolean, false) then
    delete from public.current_moment_refs where journey_item_id = item_id and profile_id = p_profile_id;
  end if;

  if attachment_path is null then
    delete from public.journey_media where journey_item_id = item_id and profile_id = p_profile_id;
  else
    insert into public.journey_media
      (journey_item_id, profile_id, kind, storage_path, mime_type, size_bytes, alt)
    values
      (item_id, p_profile_id, attachment ->> 'kind', attachment_path, attachment ->> 'mimeType',
       (attachment ->> 'size')::bigint, attachment ->> 'alt')
    on conflict (journey_item_id) do update
      set kind = excluded.kind, storage_path = excluded.storage_path, mime_type = excluded.mime_type,
          size_bytes = excluded.size_bytes, alt = excluded.alt;
  end if;

  if coalesce((p_item ->> 'currentMoment')::boolean, false) then
    insert into public.current_moment_refs (journey_item_id, profile_id)
    values (item_id, p_profile_id)
    on conflict (journey_item_id) do nothing;
  end if;
  return item_id;
end;
$$;

revoke all on function public.save_journey_item(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_journey_item(uuid, uuid, jsonb) to authenticated;
