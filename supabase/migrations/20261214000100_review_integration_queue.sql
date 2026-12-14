create table ecosimple_private.review_integration_settings (
  singleton boolean primary key default true check (singleton),
  enqueue_enabled boolean not null default false,
  dispatch_enabled boolean not null default false,
  backfill_enabled boolean not null default false,
  dry_run boolean not null default true,
  last_worker_at timestamptz
);
insert into ecosimple_private.review_integration_settings default values;

create table ecosimple_private.integration_outbox (
  id uuid primary key default gen_random_uuid(),
  event_key text unique not null,
  source_import_id uuid not null references public.order_imports(id),
  source_kind text not null check (source_kind in ('live_import','backfill')),
  manifest jsonb not null,
  manifest_hash text not null check (manifest_hash ~ '^[0-9a-f]{64}$'),
  storage_path text not null,
  pdf_hash text not null check (pdf_hash ~ '^[0-9a-f]{64}$'),
  state text not null default 'pending' check (state in ('pending','processing','retry','synced','conflict','dead_letter','paused')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  error_code text,
  receipt jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at timestamptz,
  check ((state='processing') = (lease_until is not null and lease_token is not null))
);
create index review_outbox_ready_idx on ecosimple_private.integration_outbox(next_attempt_at,id) where state in ('pending','retry');
create index review_outbox_lease_idx on ecosimple_private.integration_outbox(lease_until,id) where state='processing';
create index review_outbox_import_idx on ecosimple_private.integration_outbox(source_import_id);

create table ecosimple_private.integration_attempts (
  id bigint generated always as identity primary key,
  event_id uuid not null references ecosimple_private.integration_outbox(id),
  attempt integer not null,
  correlation_id uuid not null,
  action text not null check (action in ('claim','expired','finish','requeue')),
  outcome text,
  error_code text,
  operator_id uuid references public.profiles(id),
  reason text,
  occurred_at timestamptz not null default now()
);
create table ecosimple_private.review_source_corrections (
  order_id uuid primary key references public.production_orders(id),
  source_import_id uuid not null references public.order_imports(id),
  evidence jsonb not null check (jsonb_typeof(evidence)='object')
);
create index review_attempts_event_idx on ecosimple_private.integration_attempts(event_id,id);

alter table ecosimple_private.review_integration_settings enable row level security;
alter table ecosimple_private.integration_outbox enable row level security;
alter table ecosimple_private.integration_attempts enable row level security;
alter table ecosimple_private.review_source_corrections enable row level security;
revoke all on ecosimple_private.review_integration_settings,ecosimple_private.integration_outbox,ecosimple_private.integration_attempts from public,anon,authenticated,service_role;
revoke all on ecosimple_private.review_source_corrections from public,anon,authenticated,service_role;

create function public.eco_review_claim()
returns jsonb language plpgsql security definer set search_path='' as $$
declare job ecosimple_private.integration_outbox;
begin
  update ecosimple_private.review_integration_settings set last_worker_at=now()
  where last_worker_at is null or last_worker_at<now()-interval '30 seconds';
  if not exists(select from ecosimple_private.review_integration_settings where dispatch_enabled and not dry_run) then return null; end if;
  -- A single global worker slot keeps parsing bounded across concurrent Cron calls.
  if not pg_try_advisory_xact_lock(611011,1) then return null; end if;
  if exists(select from ecosimple_private.integration_outbox where state='processing' and lease_until>now()) then return null; end if;
  select * into job from ecosimple_private.integration_outbox
  where (state='processing' and lease_until<=now()) or (state in ('pending','retry') and next_attempt_at<=now())
  order by case when state='processing' then lease_until else next_attempt_at end,id
  for update skip locked limit 1;
  if not found then return null; end if;
  if job.state='processing' then
    insert into ecosimple_private.integration_attempts(event_id,attempt,correlation_id,action,error_code)
    values(job.id,job.attempts,job.lease_token,'expired','LEASE_EXPIRED');
  end if;
  if job.attempts>=10 then
    update ecosimple_private.integration_outbox set state='dead_letter', error_code='ATTEMPTS_EXHAUSTED',
      lease_until=null,lease_token=null,updated_at=now() where id=job.id;
    return null;
  end if;
  update ecosimple_private.integration_outbox set state='processing',attempts=attempts+1,
    lease_until=now()+interval '3 minutes',lease_token=gen_random_uuid(),updated_at=now()
  where id=job.id returning * into job;
  insert into ecosimple_private.integration_attempts(event_id,attempt,correlation_id,action)
  values(job.id,job.attempts,job.lease_token,'claim');
  return (to_jsonb(job)-'manifest')||jsonb_build_object('manifest_wire',job.manifest::text);
end $$;

create function public.eco_review_finish(p_id uuid,p_lease uuid,p_state text,p_code text,p_receipt jsonb,p_retry_after int default 0)
returns boolean language plpgsql security definer set search_path='' as $$
declare job ecosimple_private.integration_outbox; backoff int;
begin
  if p_state not in ('retry','dead_letter','conflict','synced') or
     (p_code is not null and p_code !~ '^[A-Z0-9_]{1,48}$') then raise exception 'INVALID_RESULT'; end if;
  select * into job from ecosimple_private.integration_outbox where id=p_id and state='processing'
  and lease_token=p_lease and lease_until>now() for update;
  if not found then return false; end if;
  if p_state in ('synced','conflict') and (p_receipt->>'event_id' is distinct from job.id::text or
      p_receipt->>'manifest_hash' is distinct from job.manifest_hash or p_receipt->>'pdf_hash' is distinct from job.pdf_hash)
  then raise exception 'INVALID_RECEIPT'; end if;
  if p_state='retry' and job.attempts>=10 then p_state:='dead_letter'; end if;
  backoff:=greatest((array[60,120,300,900,1800,3600])[least(job.attempts,6)]+floor(random()*20)::int,
    least(greatest(coalesce(p_retry_after,0),0),86400));
  update ecosimple_private.integration_outbox set state=p_state,error_code=p_code,receipt=p_receipt,
    lease_token=null,lease_until=null,next_attempt_at=now()+make_interval(secs=>backoff),updated_at=now(),
    synced_at=case when p_state in ('synced','conflict') then now() end where id=job.id;
  insert into ecosimple_private.integration_attempts(event_id,attempt,correlation_id,action,outcome,error_code)
  values(job.id,job.attempts,p_lease,'finish',p_state,p_code);
  return true;
end $$;

revoke all on function public.eco_review_claim(),public.eco_review_finish(uuid,uuid,text,text,jsonb,int) from public,anon,authenticated;
grant execute on function public.eco_review_claim(),public.eco_review_finish(uuid,uuid,text,text,jsonb,int) to service_role;

create function ecosimple_private.review_enqueue(p_import uuid,p_kind text,p_orders uuid[],p_actor uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare source public.order_imports; items jsonb; event uuid:=gen_random_uuid(); body jsonb; key text; size_bytes bigint;
begin
  select * into strict source from public.order_imports where id=p_import;
  select jsonb_agg(jsonb_build_object('source_order_id',o.id,'codigo_barras',o.op_number,
     'source_page',d.source_page,'source_region',d.source_region,
     'confirmed_fields',jsonb_build_object('tear',o.tear,'artigo',o.artigo,'situacao_microdata',o.sit,
       'cor',o.cor,'batidas',o.batidas,'descricao_artigo',o.artigo_descricao,'descricao_cor',o.padronagem,
       'metragem_prevista',o.metros,'rolo_urdume',nullif(btrim(o.rolo_urdume),''),'item',o.item,
       'numero_peca',o.numero_peca,'ligamento_tear',o.ligamento,'pedido',o.pedido,'cliente',o.cliente,
       'data_impressao',o.printed_on),'corrections',coalesce(c.evidence,'{}'::jsonb)) order by d.source_page,d.source_region,o.id) into items
  from public.production_orders o join lateral (
    select d.* from public.order_documents d join public.order_imports i on i.id=d.import_id
    where d.order_id=o.id and i.file_hash=source.file_hash and d.storage_path=i.storage_path
    order by (d.import_id=p_import) desc,d.id limit 1
  ) d on true
  left join ecosimple_private.review_source_corrections c on c.order_id=o.id and c.source_import_id=d.import_id
  where o.id=any(p_orders)
    and o.completed_at is null and o.op_number ~ '^[0-9]{15}$';
  if items is null then return null; end if;
  select case when to_jsonb(o)#>>'{metadata,size}' ~ '^[0-9]{1,10}$' then (to_jsonb(o)#>>'{metadata,size}')::bigint end
  into size_bytes from storage.objects o where o.bucket_id='ecosimple-orders' and o.name=source.storage_path;
  key:=p_kind||':'||p_import::text||':'||encode(sha256(convert_to(items::text,'UTF8')),'hex');
  body:=jsonb_build_object('schema_version',1,'event_id',event,'source_project','dbtoakjitjbddfjyknaj',
    'source_import_id',p_import,'source_kind',p_kind,'source_actor_id',p_actor,
    'occurred_at',source.imported_at,'file',jsonb_build_object('name',source.file_name,'sha256',source.file_hash,'size_bytes',size_bytes),'items',items);
  insert into ecosimple_private.integration_outbox(id,event_key,source_import_id,source_kind,manifest,manifest_hash,storage_path,pdf_hash)
  values(event,key,p_import,p_kind,body,encode(sha256(convert_to(body::text,'UTF8')),'hex'),source.storage_path,source.file_hash)
  on conflict(event_key) do nothing returning id into event;
  return coalesce(event,(select q.id from ecosimple_private.integration_outbox q where q.event_key=key));
end $$;
revoke all on function ecosimple_private.review_enqueue(uuid,text,uuid[],uuid) from public,anon,authenticated,service_role;

create index review_order_documents_import_idx on public.order_documents(import_id);
