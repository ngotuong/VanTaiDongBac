-- P2: the legacy/webapp dispatch entry point must preserve independent work.
-- Use the same exact-scope transaction lock as atomic producer ingress (030).
create or replace function public.request_sync_generation_dispatch(
  p_event_key text,
  p_semantic_build_stamp text default 'unversioned'
)
returns public.sync_generations
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  target public.sync_generations;
  scope_key text;
begin
  -- Read immutable scope first: locking the target before the scope lock can
  -- deadlock two concurrent requests while each supersedes the other's row.
  select * into target from public.sync_generations where event_key=p_event_key;
  if target.event_key is null then raise exception 'sync generation not found';end if;
  scope_key := jsonb_build_array(target.workbook_year,target.module,target.queue_name,
    target.source_type,target.scope_sheet_names,target.scope_grid_ids,target.scope_row_ranges,target.scope_months)::text;
  perform pg_advisory_xact_lock(hashtextextended('producer-dispatch:'||scope_key,0));
  select * into target from public.sync_generations where event_key=p_event_key for update;
  if target.status in ('published','failed','shadowed','superseded','quarantined') then
    raise exception 'sync generation is terminal';
  end if;
  -- A repeat request must not rewrite another invocation's lease/build stamp.
  if target.status not in ('pending','retryable') or target.lease_token is not null then return target;end if;
  if exists(select 1 from public.sync_generations newer
    where newer.workbook_year=target.workbook_year and newer.module=target.module
      and newer.queue_name=target.queue_name and newer.source_type=target.source_type
      and newer.scope_sheet_names=target.scope_sheet_names and newer.scope_grid_ids=target.scope_grid_ids
      and newer.scope_row_ranges=target.scope_row_ranges and newer.scope_months=target.scope_months
      and newer.structural=target.structural and newer.full_refresh=target.full_refresh
      and newer.event_key<>target.event_key and newer.generation_id<>target.generation_id
      and newer.dispatch_requested and newer.last_signal_at>target.last_signal_at
      and newer.status not in ('failed','quarantined','superseded')) then
    update public.sync_generations set status='superseded',updated_at=now()
      where event_key=target.event_key returning * into target;
    return target;
  end if;
  update public.sync_generations older set status='superseded',updated_at=now()
    where older.workbook_year=target.workbook_year and older.module=target.module
      and older.queue_name=target.queue_name and older.source_type=target.source_type
      and older.scope_sheet_names=target.scope_sheet_names and older.scope_grid_ids=target.scope_grid_ids
      and older.scope_row_ranges=target.scope_row_ranges and older.scope_months=target.scope_months
      and older.structural=target.structural and older.full_refresh=target.full_refresh
      and older.generation_id<>target.generation_id and older.dispatch_requested
      and older.status in ('pending','retryable') and older.lease_token is null
      and older.last_signal_at<=target.last_signal_at;
  update public.sync_generations set dispatch_requested=true,
    dispatch_started_at=coalesce(dispatch_started_at,clock_timestamp()),
    semantic_build_stamp=coalesce(nullif(btrim(p_semantic_build_stamp),''),semantic_build_stamp),updated_at=now()
    where event_key=p_event_key returning * into target;
  return target;
end;
$$;
revoke all on function public.request_sync_generation_dispatch(text,text) from public,anon,authenticated;
grant execute on function public.request_sync_generation_dispatch(text,text) to service_role;
comment on function public.request_sync_generation_dispatch(text,text) is
  'Requests dispatch, preserving independent queue/source/year/month/row scopes and owned leases.';
notify pgrst,'reload schema';
