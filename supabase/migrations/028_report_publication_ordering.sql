-- Sync 1: read reservations order all report writers before payload preparation.
-- Additive metadata only; no Sheet data, payload backfill or queue cleanup.
create table public.report_publication_reads (
  read_token uuid primary key default gen_random_uuid(),
  read_order bigint generated always as identity unique,
  spreadsheet_id text not null check (length(btrim(spreadsheet_id)) between 8 and 180),
  source_data_version text not null check (length(btrim(source_data_version)) between 1 and 180),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.report_publication_reads enable row level security;
revoke all on table public.report_publication_reads from public, anon, authenticated, service_role;
revoke all on sequence public.report_publication_reads_read_order_seq from public, anon, authenticated, service_role;
grant select on table public.report_publication_reads to service_role;

alter table public.report_bundles
  add column publication_read_token uuid null,
  add column publication_read_order bigint not null default 0;
alter table public.publication_invalidations add column publication_read_token uuid null;

create function public.begin_report_publication(p_spreadsheet_id text, p_source_data_version text)
returns table(read_token uuid)
language sql security definer set search_path = public as $$
  insert into public.report_publication_reads(spreadsheet_id,source_data_version)
  values (p_spreadsheet_id,p_source_data_version)
  returning report_publication_reads.read_token;
$$;
revoke all on function public.begin_report_publication(text,text) from public, anon, authenticated;
grant execute on function public.begin_report_publication(text,text) to service_role;

create function public.assert_report_publication_current(
  p_spreadsheet_id text, p_report_month text, p_source_data_version text, p_read_token uuid
) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  reservation public.report_publication_reads;
  current_bundle public.report_bundles;
begin
  perform pg_advisory_xact_lock(hashtextextended('report-publication:' || p_spreadsheet_id, 0));
  select * into reservation from public.report_publication_reads reads where reads.read_token=p_read_token;
  if reservation.read_token is null or reservation.spreadsheet_id is distinct from p_spreadsheet_id
      or reservation.source_data_version is distinct from p_source_data_version then
    raise exception 'REPORT_PUBLICATION_READ_REQUIRED: reserve exact workbook/version before reading source';
  end if;
  select * into current_bundle from public.report_bundles bundles
    where bundles.spreadsheet_id=p_spreadsheet_id and bundles.report_month=p_report_month;
  if current_bundle.spreadsheet_id is not null then
    if reservation.read_order < current_bundle.publication_read_order
        or (current_bundle.source_data_version ~ '^[0-9]{1,18}$'
            and p_source_data_version ~ '^[0-9]{1,18}$'
            and p_source_data_version::numeric < current_bundle.source_data_version::numeric) then
      raise sqlstate 'PT409' using message='REPORT_PUBLICATION_SUPERSEDED';
    end if;
  end if;
  return reservation.read_order;
end;
$$;
revoke all on function public.assert_report_publication_current(text,text,text,uuid) from public, anon, authenticated, service_role;

create function public.guard_report_publication_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  previous public.report_bundles;
  reservation_order bigint;
  matches_publication boolean;
begin
  reservation_order := public.assert_report_publication_current(
    new.spreadsheet_id,new.report_month,new.source_data_version,new.publication_read_token);
  select * into previous from public.report_bundles bundles
    where bundles.spreadsheet_id=new.spreadsheet_id and bundles.report_month=new.report_month;
  -- A token can cover a pair/batch, but cannot describe two different snapshots
  -- of the same key. Same-token HTTP retry is safe only for identical content.
  if previous.spreadsheet_id is not null and previous.publication_read_token=new.publication_read_token
      and (previous.payload is distinct from new.payload
        or previous.source_data_version is distinct from new.source_data_version
        or previous.cache_version is distinct from new.cache_version
        or previous.details_hash is distinct from new.details_hash
        or previous.source_sheet_names is distinct from new.source_sheet_names) then
    raise exception 'REPORT_PUBLICATION_READ_REUSED: one read token cannot replace its snapshot';
  end if;
  new.publication_read_order := reservation_order;
  select exists(select 1 from public.publication_invalidations invalidations
    where invalidations.id=new.publication_id
      and invalidations.publication_read_token=new.publication_read_token
      and invalidations.spreadsheet_id=new.spreadsheet_id
      and invalidations.generation_id=new.generation_id
      and invalidations.source_data_version=new.source_data_version
      and invalidations.cache_version=new.cache_version
      and invalidations.published_at=new.published_at
      and (new.report_month='__dashboard_latest__' or invalidations.report_month=new.report_month))
    into matches_publication;
  if not matches_publication then
    -- Legacy upsert may retain omitted columns. Never attach an old atomic
    -- identity to the replacement legacy payload; it remains a legacy row.
    new.generation_id := ''; new.publication_id := null; new.published_at := null;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_report_publication_write() from public, anon, authenticated, service_role;
create trigger guard_report_publication_write before insert or update on public.report_bundles
  for each row execute function public.guard_report_publication_write();

-- One new optional parameter keeps transport calls resolvable after the schema
-- reload. Unreserved old-runtime publication fails closed until paired rollout;
-- already committed duplicate ACKs remain readable without a new token.
drop function public.publish_sync_generation_pair(
  text, text, text, text, text, text, text, text, timestamptz,
  text[], jsonb, text, text[], jsonb, text, text, text
);

create or replace function public.publish_sync_generation_pair(
  p_event_key text,
  p_lease_token text,
  p_workbook_year text,
  p_spreadsheet_id text,
  p_report_month text,
  p_generation_id text,
  p_source_data_version text,
  p_cache_version text,
  p_published_at timestamptz,
  p_report_source_sheet_names text[],
  p_report_payload jsonb,
  p_report_details_hash text,
  p_dashboard_source_sheet_names text[],
  p_dashboard_payload jsonb,
  p_dashboard_details_hash text,
  p_semantic_build_stamp text,
  p_audience text default 'preview',
  p_read_token uuid default null
)
returns table (
  event_key text,
  status text,
  publication_id bigint,
  generation_id text,
  report_month text,
  source_data_version text,
  cache_version text,
  published_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.sync_generations;
  invalidation public.publication_invalidations;
  effective_published_at timestamptz := coalesce(p_published_at, now());
begin
  if coalesce(p_audience, '') not in ('preview', 'production') then
    raise exception 'publication audience must be preview or production';
  end if;
  if p_report_month !~ '^(0[1-9]|1[0-2])/20[0-9]{2}$' then
    raise exception 'exact report month is required';
  end if;
  if nullif(btrim(coalesce(p_source_data_version, '')), '') is null
      or nullif(btrim(coalesce(p_cache_version, '')), '') is null then
    raise exception 'publication versions are required';
  end if;
  if p_report_payload is null or p_dashboard_payload is null then
    raise exception 'both publication payloads are required';
  end if;
  if coalesce(p_report_details_hash, '') !~ '^[a-f0-9]{64}$'
      or coalesce(p_dashboard_details_hash, '') !~ '^[a-f0-9]{64}$' then
    raise exception 'publication details hashes are invalid';
  end if;

  -- Serialize only the short DB publication transaction, including legacy writers.
  perform pg_advisory_xact_lock(hashtextextended('report-publication:' || p_spreadsheet_id, 0));

  select generations.* into target
  from public.sync_generations generations
  where generations.event_key = p_event_key
  for update;

  if target.event_key is null then
    raise exception 'sync generation not found';
  end if;
  if target.module <> 'transport'
      or target.workbook_year <> p_workbook_year
      or target.generation_id <> p_generation_id then
    raise exception 'sync generation identity mismatch';
  end if;
  if target.status = 'published' then
    select invalidations.* into invalidation
    from public.publication_invalidations invalidations
    where invalidations.audience = p_audience
      and invalidations.generation_id = target.generation_id
      and invalidations.workbook_year = target.workbook_year
      and invalidations.spreadsheet_id = p_spreadsheet_id
      and invalidations.report_month = p_report_month
    order by invalidations.id desc
    limit 1;
    if invalidation.id is null then
      raise exception 'published generation is missing invalidation metadata';
    end if;
    return query select target.event_key, target.status, invalidation.id,
      target.generation_id, invalidation.report_month,
      invalidation.source_data_version, invalidation.cache_version,
      invalidation.published_at;
    return;
  end if;
  if target.status = 'superseded' then
    return query select target.event_key, 'superseded'::text, null::bigint,
      target.generation_id, p_report_month, p_source_data_version, p_cache_version, null::timestamptz;
    return;
  end if;
  if target.status <> 'claimed' or target.lease_token is distinct from p_lease_token then
    raise exception 'sync generation lease ownership lost';
  end if;

  -- Producer signal and accepted legacy queue metadata can legitimately create
  -- two event keys for the same generation. The first atomic publication owns
  -- the pair; the later phase only ACKs to that immutable publication.
  select invalidations.* into invalidation
  from public.publication_invalidations invalidations
  where invalidations.audience = p_audience
    and invalidations.generation_id = target.generation_id
    and invalidations.workbook_year = target.workbook_year
    and invalidations.spreadsheet_id = p_spreadsheet_id
    and invalidations.report_month = p_report_month
  order by invalidations.id desc
  limit 1;

  if invalidation.id is not null then
    update public.sync_generations generations
    set status = 'published',
        source_ready_at = coalesce(generations.source_ready_at, invalidation.published_at),
        source_data_version = left(invalidation.source_data_version, 180),
        dashboard_cache_key = '__dashboard_latest__',
        dashboard_published_at = invalidation.published_at,
        report_cache_key = invalidation.report_month,
        report_published_at = invalidation.published_at,
        shadow_checked_at = coalesce(generations.shadow_checked_at, invalidation.published_at),
        shadow_result = 'published_' || p_audience,
        shadow_match = null,
        shadow_month = invalidation.report_month,
        shadow_source_data_version = left(invalidation.source_data_version, 180),
        lease_token = null,
        lease_owner = null,
        lease_expires_at = null,
        error_class = '',
        updated_at = now()
    where generations.event_key = p_event_key
      and generations.status = 'claimed'
      and generations.lease_token = p_lease_token;

    if not found then
      raise exception 'sync generation lease ownership lost';
    end if;

    return query select target.event_key, 'published'::text, invalidation.id,
      target.generation_id, invalidation.report_month,
      invalidation.source_data_version, invalidation.cache_version,
      invalidation.published_at;
    return;
  end if;

  begin
    perform public.assert_report_publication_current(p_spreadsheet_id, p_report_month, p_source_data_version, p_read_token);
    perform public.assert_report_publication_current(p_spreadsheet_id, '__dashboard_latest__', p_source_data_version, p_read_token);
  exception when sqlstate 'PT409' then
    update public.sync_generations generations
    set status = 'superseded', error_class = 'publication_superseded',
        lease_token = null, lease_owner = null, lease_expires_at = null, updated_at = now()
    where generations.event_key = p_event_key
      and generations.status = 'claimed' and generations.lease_token = p_lease_token;
    if not found then raise exception 'sync generation lease ownership lost'; end if;
    return query select target.event_key, 'superseded'::text, null::bigint,
      target.generation_id, p_report_month, p_source_data_version, p_cache_version, null::timestamptz;
    return;
  end;

  insert into public.publication_invalidations (
    audience, workbook_year, spreadsheet_id, report_month, generation_id,
    source_data_version, cache_version, published_at, semantic_build_stamp, publication_read_token
  ) values (
    p_audience, p_workbook_year, p_spreadsheet_id, p_report_month,
    p_generation_id, p_source_data_version, p_cache_version,
    effective_published_at,
    coalesce(nullif(btrim(p_semantic_build_stamp), ''), target.semantic_build_stamp), p_read_token
  )
  on conflict do nothing
  returning * into invalidation;

  -- A second event key can race the first one before either transaction sees
  -- the other's invalidation. The unique index serializes that race; after the
  -- winner commits, the loser ACKs the immutable publication instead of
  -- raising a unique violation or rewriting the pair.
  if invalidation.id is null then
    select invalidations.* into invalidation
    from public.publication_invalidations invalidations
    where invalidations.audience = p_audience
      and invalidations.generation_id = target.generation_id
      and invalidations.workbook_year = target.workbook_year
      and invalidations.spreadsheet_id = p_spreadsheet_id
      and invalidations.report_month = p_report_month
    order by invalidations.id desc
    limit 1;

    if invalidation.id is null then
      raise exception 'publication conflict is missing invalidation metadata';
    end if;

    update public.sync_generations generations
    set status = 'published',
        source_ready_at = coalesce(generations.source_ready_at, invalidation.published_at),
        source_data_version = left(invalidation.source_data_version, 180),
        dashboard_cache_key = '__dashboard_latest__',
        dashboard_published_at = invalidation.published_at,
        report_cache_key = invalidation.report_month,
        report_published_at = invalidation.published_at,
        shadow_checked_at = coalesce(generations.shadow_checked_at, invalidation.published_at),
        shadow_result = 'published_' || p_audience,
        shadow_match = null,
        shadow_month = invalidation.report_month,
        shadow_source_data_version = left(invalidation.source_data_version, 180),
        lease_token = null,
        lease_owner = null,
        lease_expires_at = null,
        error_class = '',
        updated_at = now()
    where generations.event_key = p_event_key
      and generations.status = 'claimed'
      and generations.lease_token = p_lease_token;

    if not found then
      raise exception 'sync generation lease ownership lost';
    end if;

    return query select target.event_key, 'published'::text, invalidation.id,
      target.generation_id, invalidation.report_month,
      invalidation.source_data_version, invalidation.cache_version,
      invalidation.published_at;
    return;
  end if;

  insert into public.report_bundles (
    spreadsheet_id, report_month, source_sheet_names, payload, cache_version,
    source_data_version, details_hash, synced_at, generation_id, published_at,
    publication_id, publication_read_token
  ) values
  (
    p_spreadsheet_id, p_report_month,
    coalesce(p_report_source_sheet_names, '{}'::text[]), p_report_payload,
    p_cache_version, p_source_data_version, p_report_details_hash,
    effective_published_at, p_generation_id, effective_published_at,
    invalidation.id, p_read_token
  ),
  (
    p_spreadsheet_id, '__dashboard_latest__',
    coalesce(p_dashboard_source_sheet_names, '{}'::text[]), p_dashboard_payload,
    p_cache_version, p_source_data_version, p_dashboard_details_hash,
    effective_published_at, p_generation_id, effective_published_at,
    invalidation.id, p_read_token
  )
  on conflict on constraint report_bundles_pkey do update
  set source_sheet_names = excluded.source_sheet_names,
      payload = excluded.payload,
      cache_version = excluded.cache_version,
      source_data_version = excluded.source_data_version,
      details_hash = excluded.details_hash,
      synced_at = excluded.synced_at,
      generation_id = excluded.generation_id,
      published_at = excluded.published_at,
      publication_id = excluded.publication_id,
      publication_read_token = excluded.publication_read_token;

  update public.sync_generations generations
  set status = 'published',
      source_ready_at = coalesce(generations.source_ready_at, effective_published_at),
      source_data_version = left(p_source_data_version, 180),
      dashboard_cache_key = '__dashboard_latest__',
      dashboard_published_at = effective_published_at,
      report_cache_key = p_report_month,
      report_published_at = effective_published_at,
      shadow_checked_at = coalesce(generations.shadow_checked_at, effective_published_at),
      shadow_result = 'published_' || p_audience,
      shadow_match = null,
      shadow_month = p_report_month,
      shadow_source_data_version = left(p_source_data_version, 180),
      lease_token = null,
      lease_owner = null,
      lease_expires_at = null,
      error_class = '',
      semantic_build_stamp = coalesce(
        nullif(btrim(p_semantic_build_stamp), ''), generations.semantic_build_stamp
      ),
      updated_at = now()
  where generations.event_key = p_event_key
    and generations.status = 'claimed'
    and generations.lease_token = p_lease_token;

  if not found then
    raise exception 'sync generation lease ownership lost';
  end if;

  return query select target.event_key, 'published'::text, invalidation.id,
    p_generation_id, p_report_month, p_source_data_version, p_cache_version,
    effective_published_at;
end;
$$;

revoke all on function public.publish_sync_generation_pair(
  text, text, text, text, text, text, text, text, timestamptz,
  text[], jsonb, text, text[], jsonb, text, text, text, uuid
) from public, anon, authenticated;
grant execute on function public.publish_sync_generation_pair(
  text, text, text, text, text, text, text, text, timestamptz,
  text[], jsonb, text, text[], jsonb, text, text, text, uuid
) to service_role;

comment on function public.publish_sync_generation_pair is
  'D5 transaction: writes one Dashboard/report pair, generation ACK, and audience-scoped metadata invalidation atomically.';

notify pgrst, 'reload schema';
