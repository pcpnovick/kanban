create function public.eco_people()
returns table(id uuid, full_name text) language sql stable security definer set search_path='' as $$
 select p.id,p.full_name from public.profiles p where (select ecosimple_private.actor_role()) is not null order by p.full_name
$$;
create function public.eco_orders(p_filter jsonb default '{}',p_offset int default 0,p_limit int default 30)
returns jsonb language sql stable set search_path='' as $$
 with filtered as materialized (
  select o.*, c.entered_at,c.started_by,c.started_at,
   case p_filter->>'dateField' when 'created_at' then (o.created_at at time zone 'America/Sao_Paulo')::date
    when 'completed_at' then (o.completed_at at time zone 'America/Sao_Paulo')::date else o.delivery_date end as period_date
  from public.production_orders o join public.order_stage_cycles c on c.order_id=o.id and c.exited_at is null
  where (nullif(p_filter->>'stage','') is null or o.current_stage::text=p_filter->>'stage')
   and (nullif(p_filter->>'status','') is null or o.operational_status=p_filter->>'status')
   and (nullif(p_filter->>'finishing','') is null or o.finishing_type=p_filter->>'finishing')
   and (nullif(p_filter->>'operator','') is null or c.started_by::text=p_filter->>'operator')
   and (nullif(p_filter->>'rework','') is null or o.has_rework=(p_filter->>'rework')::boolean)
   and (not coalesce((p_filter->>'hideDone')::boolean,false) or o.completed_at is null)
   and (coalesce(p_filter->>'search','')='' or exists(select 1 from unnest(array[o.op_number,o.pedido,o.cliente,o.artigo]) value
     where value ilike '%' || replace(replace(replace(p_filter->>'search',chr(92),chr(92)||chr(92)),'%',chr(92)||'%'),'_',chr(92)||'_') || '%'))
 ), scoped as materialized (
  select * from filtered where
   (nullif(p_filter->>'from','') is null or period_date >= (p_filter->>'from')::date)
   and (nullif(p_filter->>'to','') is null or period_date <= (p_filter->>'to')::date)
   and (nullif(p_filter->>'month','') is null or extract(month from period_date)=(p_filter->>'month')::int)
   and (nullif(p_filter->>'year','') is null or extract(year from period_date)=(p_filter->>'year')::int)
 ), page as (
  select s.*, (select full_name from public.eco_people() p where p.id=s.started_by) responsible_name,
   (select count(*) from public.order_observations n where n.order_id=s.id) observation_count
  from scoped s order by case when p_filter->>'sort'='priority' then priority='ALTA' end desc,
   case when p_filter->>'sort'='entered' then entered_at end, delivery_date,id
  offset greatest(p_offset,0) limit least(greatest(p_limit,1),250)
 )
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page)) from page),'[]'),
  'total',(select count(*) from scoped),'open',(select count(*) from scoped where completed_at is null),
  'metros',(select coalesce(sum(metros),0) from scoped where completed_at is null),
  'late',(select count(*) from scoped where completed_at is null and delivery_date < (now() at time zone 'America/Sao_Paulo')::date))
