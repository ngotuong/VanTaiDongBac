-- P2: one bounded transaction persists a producer event and its dispatch intent.
-- Additive RPC only; no historical sweep, data payload, lease reclaim or publication.
create or replace function public.enqueue_sync_generation_for_dispatch(p_generation jsonb)
returns public.sync_generations
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  candidate public.sync_generations;
  target public.sync_generations;
  allowed_keys text[] := array['event_key','generation_id','workbook_year','module','queue_name','source_type',
    'scope_sheet_names','scope_grid_ids','scope_row_ranges','scope_months','scope_start_row','scope_num_rows',
    'structural','full_refresh','source_committed_at','last_signal_at','not_before','source_data_version',
    'legacy_queue_generation_id','semantic_build_stamp'];
  scope_key text;
  row_range text;
  parts text[];
  total_rows bigint := 0;
begin
  if jsonb_typeof(p_generation) is distinct from 'object' or pg_column_size(p_generation)>16384
    or exists(select 1 from jsonb_object_keys(p_generation) k where not(k=any(allowed_keys))) then
    raise exception 'Invalid producer metadata';
  end if;
  candidate := jsonb_populate_record(null::public.sync_generations,p_generation);
  if candidate.module is distinct from 'transport' or candidate.queue_name is distinct from 'signal'
    or candidate.source_type is distinct from 'sheet-trigger:EDIT'
    or candidate.structural is distinct from false or candidate.full_refresh is distinct from false
    or coalesce(candidate.event_key,'') !~ '^sg_[a-f0-9]{64}$'
    or coalesce(candidate.workbook_year,'') !~ '^20[0-9]{2}$'
    or coalesce(length(btrim(candidate.generation_id)),0) not between 1 and 180
    or coalesce(cardinality(candidate.scope_row_ranges),0) not between 1 and 8
    or coalesce(cardinality(candidate.scope_grid_ids),0) not between 1 and 8
    or candidate.last_signal_at is null or candidate.not_before is null then
    raise exception 'Unsupported producer admission';
  end if;
  if exists(select 1 from unnest(coalesce(candidate.scope_sheet_names,'{}'::text[])) n
    where n is null or n<>all(array['NL_VanChuyen','NL_TaiXe','NL_Dau','NL_ChamCong','NL_Phat','NL_NghiVanHanh','NL_PhanCongLai','NL_SoDuLuong']))
    or exists(select 1 from unnest(candidate.scope_grid_ids) n where n is null or n<0) then
    raise exception 'Unsupported producer sheet scope';
  end if;
  foreach row_range in array candidate.scope_row_ranges loop
    if row_range is null or row_range !~ '^[0-9]+:[1-9][0-9]*:[1-9][0-9]*$' then
      raise exception 'Invalid producer row range';
    end if;
    parts := string_to_array(row_range,':');
    if not(parts[1]::bigint=any(candidate.scope_grid_ids)) or parts[3]::bigint>100 then
      raise exception 'Invalid producer row range';
    end if;
    total_rows := total_rows+parts[3]::bigint;
  end loop;
  if total_rows>100 or coalesce(candidate.scope_num_rows,1)>100 then raise exception 'Producer scope too large';end if;
  candidate.scope_sheet_names := coalesce(candidate.scope_sheet_names,'{}'::text[]);
  candidate.scope_months := coalesce(candidate.scope_months,'{}'::text[]);
  scope_key := jsonb_build_array(candidate.workbook_year,candidate.module,candidate.queue_name,
    candidate.source_type,candidate.scope_sheet_names,candidate.scope_grid_ids,candidate.scope_row_ranges,candidate.scope_months)::text;
  -- Serialize only identical scopes before touching rows, including equal-time bursts.
  perform pg_advisory_xact_lock(hashtextextended('producer-dispatch:'||scope_key,0));
  insert into public.sync_generations(
    event_key,generation_id,workbook_year,module,queue_name,source_type,
    scope_sheet_names,scope_grid_ids,scope_row_ranges,scope_months,scope_start_row,scope_num_rows,
    structural,full_refresh,source_committed_at,last_signal_at,not_before,source_data_version,
    legacy_queue_generation_id,semantic_build_stamp,dispatch_requested,dispatch_started_at)
  values(candidate.event_key,candidate.generation_id,candidate.workbook_year,candidate.module,candidate.queue_name,candidate.source_type,
    candidate.scope_sheet_names,candidate.scope_grid_ids,candidate.scope_row_ranges,candidate.scope_months,candidate.scope_start_row,candidate.scope_num_rows,
    false,false,candidate.source_committed_at,candidate.last_signal_at,candidate.not_before,coalesce(candidate.source_data_version,''),
    coalesce(candidate.legacy_queue_generation_id,''),coalesce(nullif(btrim(candidate.semantic_build_stamp),''),'unversioned'),true,clock_timestamp())
  on conflict(event_key) do nothing;
  select * into target from public.sync_generations where event_key=candidate.event_key for update;
  if row(target.generation_id,target.workbook_year,target.module,target.queue_name,target.source_type,
      target.scope_sheet_names,target.scope_grid_ids,target.scope_row_ranges,target.scope_months,target.scope_start_row,target.scope_num_rows,target.structural,target.full_refresh)
    is distinct from row(candidate.generation_id,candidate.workbook_year,candidate.module,candidate.queue_name,candidate.source_type,
      candidate.scope_sheet_names,candidate.scope_grid_ids,candidate.scope_row_ranges,candidate.scope_months,candidate.scope_start_row,candidate.scope_num_rows,false,false) then
    raise exception 'sync generation key collision';
  end if;
  -- Duplicate delivery never revives terminal work or changes an owned lease/cursor.
  if target.status not in ('pending','retryable') or target.lease_token is not null then return target;end if;
  if exists(select 1 from public.sync_generations newer where newer.workbook_year=target.workbook_year
    and newer.module=target.module and newer.queue_name=target.queue_name and newer.source_type=target.source_type
    and newer.scope_sheet_names=target.scope_sheet_names and newer.scope_grid_ids=target.scope_grid_ids
    and newer.scope_row_ranges=target.scope_row_ranges and newer.scope_months=target.scope_months
    and newer.event_key<>target.event_key and newer.dispatch_requested
    and newer.last_signal_at>target.last_signal_at and newer.status not in ('failed','quarantined','superseded')) then
    update public.sync_generations set status='superseded',updated_at=now()
      where event_key=target.event_key returning * into target;
    return target;
  end if;
  update public.sync_generations older set status='superseded',updated_at=now()
    where older.workbook_year=target.workbook_year and older.module=target.module
    and older.queue_name=target.queue_name and older.source_type=target.source_type
    and older.scope_sheet_names=target.scope_sheet_names and older.scope_grid_ids=target.scope_grid_ids
    and older.scope_row_ranges=target.scope_row_ranges and older.scope_months=target.scope_months
    and older.generation_id<>target.generation_id and older.dispatch_requested
    and older.status in ('pending','retryable') and older.lease_token is null
    and older.last_signal_at<=target.last_signal_at;
  update public.sync_generations set dispatch_requested=true,
    dispatch_started_at=coalesce(dispatch_started_at,clock_timestamp())
    where event_key=target.event_key and not dispatch_requested returning * into candidate;
  if found then return candidate;end if;
  return target;
end;
$$;
revoke all on function public.enqueue_sync_generation_for_dispatch(jsonb) from public,anon,authenticated;
grant execute on function public.enqueue_sync_generation_for_dispatch(jsonb) to service_role;
notify pgrst,'reload schema';
