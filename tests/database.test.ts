import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import {PGlite} from '@electric-sql/pglite'
import {pg_trgm} from '@electric-sql/pglite/contrib/pg_trgm'

test('migrações, permissões, fluxo e indicadores',async()=>{
 const db=new PGlite({extensions:{pg_trgm}})
 try{
  await db.exec(`
   create role anon;create role authenticated;create role service_role;create schema auth;create schema storage;create schema extensions;
   grant usage on schema auth,storage to authenticated;
   create table auth.users(id uuid primary key);
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]);
   create table storage.objects(id int generated always as identity,name text,bucket_id text);
   alter table storage.objects enable row level security;
   grant select,insert on storage.objects to authenticated;
   create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
   create publication supabase_realtime;
  `)
  for(const name of (await readdir('supabase/migrations')).sort())await db.exec(await readFile('supabase/migrations/'+name,'utf8'))
  const admin='00000000-0000-0000-0000-000000000001', reader='00000000-0000-0000-0000-000000000002', inactive='00000000-0000-0000-0000-000000000003'
  await db.exec(`insert into auth.users values('${admin}'),('${reader}'),('${inactive}');
   insert into profiles(id,full_name,role,active) values('${admin}','Administrador','ADMINISTRADOR',true),('${reader}','Consulta','CONSULTA',true),('${inactive}','Inativo','PCP',false);
   insert into storage.objects(name,bucket_id) values('${admin}/op.pdf','ecosimple-orders');
   set role authenticated;set request.jwt.claim.sub='${admin}';`)
  const row={op_number:'000001',pedido:'00009999',cliente:'Microdata',artigo:'A-1',sit:'002',cor:'0001',metros:10.5,delivery_date:'2099-01-01',source_page:1,source_region:1}
  const imported=await db.query('select eco_confirm_import($1,$2,$3,$4,$5) result',['op.pdf','a'.repeat(64),admin+'/op.pdf',JSON.stringify([row,row,{...row,op_number:'X'},{...row,op_number:'000002'}]),4])
  assert.deepEqual(imported.rows[0].result.map(r=>r.status),['criada','duplicada','erro','criada'])
  const id=(await db.query("select id from production_orders where op_number='000001'")).rows[0].id
  let version=1
  const action=(name,data,v=version)=>db.query('select eco_action($1,$2,$3,$4)',[id,v,name,JSON.stringify(data)])
  const ok=async(name,data)=>{await db.query('select eco_action($1,$2,$3,$4)',[id,version,name,JSON.stringify(data)]);version++}
  const move=(stage,reason)=>ok('move',{stage,reason})
  await db.exec(`set request.jwt.claim.sub='${reader}'`)
  await assert.rejects(action('move',{stage:'SEPARAÇÃO'}),/Sem permissão/)
  await assert.rejects(db.exec("update production_orders set current_stage='SEPARAÇÃO'"),/permission denied/)
  await assert.rejects(db.exec("update profiles set role='ADMINISTRADOR'"),/permission denied/)
  await db.exec(`set request.jwt.claim.sub='${inactive}'`)
  assert.equal((await db.query('select * from production_orders')).rows.length,0)
  assert.equal((await db.query('select * from storage.objects')).rows.length,0)
  await assert.rejects(action('start',{}),/Acesso não autorizado/)
  await db.exec(`set request.jwt.claim.sub='${admin}'`)
  await move('SEPARAÇÃO')
  assert.equal((await db.query('select operational_status from production_orders where id=$1',[id])).rows[0].operational_status,'EM_PROCESSO')
  await assert.rejects(action('move',{stage:'ENGRUPAGEM'},1),/atualizada/)
  await move('ENGRUPAGEM')
  await assert.rejects(action('move',{stage:'PUXAR'}),/Inicie/)
  for(let i=0;i<2;i++){await move('SEPARAÇÃO','Revisar');await move('ENGRUPAGEM')}
  for(const stage of ['PUXAR','PRODUÇÃO','SALA DE PANO']){await ok('start',{});await move(stage)}
  await assert.rejects(action('start',{}),/Selecione/)
  await ok('start',{finishing:'COM'})
  await assert.rejects(action('move',{stage:'EXPEDIÇÃO'}),/Transição inválida/)
  await move('ACABAMENTO EXTERNO')
  await ok('external',{supplier:'Fornecedor',expected:'2026-01-01'})
  await ok('start',{})
  await ok('external',{supplier:'Fornecedor',returned:'2026-11-13'})
  await move('REVISÃO');await ok('start',{});await move('EXPEDIÇÃO')
  await ok('observe',{text:'Registrada'})
  const orders=(await db.query("select eco_orders('{\"search\":\"000001\"}') result")).rows[0].result
  assert.equal(orders.total,1);assert.equal(orders.rows[0].observation_count,1);assert.equal(orders.rows[0].rework_count,2)
  const stats=(await db.query('select eco_indicators(null,null) result')).rows[0].result
  assert.equal(stats.summary.Concluídas,1);assert.equal(stats.summary['Metros concluídos'],10.5)
  assert.equal(stats.summary['Conclusão no prazo (%)'],100)
  const shipping=async(filter={})=>(await db.query('select eco_orders($1,0,24) result',[JSON.stringify({stage:'EXPEDIÇÃO',shippingPeriod:'30',...filter})])).rows[0].result
  assert.equal((await shipping()).total,1)
  assert.equal((await shipping({hideDone:true})).total,0)
  await db.exec("reset role")
  await db.query("update production_orders set completed_at=(((now() at time zone 'America/Sao_Paulo')::date - 45)::timestamp at time zone 'America/Sao_Paulo') where id=$1",[id])
  await db.exec("set role authenticated")
  assert.equal((await shipping()).total,0)
  assert.equal((await shipping({shippingPeriod:'60'})).total,1)
  assert.equal((await shipping({shippingPeriod:'all'})).total,1)
  const localDate=(await db.query("select ((now() at time zone 'America/Sao_Paulo')::date - 45)::text as local_day")).rows[0].local_day
  assert.equal((await shipping({shippingPeriod:'custom',shippingFrom:localDate,shippingTo:localDate})).total,1)
  assert.equal((await shipping({shippingPeriod:'custom',shippingFrom:'',shippingTo:''})).total,0)
  assert.equal((await shipping({shippingPeriod:'all',search:'missing'})).total,0)
  await move('SALA DE PANO','Reabrir para inspeção')
  await ok('start',{finishing:'SEM'});await move('EXPEDIÇÃO')
  const cycles=await db.query("select count(*) total from order_stage_cycles where order_id=$1 and stage='SEPARAÇÃO'",[id])
  assert.equal(Number(cycles.rows[0].total),3)
  await db.exec(`reset role;
   with inserted as (
    insert into production_orders(op_number,pedido,cliente,artigo,sit,cor,metros,delivery_date,original_delivery_date,created_by)
    select '555' || n,'TEST','Teste','Teste','0','0',1,'2099-01-01','2099-01-01','${admin}'
    from generate_series(1,1000) n returning id
   ) insert into order_stage_cycles(order_id,stage,cycle_number,entered_at,entered_by,status)
     select id,'PCP',1,now(),'${admin}','AGUARDANDO' from inserted;
   set role authenticated;`)
  const first=(await db.query("select eco_orders('{\"stage\":\"PCP\"}',0,24) result")).rows[0].result
  const second=(await db.query("select eco_orders('{\"stage\":\"PCP\"}',24,24) result")).rows[0].result
  const production=(await db.query('select eco_orders($1,0,24) result',[JSON.stringify({stage:'PCP',shippingPeriod:'30'})])).rows[0].result
  assert.equal(production.total,1001)
  assert.equal(first.total,1001)
  assert.equal(first.rows.length,24)
  assert.equal(second.rows.length,24)
  assert.ok(second.rows.every(o=>first.rows.every(p=>p.id!==o.id)))

  const syncPath=admin+'/integracao.pdf'
  await db.exec(`reset role; update ecosimple_private.review_integration_settings
   set enqueue_enabled=true,dispatch_enabled=true,dry_run=false,backfill_enabled=true;
   insert into storage.objects(name,bucket_id) values('${syncPath}','ecosimple-orders'); set role authenticated;`)
  const integrated={...row,op_number:'000000000000001'}
  await db.query('select eco_confirm_import($1,$2,$3,$4,$5)', ['integracao.pdf','b'.repeat(64),syncPath,
    JSON.stringify([integrated,{...row,op_number:'erro'}]),2])
  await assert.rejects(db.query('select eco_review_claim()'),/permission denied/)
  await db.exec('reset role; set role service_role')
  const leased=(await db.query('select eco_review_claim() job')).rows[0].job
  assert.equal(JSON.parse(leased.manifest_wire).items.length,1)
  assert.equal(JSON.parse(leased.manifest_wire).items[0].codigo_barras,integrated.op_number)
  assert.equal((await db.query('select eco_review_claim() job')).rows[0].job,null)
  const finish='select eco_review_finish($1,$2,$3,$4,$5) finished'
  assert.equal((await db.query(finish,[leased.id,crypto.randomUUID(),'retry','NETWORK',null])).rows[0].finished,false)
  assert.equal((await db.query(finish,[leased.id,leased.lease_token,'retry','NETWORK',null])).rows[0].finished,true)
  await db.exec('reset role; set role authenticated')
  const filter=JSON.stringify({code:integrated.op_number})
  const history=(await db.query('select eco_review_history() data')).rows[0].data
  assert.equal(history.rows[0].state,'retry')
  const selection=(await db.query('select eco_review_backfill_preview($1) data',[filter])).rows[0].data
  assert.equal(selection.total,1)
  const approval=(await db.query('select eco_review_backfill_prepare($1,$2,$3) data',
    [filter,[selection.rows[0].order_id],'Teste de seleção'])).rows[0].data
  const queued=(await db.query('select eco_review_backfill_confirm($1) events',[approval.id])).rows[0].events
  assert.equal(queued.length,1)
  assert.deepEqual((await db.query('select eco_review_backfill_confirm($1) events',[approval.id])).rows[0].events,queued)
  await db.exec('reset role; set role service_role')
  const backfill=(await db.query('select eco_review_claim() job')).rows[0].job
  assert.equal(backfill.id,queued[0])
  await db.query("reset role")
  await db.query("update ecosimple_private.integration_outbox set lease_until=now()-interval '1 second' where id=$1",[backfill.id])
  await db.exec('set role service_role')
  const reclaimed=(await db.query('select eco_review_claim() job')).rows[0].job
  assert.equal(reclaimed.id,backfill.id)
  assert.notEqual(reclaimed.lease_token,backfill.lease_token)
  assert.equal((await db.query(finish,[backfill.id,backfill.lease_token,'retry','NETWORK',null])).rows[0].finished,false)
  assert.equal((await db.query(finish,[reclaimed.id,reclaimed.lease_token,'dead_letter','HTTP_401',null])).rows[0].finished,true)
  await db.query('select eco_review_monitor()')
  await db.exec('reset role; set role authenticated')
  assert.deepEqual((await db.query('select eco_review_health() health')).rows[0].health.alerts,['CREDENTIALS','DEAD_LETTER'])
  await assert.rejects(db.query('select eco_review_monitor()'),/permission denied/)
  await db.exec(`reset role;
   create function ecosimple_private.test_abort_import() returns trigger language plpgsql as $$begin raise exception 'INJECTED'; end$$;
   create trigger test_abort_import before insert on ecosimple_private.review_import_retries
   for each row execute function ecosimple_private.test_abort_import();
   insert into storage.objects(name,bucket_id) values('${admin}/atomic.pdf','ecosimple-orders'); set role authenticated;`)
  await assert.rejects(db.query('select eco_confirm_import($1,$2,$3,$4,$5)', ['atomic.pdf','c'.repeat(64),admin+'/atomic.pdf',
    JSON.stringify([{...integrated,op_number:'000000000000002'}]),1]),/INJECTED/)
  await db.exec('reset role')
  assert.equal((await db.query("select count(*)::int total from public.production_orders where op_number='000000000000002'")).rows[0].total,0)
  assert.equal((await db.query("select count(*)::int total from ecosimple_private.integration_outbox where pdf_hash=repeat('c',64)")).rows[0].total,0)
 }finally{await db.close()}
})



