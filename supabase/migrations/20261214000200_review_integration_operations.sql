create function public.eco_review_history(p_file text default '',p_state text default '',p_code text default '',
  p_from date default null,p_to date default null,p_offset int default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare role_name text:=ecosimple_private.actor_role()::text;
begin
  if coalesce(role_name,'') not in ('PCP','ADMINISTRADOR') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  return jsonb_build_object('settings',(select to_jsonb(s)-'singleton' from ecosimple_private.review_integration_settings s),
    'rows',(select coalesce(jsonb_agg(to_jsonb(r)),'[]') from (
      select q.id,q.source_kind,q.source_import_id,q.created_at,q.updated_at,q.attempts,q.error_code,q.receipt,
        case when q.state in ('pending','retry') and not s.dispatch_enabled then 'paused' else q.state end as state,
        i.file_name,i.detected_count,i.created_count,i.duplicate_count,i.error_count
      from ecosimple_private.integration_outbox q join public.order_imports i on i.id=q.source_import_id
      cross join ecosimple_private.review_integration_settings s
      where (p_file='' or strpos(lower(i.file_name),lower(p_file))>0) and
       (p_state='' or p_state=case when q.state in ('pending','retry') and not s.dispatch_enabled then 'paused' else q.state end) and
       (p_code='' or q.manifest @> jsonb_build_object('items',jsonb_build_array(jsonb_build_object('codigo_barras',p_code)))) and
       (p_from is null or q.created_at>=p_from::timestamp at time zone 'America/Sao_Paulo') and
       (p_to is null or q.created_at<(p_to+1)::timestamp at time zone 'America/Sao_Paulo')
      order by q.created_at desc,q.id desc limit 30 offset greatest(p_offset,0)
    ) r));
end $$;
create index review_outbox_history_idx on ecosimple_private.integration_outbox(created_at desc,id desc);
create index review_outbox_manifest_idx on ecosimple_private.integration_outbox using gin(manifest jsonb_path_ops);

create function public.eco_review_requeue(p_id uuid,p_reason text) returns boolean
language plpgsql security definer set search_path='' as $$
declare previous ecosimple_private.integration_outbox;
begin
  if ecosimple_private.actor_role() is distinct from 'ADMINISTRADOR' then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if coalesce(length(btrim(p_reason)),0) not between 1 and 500 then raise exception 'JUSTIFICATIVA_OBRIGATORIA'; end if;
  select * into previous from ecosimple_private.integration_outbox where id=p_id and state='dead_letter' for update;
  if not found then return false; end if;
  insert into ecosimple_private.integration_attempts(event_id,attempt,correlation_id,action,operator_id,reason)
  values(p_id,previous.attempts,gen_random_uuid(),'requeue',auth.uid(),btrim(p_reason));
  update ecosimple_private.integration_outbox set state='retry',attempts=0,next_attempt_at=now(),updated_at=now() where id=p_id;
  return true;
end $$;

create function ecosimple_private.review_backfill_candidates(p_filters jsonb,p_ids uuid[] default null)
returns table(order_id uuid,import_id uuid,op text,stage text,operational_status text,meters numeric,file_name text,eligible boolean)
language sql stable set search_path='' as $$
  select o.id,d.import_id,o.op_number,o.current_stage::text,o.operational_status,o.metros,i.file_name,
    o.completed_at is null and o.op_number~'^[0-9]{15}$' and s.name is not null
  from public.production_orders o
  left join lateral (select x.* from public.order_documents x where x.order_id=o.id order by x.id limit 1) d on true
  left join public.order_imports i on i.id=d.import_id and i.storage_path=d.storage_path
  left join storage.objects s on s.bucket_id='ecosimple-orders' and s.name=i.storage_path
  where (p_ids is null or o.id=any(p_ids)) and
    (p_filters->>'stage' is null or o.current_stage::text=p_filters->>'stage') and
    (p_filters->>'status' is null or o.operational_status=p_filters->>'status') and
    (p_filters->>'pedido' is null or o.pedido=p_filters->>'pedido') and
    (p_filters->>'tear' is null or o.tear=p_filters->>'tear') and
    (p_filters->>'artigo' is null or o.artigo=p_filters->>'artigo') and
    (p_filters->>'code' is null or o.op_number=p_filters->>'code') and
    (p_filters->>'from' is null or o.created_at>=(p_filters->>'from')::date::timestamp at time zone 'America/Sao_Paulo') and
    (p_filters->>'to' is null or o.created_at<((p_filters->>'to')::date+1)::timestamp at time zone 'America/Sao_Paulo') and
    (coalesce((p_filters->>'include_closed')::boolean,false) or o.completed_at is null)
$$;
revoke all on function ecosimple_private.review_backfill_candidates(jsonb,uuid[]) from public,anon,authenticated,service_role;

create function public.eco_review_backfill_preview(p_filters jsonb,p_offset int default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if coalesce(ecosimple_private.actor_role()::text,'') not in ('PCP','ADMINISTRADOR') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  with candidates as materialized (select * from ecosimple_private.review_backfill_candidates(p_filters)),
  paged as (select * from candidates order by op,order_id limit 30 offset greatest(p_offset,0))
  select jsonb_build_object('total',(select count(*) from candidates),'meters',(select coalesce(sum(meters),0) from candidates),
    'rows',(select coalesce(jsonb_agg(to_jsonb(paged)),'[]') from paged)) into result;
  return result;
end $$;

create table ecosimple_private.review_backfill_approvals (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.profiles(id),
  filters jsonb not null,
  order_ids uuid[] not null,
  snapshot jsonb not null,
  reason text not null,
  approved_at timestamptz,
  events uuid[],
  created_at timestamptz not null default now()
);
alter table ecosimple_private.review_backfill_approvals enable row level security;
revoke all on ecosimple_private.review_backfill_approvals from public,anon,authenticated,service_role;

create function public.eco_review_backfill_prepare(p_filters jsonb,p_ids uuid[],p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare snapshot jsonb; approval uuid;
begin
  if coalesce(ecosimple_private.actor_role()::text,'') not in ('PCP','ADMINISTRADOR') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if coalesce(cardinality(p_ids),0) not between 1 and 30 or coalesce(length(btrim(p_reason)),0) not between 1 and 500
    then raise exception 'SELECAO_OU_JUSTIFICATIVA_INVALIDA'; end if;
  select coalesce(jsonb_agg(to_jsonb(c) order by c.order_id),'[]') into snapshot
  from ecosimple_private.review_backfill_candidates(p_filters,p_ids) c;
  if jsonb_array_length(snapshot)<>cardinality(p_ids) then raise exception 'SELECAO_ALTERADA'; end if;
  insert into ecosimple_private.review_backfill_approvals(operator_id,filters,order_ids,snapshot,reason)
  values(auth.uid(),p_filters,p_ids,snapshot,btrim(p_reason)) returning id into approval;
  return jsonb_build_object('id',approval,'rows',snapshot);
end $$;

create function public.eco_review_backfill_confirm(p_approval uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare approval ecosimple_private.review_backfill_approvals; current_snapshot jsonb; grouper record; queued_events uuid[]:='{}';
begin
  if coalesce(ecosimple_private.actor_role()::text,'') not in ('PCP','ADMINISTRADOR') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if not exists(select from ecosimple_private.review_integration_settings where backfill_enabled and enqueue_enabled and not dry_run)
    then raise exception 'CARGA_HISTORICA_DESATIVADA'; end if;
  select * into approval from ecosimple_private.review_backfill_approvals where id=p_approval and operator_id=auth.uid() for update;
  if not found or approval.created_at<now()-interval '30 minutes' then raise exception 'PREVIA_INDISPONIVEL'; end if;
  if approval.approved_at is not null then return to_jsonb(approval.events); end if;
  perform 1 from public.production_orders where id=any(approval.order_ids) order by id for update;
  select coalesce(jsonb_agg(to_jsonb(c) order by c.order_id),'[]') into current_snapshot
  from ecosimple_private.review_backfill_candidates(approval.filters,approval.order_ids) c;
  if current_snapshot is distinct from approval.snapshot then raise exception 'SELECAO_ALTERADA'; end if;
  if exists(select from jsonb_array_elements(current_snapshot) item where item->>'eligible'='false') then
    raise exception 'FICHAS_SEM_ORIGEM_ELEGIVEL';
  end if;
  for grouper in select c.import_id,array_agg(c.order_id) ids
    from ecosimple_private.review_backfill_candidates(approval.filters,approval.order_ids) c group by c.import_id
  loop
    queued_events:=array_append(queued_events,ecosimple_private.review_enqueue(grouper.import_id,'backfill',grouper.ids,auth.uid()));
  end loop;
  update ecosimple_private.review_backfill_approvals set approved_at=now(),events=queued_events where id=p_approval;
  return to_jsonb(queued_events);
end $$;

revoke all on function public.eco_review_history(text,text,text,date,date,int),public.eco_review_requeue(uuid,text),
 public.eco_review_backfill_preview(jsonb,int),public.eco_review_backfill_prepare(jsonb,uuid[],text),public.eco_review_backfill_confirm(uuid) from public,anon;
grant execute on function public.eco_review_history(text,text,text,date,date,int),public.eco_review_requeue(uuid,text),
 public.eco_review_backfill_preview(jsonb,int),public.eco_review_backfill_prepare(jsonb,uuid[],text),public.eco_review_backfill_confirm(uuid) to authenticated;
