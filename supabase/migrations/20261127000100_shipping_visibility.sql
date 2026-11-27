create or replace function public.eco_orders(p_filter jsonb default '{}',p_offset int default 0,p_limit int default 30)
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
   and (o.current_stage <> 'EXPEDIÇÃO' or not (p_filter ? 'shippingPeriod') or (
    (p_filter->>'shippingPeriod'='all')
    or (p_filter->>'shippingPeriod' in ('7','15','30','60','90')
     and o.completed_at >= (((now() at time zone 'America/Sao_Paulo')::date - ((p_filter->>'shippingPeriod')::int - 1))::timestamp at time zone 'America/Sao_Paulo')
     and o.completed_at < (((now() at time zone 'America/Sao_Paulo')::date + 1)::timestamp at time zone 'America/Sao_Paulo'))
    or (p_filter->>'shippingPeriod'='custom'
     and nullif(p_filter->>'shippingFrom','') is not null and nullif(p_filter->>'shippingTo','') is not null
     and o.completed_at >= ((p_filter->>'shippingFrom')::date::timestamp at time zone 'America/Sao_Paulo')
     and o.completed_at < (((p_filter->>'shippingTo')::date + 1)::timestamp at time zone 'America/Sao_Paulo'))
   ))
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
  from scoped s order by case when p_filter->>'stage'='EXPEDIÇÃO' then completed_at end desc, case when p_filter->>'sort'='priority' then priority='ALTA' end desc,
   case when p_filter->>'sort'='entered' then entered_at end, delivery_date,id
  offset greatest(p_offset,0) limit least(greatest(p_limit,1),250)
 )
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page)) from page),'[]'),
  'total',(select count(*) from scoped),'open',(select count(*) from scoped where completed_at is null),
  'metros',(select coalesce(sum(metros),0) from scoped where completed_at is null),
  'late',(select count(*) from scoped where completed_at is null and delivery_date < (now() at time zone 'America/Sao_Paulo')::date))
$$;
