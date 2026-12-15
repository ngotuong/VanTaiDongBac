-- Sync1 checkpoint2: DB-wide publication fence, initially CLOSED.
-- Shared locks drain publication transactions; epochs fence payload builders
-- still running outside the DB. No automatic expiry/resume.
create table public.report_publication_control (
  singleton boolean primary key default true check (singleton),
  paused boolean not null default true,
  epoch bigint not null default 1 check (epoch > 0),
  reason text not null check (length(btrim(reason)) between 8 and 240),
  updated_at timestamptz not null default clock_timestamp()
);
insert into public.report_publication_control(singleton,reason)
values (true,'Migration029 awaiting paired runtime verification');
alter table public.report_publication_control enable row level security;
revoke all on public.report_publication_control from public,anon,authenticated,service_role;
grant select on public.report_publication_control to service_role;
alter table public.report_publication_reads add column publication_epoch bigint not null default 0;

-- Owner-only control; expected epoch prevents a stale retry reopening a window.
create function public.set_report_publication_paused(
  p_paused boolean,p_expected_epoch bigint,p_reason text
) returns table(paused boolean,epoch bigint)
language plpgsql security definer set search_path=public as $$
declare state public.report_publication_control;
begin
  if p_paused is null or length(btrim(coalesce(p_reason,''))) not between 8 and 240 then
    raise exception 'Publication maintenance state/reason invalid';
  end if;
  select * into state from public.report_publication_control where singleton for update;
  if state.epoch is null or state.epoch is distinct from p_expected_epoch then
    raise exception 'Publication maintenance epoch changed; read state before retry';
  end if;
  update public.report_publication_control c
    set paused=p_paused,epoch=c.epoch+1,reason=btrim(p_reason),updated_at=clock_timestamp()
    where c.singleton returning c.* into state;
  return query select state.paused,state.epoch;
end;
$$;
revoke all on function public.set_report_publication_paused(boolean,bigint,text)
  from public,anon,authenticated,service_role;

-- A successful pause waits for SHARE holders to finish. Old reservations
-- cannot publish after resume, even if their source version is unchanged.
create function public.lock_report_publication_epoch(p_read_token uuid)
returns bigint language plpgsql security definer set search_path=public as $$
declare state public.report_publication_control;
begin
  select * into state from public.report_publication_control where singleton for share;
  if state.epoch is null or state.paused then
    raise sqlstate 'PT423' using message='REPORT_PUBLICATION_PAUSED';
  end if;
  if p_read_token is not null and not exists (
    select 1 from public.report_publication_reads r
    where r.read_token=p_read_token and r.publication_epoch=state.epoch
  ) then
    raise sqlstate 'PT423' using message='REPORT_PUBLICATION_EPOCH_CHANGED';
  end if;
  return state.epoch;
end;
$$;
revoke all on function public.lock_report_publication_epoch(uuid)
  from public,anon,authenticated,service_role;

create or replace function public.begin_report_publication(p_spreadsheet_id text,p_source_data_version text)
returns table(read_token uuid)
language plpgsql security definer set search_path=public as $$
declare active_epoch bigint;
begin
  active_epoch := public.lock_report_publication_epoch(null);
  return query insert into public.report_publication_reads(spreadsheet_id,source_data_version,publication_epoch)
    values (p_spreadsheet_id,p_source_data_version,active_epoch)
    returning report_publication_reads.read_token;
end;
$$;

create or replace function public.assert_report_publication_current(
  p_spreadsheet_id text,p_report_month text,p_source_data_version text,p_read_token uuid
) returns bigint language plpgsql security definer set search_path=public as $$
declare reservation public.report_publication_reads; current_bundle public.report_bundles;
begin
  perform public.lock_report_publication_epoch(p_read_token);
  perform pg_advisory_xact_lock(hashtextextended('report-publication:' || p_spreadsheet_id,0));
  select * into reservation from public.report_publication_reads r where r.read_token=p_read_token;
  if reservation.read_token is null or reservation.spreadsheet_id is distinct from p_spreadsheet_id
      or reservation.source_data_version is distinct from p_source_data_version then
    raise exception 'REPORT_PUBLICATION_READ_REQUIRED: reserve exact workbook/version before reading source';
  end if;
  select * into current_bundle from public.report_bundles b
    where b.spreadsheet_id=p_spreadsheet_id and b.report_month=p_report_month;
  if current_bundle.spreadsheet_id is not null and (
      reservation.read_order < current_bundle.publication_read_order
      or (current_bundle.source_data_version ~ '^[0-9]{1,18}$'
        and p_source_data_version ~ '^[0-9]{1,18}$'
        and p_source_data_version::numeric < current_bundle.source_data_version::numeric)) then
    raise sqlstate 'PT409' using message='REPORT_PUBLICATION_SUPERSEDED';
  end if;
  return reservation.read_order;
end;
$$;

-- Exactly13 direct excess privileges; no global/default ACL changes.
revoke truncate,references,trigger,maintain on
  public.report_bundles,public.sync_generations,public.publication_invalidations from service_role;
revoke delete on public.report_bundles from service_role;
do $$
declare target text; permission text; browser_role text;
begin
  foreach target in array array['report_bundles','sync_generations','publication_invalidations'] loop
    foreach permission in array array['TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] loop
      if has_table_privilege('service_role','public.'||target,permission) then
        raise exception 'Excess publication privilege remains: %.%; inspect inheritance',target,permission;
      end if;
    end loop;
    if not has_table_privilege('service_role','public.'||target,'SELECT') then
      raise exception 'Required publication SELECT missing: %',target;
    end if;
    foreach browser_role in array array['anon','authenticated'] loop
      foreach permission in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] loop
        if has_table_privilege(browser_role,'public.'||target,permission) then
          raise exception 'Unexpected browser publication privilege: %.%.%',browser_role,target,permission;
        end if;
      end loop;
    end loop;
    if target <> 'report_bundles' then
      foreach permission in array array['INSERT','UPDATE','DELETE'] loop
        if has_table_privilege('service_role','public.'||target,permission) then
          raise exception 'Unexpected direct write on RPC-owned table: %.%',target,permission;
        end if;
      end loop;
    end if;
  end loop;
  if has_table_privilege('service_role','public.report_bundles','DELETE') then
    raise exception 'Excess report DELETE remains';
  end if;
  if not has_table_privilege('service_role','public.report_bundles','INSERT')
      or not has_table_privilege('service_role','public.report_bundles','UPDATE') then
    raise exception 'Required report publication write grants missing';
  end if;
end;
$$;
notify pgrst,'reload schema';
