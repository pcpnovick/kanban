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
