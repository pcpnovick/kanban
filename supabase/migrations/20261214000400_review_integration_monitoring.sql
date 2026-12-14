create table ecosimple_private.review_alerts (
  id bigint generated always as identity primary key,
  code text not null,
  opened_at timestamptz not null default now(),
  cleared_at timestamptz
);
create unique index review_open_alert_idx on ecosimple_private.review_alerts(code) where cleared_at is null;
alter table ecosimple_private.review_alerts enable row level security;
revoke all on ecosimple_private.review_alerts from public,anon,authenticated,service_role;

create function public.eco_review_monitor() returns void
language plpgsql security definer set search_path='' as $$
declare flags ecosimple_private.review_integration_settings; active_codes text[]:='{}'; active_code text;
begin
  if not pg_try_advisory_xact_lock(611011,2) then return; end if;
  select * into strict flags from ecosimple_private.review_integration_settings;
  if flags.dispatch_enabled and not flags.dry_run then
    if flags.last_worker_at is null or flags.last_worker_at<now()-interval '5 minutes' then active_codes:=array_append(active_codes,'WORKER_INACTIVE'); end if;
    if exists(select from ecosimple_private.integration_outbox where state in ('pending','retry','processing') and created_at<now()-interval '5 minutes') then
      active_codes:=array_append(active_codes,'QUEUE_DELAY');
    end if;
  end if;
  if exists(select from ecosimple_private.integration_outbox where state='dead_letter') then active_codes:=array_append(active_codes,'DEAD_LETTER'); end if;
  if exists(select from ecosimple_private.integration_outbox where state='dead_letter' and error_code in ('HTTP_401','HTTP_403')) then
    active_codes:=array_append(active_codes,'CREDENTIALS');
  end if;
  if exists(select from ecosimple_private.integration_outbox where state='conflict') then active_codes:=array_append(active_codes,'CONFLICT'); end if;
  update ecosimple_private.review_alerts a set cleared_at=now() where a.cleared_at is null and not(a.code=any(active_codes));
  foreach active_code in array active_codes loop
    insert into ecosimple_private.review_alerts(code) values(active_code) on conflict(code) where cleared_at is null do nothing;
  end loop;
end $$;
revoke all on function public.eco_review_monitor() from public,anon,authenticated;
grant execute on function public.eco_review_monitor() to service_role;

create function public.eco_review_health() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if coalesce(ecosimple_private.actor_role()::text,'') not in ('PCP','ADMINISTRADOR') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  return jsonb_build_object(
    'states',(select coalesce(jsonb_object_agg(x.state,x.total),'{}') from
      (select state,count(*) total from ecosimple_private.integration_outbox group by state) x),
    'oldest_pending',(select min(created_at) from ecosimple_private.integration_outbox where state in ('pending','retry','processing')),
    'last_success',(select max(synced_at) from ecosimple_private.integration_outbox where state='synced'),
    'last_claim',(select max(occurred_at) from ecosimple_private.integration_attempts where action='claim'),
    'alerts',(select coalesce(jsonb_agg(code order by code),'[]') from ecosimple_private.review_alerts where cleared_at is null),
    'pending',(select coalesce(jsonb_agg(to_jsonb(p)),'[]') from (
      select x.source_import_id,x.codigo_barras,x.reason,i.file_name,x.created_at
      from ecosimple_private.review_integration_pending x join public.order_imports i on i.id=x.source_import_id
      order by x.created_at desc limit 30
    ) p));
end $$;

create function public.eco_review_configure(p_enqueue boolean,p_dispatch boolean,p_backfill boolean,p_dry_run boolean,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
declare before_flags jsonb; after_flags jsonb;
begin
  if ecosimple_private.actor_role() is distinct from 'ADMINISTRADOR' then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if coalesce(length(btrim(p_reason)),0) not between 1 and 500 then raise exception 'JUSTIFICATIVA_OBRIGATORIA'; end if;
  if p_backfill and not p_enqueue then raise exception 'CARGA_EXIGE_ENFILEIRAMENTO'; end if;
  select to_jsonb(s) into before_flags from ecosimple_private.review_integration_settings s for update;
  update ecosimple_private.review_integration_settings s set enqueue_enabled=p_enqueue,dispatch_enabled=p_dispatch,
    backfill_enabled=p_backfill,dry_run=p_dry_run returning to_jsonb(s) into after_flags;
  insert into public.audit_logs(actor_id,entity_type,entity_id,action,before_data,after_data)
  values(auth.uid(),'integration','review','CONFIGURAÇÃO',before_flags,after_flags||jsonb_build_object('justificativa',btrim(p_reason)));
end $$;

revoke all on function public.eco_review_health(),public.eco_review_configure(boolean,boolean,boolean,boolean,text) from public,anon;
grant execute on function public.eco_review_health(),public.eco_review_configure(boolean,boolean,boolean,boolean,text) to authenticated;
