// Executar a partir da raiz do Kanban. Usa exclusivamente dados sintéticos em memória.
import {PGlite} from '@electric-sql/pglite'
import {pg_trgm} from '@electric-sql/pglite/contrib/pg_trgm'
import {readFile,readdir} from 'node:fs/promises'
import {performance} from 'node:perf_hooks'

const actor='00000000-0000-4000-8000-000000000001'
const sizing=Number(process.env.ECO_BENCH_RECORDS??100000)
const iterations=Number(process.env.ECO_BENCH_ITERATIONS??60)
const all=(await readdir('supabase/migrations')).sort()
const setup=async integrated=>{
 const db=new PGlite({extensions:{pg_trgm}})
 await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema auth; create schema storage; create schema extensions;
 create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$select '${actor}'::uuid$$;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]);
 create table storage.objects(name text,bucket_id text);
 create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
 create publication supabase_realtime;`)
 for(const file of all.filter(name=>integrated||name<='20261127999999'))await db.exec(await readFile(`supabase/migrations/${file}`,'utf8'))
 await db.exec(`insert into auth.users values('${actor}'); insert into public.profiles(id,full_name,role) values('${actor}','Sintético','PCP');`)
 await db.query(`insert into public.production_orders(op_number,pedido,cliente,artigo,sit,cor,metros,delivery_date,original_delivery_date,created_by)
 select (600000000000000+n)::text,'TESTE','Sintético','00001','002','01',1,'2099-01-01','2099-01-01',$2
 from generate_series(1,$1::int) n`,[sizing,actor])
 if(integrated)await db.exec('update ecosimple_private.review_integration_settings set enqueue_enabled=true')
 await db.exec('analyze')
 return db
}
const baseline=await setup(false), candidate=await setup(true)
const run=async(db,index)=>{
 const path=`${actor}/${index}.pdf`
 const rows=Array.from({length:13},(_,i)=>({op_number:String(700000000000000+index*100+i),pedido:'00004031',cliente:'Sintético',
  artigo:'3306-1',artigo_descricao:'Tecido',sit:'002',cor:'09001',tear:'E00018',metros:10.5,batidas:'8,5',
  item:'1',numero_peca:'1',ligamento:'TELA',source_page:1+Math.floor(i/2),source_region:1+i%2,delivery_date:'2099-01-01'}))
 await db.query("insert into storage.objects values($1,'ecosimple-orders')",[path])
 const start=performance.now()
 const {rows:[{result}]}=await db.query('select public.eco_confirm_import($1,$2,$3,$4,$5) result',
  ['sintetico.pdf','a'.repeat(64),path,JSON.stringify(rows),13])
 if(result.some(row=>row.status!=='criada'))throw new Error('Importação sintética não confirmou todas as fichas')
 return performance.now()-start
}
const recorded=[[],[]]
try{
 for(let i=0;i<iterations+10;i++){
  const order=i%2?[1,0]:[0,1]
  for(const j of order){const elapsed=await run([baseline,candidate][j],i);if(i>=10)recorded[j].push(elapsed)}
 }
 const stats=recorded.map(series=>{
  const ordered=series.sort((a,b)=>a-b)
  return Object.fromEntries([50,95,99].map(p=>[`p${p}`,Number(ordered[Math.ceil(ordered.length*p/100)-1].toFixed(2))]))
 })
 console.log(JSON.stringify({sizing,iterations,itemsPerImport:13,unit:'ms',baseline:stats[0],candidate:stats[1],
  p95ChangePercent:Number(((stats[1].p95/stats[0].p95-1)*100).toFixed(1))},null,2))
}finally{await baseline.close();await candidate.close()}
