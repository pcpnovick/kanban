create table ecosimple_private.review_integration_pending (
  source_import_id uuid not null references public.order_imports(id),
  codigo_barras text not null,
  reason text not null,
  created_at timestamptz not null default now(),
  primary key(source_import_id,codigo_barras,reason)
);
create table ecosimple_private.review_import_retries (
  storage_path text primary key references public.order_imports(storage_path),
  input_hash text not null,
  result jsonb not null
);
alter table ecosimple_private.review_integration_pending enable row level security;
alter table ecosimple_private.review_import_retries enable row level security;
revoke all on ecosimple_private.review_integration_pending,ecosimple_private.review_import_retries from public,anon,authenticated,service_role;

create or replace function public.eco_confirm_import(p_file text,p_hash text,p_path text,p_rows jsonb,p_detected integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare batch public.order_imports; row jsonb; order_id uuid; cycle_id uuid; result jsonb='[]'; status text; detail text; amount numeric; existing public.production_orders; prior jsonb; submitted_hash text; enabled boolean; queued uuid[]:='{}'; pending_reason text;
begin
 if coalesce(ecosimple_private.actor_role()::text,'') not in ('PCP','ADMINISTRADOR') then raise exception 'Importação não autorizada.'; end if;
 if p_hash !~ '^[0-9a-f]{64}$' or p_path not like auth.uid()::text || '/%' or
 not exists(select 1 from storage.objects where bucket_id='ecosimple-orders' and name=p_path)
 then raise exception 'PDF original indisponível.'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_path,61112));
 submitted_hash:=encode(sha256(convert_to(jsonb_build_array(p_file,p_hash,p_path,p_rows,p_detected)::text,'UTF8')),'hex');
 select r.result into prior from ecosimple_private.review_import_retries r where r.storage_path=p_path and r.input_hash=submitted_hash;
 if found then return prior; end if;
 select enqueue_enabled into enabled from ecosimple_private.review_integration_settings;
 insert into public.order_imports(file_name,file_hash,storage_path,imported_by,status,detected_count)
 values(p_file,p_hash,p_path,auth.uid(),'PROCESSANDO',p_detected) returning * into batch;
 for row in select * from jsonb_array_elements(p_rows) loop
  begin
   order_id=null; detail=null; amount=0; pending_reason=null;
   if exists(select 1 from unnest(array['pedido','cliente','artigo','sit','cor']) f where nullif(trim(row->>f),'') is null)
   then raise exception 'Preencha os campos obrigatórios.'; end if;
   insert into public.production_orders(op_number,pedido,cliente,artigo,artigo_descricao,sit,cor,tear,metros,numero_peca,item,rolo_urdume,ligamento,batidas,padronagem,printed_on,delivery_date,original_delivery_date,created_by)
   values(trim(row->>'op_number'),row->>'pedido',row->>'cliente',row->>'artigo',row->>'artigo_descricao',row->>'sit',row->>'cor',row->>'tear',
    (row->>'metros')::numeric,row->>'numero_peca',row->>'item',row->>'rolo_urdume',row->>'ligamento',row->>'batidas',row->>'padronagem',
    nullif(row->>'printed_on','')::date,(row->>'delivery_date')::date,(row->>'delivery_date')::date,auth.uid())
   on conflict(op_number) do nothing returning id,metros into order_id,amount;
   if order_id is null then
    status='duplicada'; batch.duplicate_count=batch.duplicate_count+1;
    if enabled then
      select * into existing from public.production_orders where op_number=trim(row->>'op_number') for share;
      if existing.completed_at is not null then
        pending_reason:='HISTORICAL_CLOSED';
      elsif existing.op_number !~ '^[0-9]{15}$' then
        pending_reason:='CODE_NOT_ATTESTABLE';
      elsif not exists(select from public.order_documents d join public.order_imports i on i.id=d.import_id
          where d.order_id=existing.id and i.file_hash=p_hash and d.storage_path=i.storage_path
          and d.source_page::text=row->>'source_page' and d.source_region::text=row->>'source_region') then
        pending_reason:='SOURCE_NOT_VERIFIED';
      elsif (select bool_or(nullif(btrim(row->>k),'') is distinct from nullif(btrim(to_jsonb(existing)->>k),''))
          from unnest(array['pedido','cliente','artigo','artigo_descricao','sit','cor','tear','numero_peca','item','rolo_urdume','ligamento','batidas','padronagem','printed_on']) k)
        or existing.metros is distinct from (row->>'metros')::numeric then
        pending_reason:='CANONICAL_MISMATCH';
      else
        queued:=array_append(queued,existing.id);
      end if;
    end if;
   else
    insert into public.order_stage_cycles(order_id,stage,cycle_number,entered_at,entered_by,status)
    values(order_id,'PCP',1,now(),auth.uid(),'AGUARDANDO') returning id into cycle_id;
    insert into public.order_documents(order_id,import_id,storage_path,source_file_name,source_page,source_region)
    values(order_id,batch.id,p_path,p_file,(row->>'source_page')::int,(row->>'source_region')::int);
    insert into public.order_events(order_id,cycle_id,event_type,new_values,performed_by)
    values(order_id,cycle_id,'IMPORTAÇÃO',jsonb_build_object('etapa','PCP','arquivo',p_file),auth.uid());
    status='criada'; batch.created_count=batch.created_count+1;
    if jsonb_typeof(row->'review_corrections')='object' and octet_length((row->'review_corrections')::text)<=10000 then
      insert into ecosimple_private.review_source_corrections(order_id,source_import_id,evidence)
      values(order_id,batch.id,row->'review_corrections');
    end if;
    if enabled then
      if row->>'op_number' ~ '^[0-9]{15}$' then queued:=array_append(queued,order_id);
      else pending_reason:='CODE_NOT_ATTESTABLE'; end if;
    end if;
   end if;
  exception when others then status='erro'; detail=SQLERRM; amount=0; batch.error_count=batch.error_count+1;
  end;
  if enabled and pending_reason is not null and status in ('criada','duplicada') then
    insert into ecosimple_private.review_integration_pending(source_import_id,codigo_barras,reason)
    values(batch.id,row->>'op_number',pending_reason) on conflict do nothing;
  end if;
  result=result || jsonb_build_array(jsonb_build_object('op',row->>'op_number','status',status,'detail',detail,'metros',coalesce(amount,0)));
 end loop;
 update public.order_imports set status='FINALIZADO',created_count=batch.created_count,duplicate_count=batch.duplicate_count,error_count=batch.error_count where id=batch.id;
 if enabled and cardinality(queued)>0 then
   if ecosimple_private.review_enqueue(batch.id,'live_import',queued,auth.uid()) is null then
     raise exception 'Não foi possível enfileirar a importação para a Revisão.';
   end if;
 end if;
 insert into ecosimple_private.review_import_retries(storage_path,input_hash,result) values(p_path,submitted_hash,result);
 return result;
end $$;