$$;
create function public.eco_indicators(p_from date default null,p_to date default null)
returns jsonb language sql stable set search_path='' as $$
 with orders as materialized (select * from public.production_orders where
  (p_from is null or delivery_date >= p_from) and (p_to is null or delivery_date <= p_to)),
 stages as (select stage from unnest(enum_range(null::public.eco_stage)) stage),
 by_stage as (select s.stage,
  (select count(*) from orders o where o.current_stage=s.stage) ops,
  (select coalesce(sum(o.metros),0) from orders o where o.current_stage=s.stage) metros,
  (select avg(extract(epoch from c.exited_at-c.entered_at)/3600) from public.order_stage_cycles c join orders o on o.id=c.order_id where c.stage=s.stage and c.exited_at is not null) hours,
  (select avg(extract(epoch from c.started_at-c.entered_at)/3600) from public.order_stage_cycles c join orders o on o.id=c.order_id where c.stage=s.stage) waiting,
  (select avg(extract(epoch from c.exited_at-c.started_at)/3600) from public.order_stage_cycles c join orders o on o.id=c.order_id where c.stage=s.stage) execution,
  (select count(*) from public.order_movements m join orders o on o.id=m.order_id where m.destination_stage=s.stage and m.movement_type in ('RETRABALHO','REABERTURA')) returns
  from stages s)
 select jsonb_build_object('stages',(select jsonb_agg(to_jsonb(by_stage) order by stage) from by_stage),'summary',(
  select jsonb_build_object('Abertas',count(*) filter(where completed_at is null),
  'Atrasadas',count(*) filter(where completed_at is null and delivery_date < (now() at time zone 'America/Sao_Paulo')::date),
  'Concluídas',count(completed_at),'Metros em aberto',coalesce(sum(metros) filter(where completed_at is null),0),
  'Metros concluídos',coalesce(sum(metros) filter(where completed_at is not null),0),
  'Conclusão no prazo (%)',round(100.0*count(*) filter(where (completed_at at time zone 'America/Sao_Paulo')::date <= completion_deadline)/nullif(count(completed_at),0),2),
  'Lead time médio (h)',round(avg(extract(epoch from completed_at-created_at)/3600),2),
  'Com retrabalho',count(*) filter(where has_rework),
  'Aguardando acabamento externo',count(*) filter(where current_stage='ACABAMENTO EXTERNO' and operational_status='AGUARDANDO'),
  'Acabamento externo atrasado',(select count(*) from orders o join public.order_stage_cycles c on c.order_id=o.id and c.exited_at is null
   join public.external_finishing f on f.cycle_id=c.id where f.returned_at is null and f.expected_return_at < (now() at time zone 'America/Sao_Paulo')::date))
  from orders))
$$;
create function public.eco_update_user(p_id uuid,p_name text,p_role public.eco_role,p_active boolean,p_sectors jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare before_data jsonb;
begin
 if (select ecosimple_private.actor_role()) is distinct from 'ADMINISTRADOR' or p_id=auth.uid()
 then raise exception 'Administração de conta não autorizada.'; end if;
 if nullif(trim(p_name),'') is null then raise exception 'Informe o nome.'; end if;
 select jsonb_build_object('profile',to_jsonb(p),'sectors',(select jsonb_agg(to_jsonb(s)) from public.user_sector_permissions s where s.user_id=p_id))
 into before_data from public.profiles p where p.id=p_id;
 insert into public.profiles(id,full_name,role,active) values(p_id,p_name,p_role,p_active)
 on conflict(id) do update set full_name=excluded.full_name,role=excluded.role,active=excluded.active,updated_at=now();
 delete from public.user_sector_permissions where user_id=p_id;
 insert into public.user_sector_permissions(user_id,stage,can_view,can_start,can_move)
 select p_id,s.stage,s.can_view,s.can_start,s.can_move
 from jsonb_to_recordset(p_sectors) s(stage public.eco_stage,can_view boolean,can_start boolean,can_move boolean);
 insert into public.audit_logs(actor_id,entity_type,entity_id,action,before_data,after_data)
 values(auth.uid(),'USUÁRIO',p_id::text,'SALVAR',before_data,jsonb_build_object('nome',p_name,'perfil',p_role,'ativo',p_active,'setores',p_sectors));
end $$;
create function public.eco_settings_update(p_days int) returns void language plpgsql security definer set search_path='' as $$
declare old_days int;
begin
 if (select ecosimple_private.actor_role()) is distinct from 'ADMINISTRADOR' then raise exception 'Acesso não autorizado.'; end if;
 select near_days into old_days from public.eco_settings where id for update;
 update public.eco_settings set near_days=p_days where id;
 insert into public.audit_logs(actor_id,entity_type,entity_id,action,before_data,after_data)
 values(auth.uid(),'PARÂMETROS','near_days','SALVAR',to_jsonb(old_days),to_jsonb(p_days));
end $$;
revoke execute on function public.eco_people(),public.eco_orders(jsonb,int,int),public.eco_indicators(date,date),public.eco_update_user(uuid,text,public.eco_role,boolean,jsonb),public.eco_settings_update(int) from public,anon;
grant execute on function public.eco_people(),public.eco_orders(jsonb,int,int),public.eco_indicators(date,date),public.eco_update_user(uuid,text,public.eco_role,boolean,jsonb),public.eco_settings_update(int) to authenticated;
