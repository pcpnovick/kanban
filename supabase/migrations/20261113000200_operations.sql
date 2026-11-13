create function public.eco_confirm_import(p_file text,p_hash text,p_path text,p_rows jsonb,p_detected integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare batch public.order_imports; row jsonb; order_id uuid; cycle_id uuid; result jsonb='[]'; status text; detail text; amount numeric;
begin
 if coalesce(ecosimple_private.actor_role()::text,'') not in ('PCP','ADMINISTRADOR') then raise exception 'Importação não autorizada.'; end if;
 if p_hash !~ '^[0-9a-f]{64}$' or p_path not like auth.uid()::text || '/%' or
 not exists(select 1 from storage.objects where bucket_id='ecosimple-orders' and name=p_path)
 then raise exception 'PDF original indisponível.'; end if;
 insert into public.order_imports(file_name,file_hash,storage_path,imported_by,status,detected_count)
 values(p_file,p_hash,p_path,auth.uid(),'PROCESSANDO',p_detected) returning * into batch;
 for row in select * from jsonb_array_elements(p_rows) loop
  begin
   order_id=null; detail=null; amount=0;
   if exists(select 1 from unnest(array['pedido','cliente','artigo','sit','cor']) f where nullif(trim(row->>f),'') is null)
   then raise exception 'Preencha os campos obrigatórios.'; end if;
   insert into public.production_orders(op_number,pedido,cliente,artigo,artigo_descricao,sit,cor,tear,metros,numero_peca,item,rolo_urdume,ligamento,batidas,padronagem,printed_on,delivery_date,original_delivery_date,created_by)
   values(trim(row->>'op_number'),row->>'pedido',row->>'cliente',row->>'artigo',row->>'artigo_descricao',row->>'sit',row->>'cor',row->>'tear',
    (row->>'metros')::numeric,row->>'numero_peca',row->>'item',row->>'rolo_urdume',row->>'ligamento',row->>'batidas',row->>'padronagem',
    nullif(row->>'printed_on','')::date,(row->>'delivery_date')::date,(row->>'delivery_date')::date,auth.uid())
   on conflict(op_number) do nothing returning id,metros into order_id,amount;
   if order_id is null then
    status='duplicada'; batch.duplicate_count=batch.duplicate_count+1;
   else
    insert into public.order_stage_cycles(order_id,stage,cycle_number,entered_at,entered_by,status)
    values(order_id,'PCP',1,now(),auth.uid(),'AGUARDANDO') returning id into cycle_id;
    insert into public.order_documents(order_id,import_id,storage_path,source_file_name,source_page,source_region)
    values(order_id,batch.id,p_path,p_file,(row->>'source_page')::int,(row->>'source_region')::int);
    insert into public.order_events(order_id,cycle_id,event_type,new_values,performed_by)
    values(order_id,cycle_id,'IMPORTAÇÃO',jsonb_build_object('etapa','PCP','arquivo',p_file),auth.uid());
    status='criada'; batch.created_count=batch.created_count+1;
   end if;
  exception when others then status='erro'; detail=SQLERRM; amount=0; batch.error_count=batch.error_count+1;
  end;
  result=result || jsonb_build_array(jsonb_build_object('op',row->>'op_number','status',status,'detail',detail,'metros',coalesce(amount,0)));
 end loop;
 update public.order_imports set status='FINALIZADO',created_count=batch.created_count,duplicate_count=batch.duplicate_count,error_count=batch.error_count where id=batch.id;
 return result;
end $$;

create function public.eco_action(p_id uuid,p_version int,p_action text,p_data jsonb default '{}')
returns public.production_orders language plpgsql security definer set search_path='' as $$
declare o public.production_orders; before_order jsonb; c public.order_stage_cycles; target public.eco_stage;
 normal public.eco_stage; actor uuid=auth.uid(); actor_role public.eco_role=ecosimple_private.actor_role();
 ts timestamptz=clock_timestamp(); reason text=nullif(trim(p_data->>'reason'),''); kind text; started boolean; next_cycle uuid;
 old_finish jsonb; new_finish jsonb;
begin
 if actor_role is null then raise exception 'Acesso não autorizado.'; end if;
 select * into o from public.production_orders where id=p_id for update;
 if not found or not ecosimple_private.allowed(o.current_stage,'view') then raise exception 'OP indisponível.'; end if;
 if o.version is distinct from p_version then raise exception 'A OP foi atualizada por outro usuário. Recarregue os dados.'; end if;
 before_order=to_jsonb(o);
 select * into strict c from public.order_stage_cycles where order_id=p_id and exited_at is null;
 if p_action='start' then
  if not ecosimple_private.allowed(o.current_stage,'start') then raise exception 'Sem permissão para iniciar.'; end if;
  if o.current_stage in ('PCP','SEPARAÇÃO','EXPEDIÇÃO') or c.started_at is not null then raise exception 'Etapa indisponível para início.'; end if;
  if o.current_stage='SALA DE PANO' then
   if coalesce(p_data->>'finishing','') not in ('COM','SEM') then raise exception 'Selecione o tipo de acabamento.'; end if;
   o.finishing_type=p_data->>'finishing';
  end if;
  update public.order_stage_cycles set started_at=ts,started_by=actor,status='EM_PROCESSO' where id=c.id;
  o.operational_status='EM_PROCESSO'; kind='INÍCIO';
 elsif p_action='move' then
  if not ecosimple_private.allowed(o.current_stage,'move') then raise exception 'Sem permissão para movimentar.'; end if;
  target=(p_data->>'stage')::public.eco_stage;
  if target is null or target=o.current_stage then raise exception 'Escolha outra etapa.'; end if;
  normal=case o.current_stage
   when 'PCP' then 'SEPARAÇÃO' when 'SEPARAÇÃO' then 'ENGRUPAGEM' when 'ENGRUPAGEM' then 'PUXAR'
   when 'PUXAR' then 'PRODUÇÃO' when 'PRODUÇÃO' then 'SALA DE PANO'
   when 'SALA DE PANO' then case o.finishing_type when 'COM' then 'ACABAMENTO EXTERNO' when 'SEM' then 'EXPEDIÇÃO' end
   when 'ACABAMENTO EXTERNO' then 'REVISÃO' when 'REVISÃO' then 'EXPEDIÇÃO' end;
  if o.completed_at is not null then
   if actor_role not in ('SUPERVISOR','ADMINISTRADOR') or reason is null then raise exception 'Reabertura exige supervisor ou administrador e justificativa.'; end if;
   kind='REABERTURA';
  elsif target < o.current_stage then
   if reason is null then raise exception 'Informe a justificativa do retrabalho.'; end if;
   if array_position(enum_range(null::public.eco_stage),o.current_stage)-array_position(enum_range(null::public.eco_stage),target)>1
    and actor_role not in ('SUPERVISOR','ADMINISTRADOR') then raise exception 'Retorno excepcional exige autorização de supervisor.'; end if;
   kind='RETRABALHO';
  else
   if c.started_at is null and o.current_stage<>'PCP' then raise exception 'Inicie o processo antes de movimentar.'; end if;
   if target is distinct from normal then raise exception 'Transição inválida para esta etapa.'; end if;
   kind=case when target='EXPEDIÇÃO' then 'CONCLUSÃO' else 'AVANÇO' end;
  end if;
  update public.order_stage_cycles set exited_at=ts,exited_by=actor,exit_reason=kind,status='CONCLUIDO' where id=c.id;
  started=target='SEPARAÇÃO';
  o.operational_status=case when target='EXPEDIÇÃO' then 'CONCLUIDO' when started then 'EM_PROCESSO' else 'AGUARDANDO' end;
  insert into public.order_stage_cycles(order_id,stage,cycle_number,entered_at,entered_by,started_at,started_by,status)
  values(p_id,target,coalesce((select max(cycle_number) from public.order_stage_cycles where order_id=p_id and stage=target),0)+1,
   ts,actor,case when started then ts end,case when started then actor end,o.operational_status) returning id into next_cycle;
  insert into public.order_movements(order_id,origin_stage,destination_stage,from_cycle_id,to_cycle_id,moved_by,moved_at,movement_type,reason)
   values(p_id,o.current_stage,target,c.id,next_cycle,actor,ts,kind,reason);
  o.current_stage=target;
  o.completed_at=case when target='EXPEDIÇÃO' then ts end;
  o.completion_deadline=case when target='EXPEDIÇÃO' then o.delivery_date end;
  if target<='SALA DE PANO' then o.finishing_type=null; end if;
  if kind in ('RETRABALHO','REABERTURA') then o.has_rework=true; o.rework_count=o.rework_count+1; end if;
 elsif p_action='observe' then
  if not (actor_role='PCP' or ecosimple_private.allowed(o.current_stage,'note')) then raise exception 'Sem permissão para adicionar observação.'; end if;
  reason=nullif(trim(p_data->>'text'),'');
  if reason is null or length(reason)>4000 then raise exception 'Informe uma observação de até 4.000 caracteres.'; end if;
  insert into public.order_observations(order_id,cycle_id,stage,content,created_by,created_at) values(p_id,c.id,o.current_stage,reason,actor,ts);
  kind='OBSERVAÇÃO';
 elsif p_action='deadline' then
  if actor_role not in ('PCP','SUPERVISOR','ADMINISTRADOR') or reason is null then raise exception 'Alteração de prazo exige permissão e justificativa.'; end if;
  insert into public.delivery_date_history(order_id,previous_date,new_date,changed_by,changed_at,reason)
  values(p_id,o.delivery_date,(p_data->>'date')::date,actor,ts,reason);
  o.delivery_date=(p_data->>'date')::date; kind='PRAZO ALTERADO';
 elsif p_action='edit' then
  if actor_role not in ('PCP','SUPERVISOR','ADMINISTRADOR') or reason is null then raise exception 'Correção exige permissão e justificativa.'; end if;
  o.pedido=p_data->>'pedido'; o.cliente=p_data->>'cliente'; o.artigo=p_data->>'artigo'; o.artigo_descricao=p_data->>'artigo_descricao';
  o.sit=p_data->>'sit'; o.cor=p_data->>'cor'; o.tear=p_data->>'tear'; o.metros=(p_data->>'metros')::numeric; o.priority=p_data->>'priority';
  if exists(select 1 from unnest(array[o.pedido,o.cliente,o.artigo,o.sit,o.cor]) value where nullif(trim(value),'') is null)
  then raise exception 'Preencha os campos obrigatórios.'; end if;
  kind='DADOS CORRIGIDOS';
 elsif p_action='external' then
  if o.current_stage<>'ACABAMENTO EXTERNO' or not ecosimple_private.allowed(o.current_stage,'start')
  then raise exception 'Sem permissão para registrar acabamento.'; end if;
  select to_jsonb(f) into old_finish from public.external_finishing f where f.cycle_id=c.id;
  insert into public.external_finishing(order_id,cycle_id,supplier_name,sent_at,expected_return_at,returned_at,notes)
  values(p_id,c.id,p_data->>'supplier',nullif(p_data->>'sent','')::date,nullif(p_data->>'expected','')::date,nullif(p_data->>'returned','')::date,p_data->>'notes')
  on conflict(cycle_id) do update set supplier_name=excluded.supplier_name,sent_at=excluded.sent_at,expected_return_at=excluded.expected_return_at,returned_at=excluded.returned_at,notes=excluded.notes
  returning to_jsonb(external_finishing.*) into new_finish;
  kind='ACABAMENTO REGISTRADO';
 else raise exception 'Ação inválida.'; end if;
 update public.production_orders set current_stage=o.current_stage,operational_status=o.operational_status,finishing_type=o.finishing_type,
  has_rework=o.has_rework,rework_count=o.rework_count,completed_at=o.completed_at,completion_deadline=o.completion_deadline,
  delivery_date=o.delivery_date,pedido=o.pedido,cliente=o.cliente,artigo=o.artigo,artigo_descricao=o.artigo_descricao,sit=o.sit,cor=o.cor,tear=o.tear,metros=o.metros,priority=o.priority,
  version=o.version+1,updated_at=ts where id=p_id returning * into o;
 insert into public.order_events(order_id,cycle_id,event_type,old_values,new_values,performed_by,created_at,notes)
 values(p_id,coalesce(next_cycle,c.id),kind,coalesce(old_finish,before_order),coalesce(new_finish,to_jsonb(o)),actor,ts,reason);
 return o;
end $$;

revoke execute on function public.eco_confirm_import(text,text,text,jsonb,integer),public.eco_action(uuid,int,text,jsonb) from public,anon;
grant execute on function public.eco_confirm_import(text,text,text,jsonb,integer),public.eco_action(uuid,int,text,jsonb) to authenticated;
