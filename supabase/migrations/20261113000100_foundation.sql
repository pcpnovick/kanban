create schema ecosimple_private;
create extension if not exists pg_trgm with schema extensions;
create type public.eco_stage as enum ('PCP','SEPARAÇÃO','ENGRUPAGEM','PUXAR','PRODUÇÃO','SALA DE PANO','ACABAMENTO EXTERNO','REVISÃO','EXPEDIÇÃO');
create type public.eco_role as enum ('ADMINISTRADOR','PCP','SUPERVISOR','OPERADOR','CONSULTA');
create table public.profiles (
 id uuid primary key references auth.users, full_name text not null, role public.eco_role not null,
 active boolean not null default true, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.user_sector_permissions (
 id bigint generated always as identity primary key, user_id uuid not null references public.profiles,
 stage public.eco_stage not null, can_view boolean not null, can_start boolean not null, can_move boolean not null,
 created_at timestamptz not null default now(), unique(user_id, stage)
);
create table public.production_orders (
 id uuid primary key default gen_random_uuid(), op_number text not null unique check (op_number ~ '^[0-9]{1,40}$'),
 pedido text not null, cliente text not null, artigo text not null, artigo_descricao text, sit text not null, cor text not null, tear text,
 metros numeric(14,3) not null check (metros >= 0), numero_peca text, item text, rolo_urdume text, ligamento text, batidas text, padronagem text, printed_on date,
 delivery_date date not null, original_delivery_date date not null, completion_deadline date,
 current_stage public.eco_stage not null default 'PCP', operational_status text not null default 'AGUARDANDO' check (operational_status in ('AGUARDANDO','EM_PROCESSO','CONCLUIDO')),
 finishing_type text check (finishing_type in ('COM','SEM')), has_rework boolean not null default false, rework_count integer not null default 0,
 priority text not null default 'NORMAL' check(priority in ('NORMAL','ALTA')), created_by uuid not null references public.profiles,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(), completed_at timestamptz, version integer not null default 1,
 check ((current_stage='EXPEDIÇÃO') = (completed_at is not null) and (operational_status='CONCLUIDO') = (completed_at is not null))
);
create table public.order_stage_cycles (
 id uuid primary key default gen_random_uuid(), order_id uuid not null references public.production_orders, stage public.eco_stage not null,
 cycle_number integer not null, entered_at timestamptz not null, entered_by uuid not null references public.profiles,
 started_at timestamptz, started_by uuid references public.profiles, exited_at timestamptz, exited_by uuid references public.profiles,
 exit_reason text, status text not null, unique(order_id,stage,cycle_number)
);
create unique index eco_one_open_cycle on public.order_stage_cycles(order_id) where exited_at is null;
create table public.order_movements (
 id bigint generated always as identity primary key, order_id uuid not null references public.production_orders,
 origin_stage public.eco_stage not null, destination_stage public.eco_stage not null, from_cycle_id uuid not null references public.order_stage_cycles,
 to_cycle_id uuid not null references public.order_stage_cycles, moved_by uuid not null references public.profiles,
 moved_at timestamptz not null default now(), movement_type text not null, reason text
);
create table public.order_events (
 id bigint generated always as identity primary key, order_id uuid not null references public.production_orders, cycle_id uuid references public.order_stage_cycles,
 event_type text not null, old_values jsonb, new_values jsonb, performed_by uuid not null references public.profiles, created_at timestamptz not null default now(), notes text
);
create table public.order_observations (
 id bigint generated always as identity primary key, order_id uuid not null references public.production_orders, cycle_id uuid not null references public.order_stage_cycles,
 stage public.eco_stage not null, content text not null, created_by uuid not null references public.profiles, created_at timestamptz not null default now()
);
create table public.order_imports (
 id uuid primary key default gen_random_uuid(), file_name text not null, file_hash text not null, storage_path text not null unique,
 imported_by uuid not null references public.profiles, imported_at timestamptz not null default now(), status text not null,
 detected_count integer not null, created_count integer not null default 0, duplicate_count integer not null default 0, error_count integer not null default 0
);
create table public.order_documents (
 id bigint generated always as identity primary key, order_id uuid not null references public.production_orders,
 import_id uuid not null references public.order_imports, storage_path text not null, source_file_name text not null,
 source_page integer not null, source_region integer not null, created_at timestamptz not null default now()
);
create table public.external_finishing (
 id bigint generated always as identity primary key, order_id uuid not null references public.production_orders,
 cycle_id uuid not null unique references public.order_stage_cycles, supplier_name text, sent_at date, expected_return_at date, returned_at date, notes text
);
create table public.delivery_date_history (
 id bigint generated always as identity primary key, order_id uuid not null references public.production_orders, previous_date date not null, new_date date not null,
 changed_by uuid not null references public.profiles, changed_at timestamptz not null default now(), reason text not null
);
create table public.audit_logs (
 id bigint generated always as identity primary key, actor_id uuid not null references public.profiles, entity_type text not null,
 entity_id text not null, action text not null, before_data jsonb, after_data jsonb, created_at timestamptz not null default now()
);
create table public.eco_settings (id boolean primary key default true check (id), near_days integer not null check (near_days between 0 and 365));
insert into public.eco_settings values(true,2);
create index eco_search_pedido on public.production_orders using gin (pedido extensions.gin_trgm_ops);
create index eco_search_cliente on public.production_orders using gin (cliente extensions.gin_trgm_ops);
create index eco_search_artigo on public.production_orders using gin (artigo extensions.gin_trgm_ops);
create index eco_search_op_number on public.production_orders using gin (op_number extensions.gin_trgm_ops);
create index eco_orders_delivery_date on public.production_orders(delivery_date);
create index eco_orders_current_stage on public.production_orders(current_stage);
create index eco_orders_operational_status on public.production_orders(operational_status);
create index eco_orders_completed_at on public.production_orders(completed_at);
create index eco_orders_created_at on public.production_orders(created_at);
create index eco_order_events_order on public.order_events(order_id);
create index eco_order_movements_order on public.order_movements(order_id);
create index eco_order_observations_order on public.order_observations(order_id);
create index eco_order_documents_order on public.order_documents(order_id);
create index eco_external_finishing_order on public.external_finishing(order_id);
create index eco_delivery_date_history_order on public.delivery_date_history(order_id);
create function ecosimple_private.actor_role() returns public.eco_role language sql stable security definer set search_path='' as $$
 select role from public.profiles where id=auth.uid() and active
$$;
create function ecosimple_private.allowed(p_stage public.eco_stage, action text) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(case (select ecosimple_private.actor_role())
 when 'ADMINISTRADOR' then true when 'SUPERVISOR' then true
 when 'PCP' then action='view' or (p_stage='PCP' and action='move')
 when 'CONSULTA' then action='view'
 when 'OPERADOR' then exists(select 1 from public.user_sector_permissions p where p.user_id=auth.uid() and p.stage=p_stage and p.can_view
  and case action when 'start' then p.can_start when 'move' then p.can_move else action in ('view','note') end)
 else false end,false)
$$;
create function ecosimple_private.order_visible(p_id uuid) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select ecosimple_private.allowed(current_stage,'view') from public.production_orders where id=p_id),false)
$$;
revoke all on schema ecosimple_private from public, anon, authenticated;
grant usage on schema ecosimple_private to authenticated;
revoke all on all functions in schema ecosimple_private from public, anon, authenticated;
grant execute on function ecosimple_private.actor_role(), ecosimple_private.allowed(public.eco_stage,text), ecosimple_private.order_visible(uuid) to authenticated;
alter table public.profiles enable row level security;
revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
create policy eco_read on public.profiles for select to authenticated using (id=auth.uid() or (select ecosimple_private.actor_role())='ADMINISTRADOR');
alter table public.user_sector_permissions enable row level security;
revoke all on public.user_sector_permissions from public, anon, authenticated;
grant select on public.user_sector_permissions to authenticated;
create policy eco_read on public.user_sector_permissions for select to authenticated using (user_id=auth.uid() or (select ecosimple_private.actor_role())='ADMINISTRADOR');
alter table public.production_orders enable row level security;
revoke all on public.production_orders from public, anon, authenticated;
grant select on public.production_orders to authenticated;
create policy eco_read on public.production_orders for select to authenticated using (ecosimple_private.allowed(current_stage,'view'));
alter table public.order_stage_cycles enable row level security;
revoke all on public.order_stage_cycles from public, anon, authenticated;
grant select on public.order_stage_cycles to authenticated;
create policy eco_read on public.order_stage_cycles for select to authenticated using (ecosimple_private.order_visible(order_id));
alter table public.order_movements enable row level security;
revoke all on public.order_movements from public, anon, authenticated;
grant select on public.order_movements to authenticated;
create policy eco_read on public.order_movements for select to authenticated using (ecosimple_private.order_visible(order_id));
alter table public.order_events enable row level security;
revoke all on public.order_events from public, anon, authenticated;
grant select on public.order_events to authenticated;
create policy eco_read on public.order_events for select to authenticated using (ecosimple_private.order_visible(order_id));
alter table public.order_observations enable row level security;
revoke all on public.order_observations from public, anon, authenticated;
grant select on public.order_observations to authenticated;
create policy eco_read on public.order_observations for select to authenticated using (ecosimple_private.order_visible(order_id));
alter table public.order_documents enable row level security;
revoke all on public.order_documents from public, anon, authenticated;
grant select on public.order_documents to authenticated;
create policy eco_read on public.order_documents for select to authenticated using (ecosimple_private.order_visible(order_id));
alter table public.external_finishing enable row level security;
revoke all on public.external_finishing from public, anon, authenticated;
grant select on public.external_finishing to authenticated;
create policy eco_read on public.external_finishing for select to authenticated using (ecosimple_private.order_visible(order_id));
alter table public.delivery_date_history enable row level security;
revoke all on public.delivery_date_history from public, anon, authenticated;
grant select on public.delivery_date_history to authenticated;
create policy eco_read on public.delivery_date_history for select to authenticated using (ecosimple_private.order_visible(order_id));
alter table public.order_imports enable row level security;
revoke all on public.order_imports from public, anon, authenticated;
grant select on public.order_imports to authenticated;
create policy eco_read on public.order_imports for select to authenticated using (imported_by=auth.uid() or (select ecosimple_private.actor_role())='ADMINISTRADOR');
alter table public.audit_logs enable row level security;
revoke all on public.audit_logs from public, anon, authenticated;
grant select on public.audit_logs to authenticated;
create policy eco_read on public.audit_logs for select to authenticated using ((select ecosimple_private.actor_role())='ADMINISTRADOR');
alter table public.eco_settings enable row level security;
revoke all on public.eco_settings from public, anon, authenticated;
grant select on public.eco_settings to authenticated;
create policy eco_read on public.eco_settings for select to authenticated using ((select ecosimple_private.actor_role()) is not null);
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 values ('ecosimple-orders','ecosimple-orders',false,26214400,array['application/pdf']);
create policy eco_pdf_upload on storage.objects for insert to authenticated with check (
 bucket_id='ecosimple-orders' and (storage.foldername(name))[1]=(select auth.uid())::text
 and (select ecosimple_private.actor_role()) in ('PCP','ADMINISTRADOR'));
create policy eco_pdf_read on storage.objects for select to authenticated using (
 bucket_id='ecosimple-orders' and exists(select 1 from public.order_documents d where d.storage_path=name));
alter publication supabase_realtime add table public.production_orders;
