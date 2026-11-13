import {useEffect,useState} from 'react'
import {ArrowRight,X,FileText} from 'lucide-react'
import {BarChart,Bar,CartesianGrid,XAxis,YAxis,Tooltip,Legend,LabelList,ResponsiveContainer} from 'recharts'
import {db,rpc} from './db'
import {day,time,message,metres,nextStage,stages,roles} from './domain'
import type {Order,Profile,Stage,Role,Permission} from './domain'
import type {Person,OrderPage} from './main'

type EventRow={id:number;order_id:string;event_type:string;created_at:string;performed_by:string;notes:string|null;old_values:Record<string,unknown>|null;new_values:Record<string,unknown>|null}
type DetailOrder=Order & {numero_peca:string;item:string;rolo_urdume:string;ligamento:string;batidas:string;padronagem:string;printed_on:string}
const names=(people:Person[],id?:string|null)=>people.find(p=>p.id===id)?.full_name||'—'
function useLoad<T>(load:()=>Promise<T>,keys:unknown[]){
 const [data,setData]=useState<T|null>(null)
 const [error,setError]=useState('')
 useEffect(()=>{let current=true;setError('');load().then(d=>{if(current)setData(d)}).catch(e=>{if(current)setError(message(e))});return()=>{current=false}},keys)
 return {data,error}
}
function Timeline({events,people,open}:{events:EventRow[];people:Person[];open?:(id:string)=>void}){
 return events.length?<ol className="timeline">{events.map(e=><li key={e.id}><strong>{e.event_type}</strong>
 {open&&<button className="link" onClick={()=>open(e.order_id)}>Abrir OP</button>}
 <small>{time(e.created_at)} · {names(people,e.performed_by)}</small>
 <p>{[e.old_values?.current_stage,e.new_values?.current_stage??e.new_values?.etapa].filter(Boolean).filter((v,i,a)=>i===0||v!==a[0]).join(' → ')}</p>
 {e.event_type==='PRAZO ALTERADO'&&<p>{day(String(e.old_values?.delivery_date))} → {day(String(e.new_values?.delivery_date))}</p>}
 {e.notes&&<p>{e.notes}</p>}</li>)}</ol>:<p className="empty">Nenhum evento no período.</p>
}
function Period({from,to,setFrom,setTo}:{from:string;to:string;setFrom:(v:string)=>void;setTo:(v:string)=>void}){
 return <><label>Data inicial <input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>Data final <input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label></>
}
function eventPeriod(query:any,from:string,to:string){
 if(from)query=query.gte('created_at',from+'T00:00:00-03:00')
 if(to)query=query.lte('created_at',to+'T23:59:59.999999-03:00')
 return query
}
export function HistoryView({people,revision,open}:{people:Person[];revision:number;open:(id:string)=>void}){
 const [from,setFrom]=useState(''),[to,setTo]=useState(''),[offset,setOffset]=useState(0)
 const {data,error}=useLoad<EventRow[]>(async()=>{
  const {data,error}=await eventPeriod(db!.from('order_events').select('*').order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+29),from,to)
  if(error)throw error;return data
 },[from,to,offset,revision])
 return <section className="stack"><div className="toolbar"><Period from={from} to={to} setFrom={v=>{setFrom(v);setOffset(0)}} setTo={v=>{setTo(v);setOffset(0)}}/></div>
 <div className="panel padded">{error?<p className="alert">{error}</p>:data?<Timeline events={data} people={people} open={open}/>:<p>Carregando histórico…</p>}
 <div className="pager"><button disabled={!offset} onClick={()=>setOffset(n=>n-30)}>Anterior</button><button disabled={data?.length!==30} onClick={()=>setOffset(n=>n+30)}>Próxima</button></div></div></section>
}
type DetailProps={id:string;revision:number;people:Person[];profile:Profile;online:boolean;can:(stage:Stage,action:'move'|'start'|'note')=>boolean;close:()=>void;move:(order:Order,stage:Stage)=>Promise<void>;refresh:()=>void}
export function Details({id,revision,people,profile,online,can,close,move,refresh}:DetailProps){
 const [tab,setTab]=useState('Dados')
 const [from,setFrom]=useState(''),[to,setTo]=useState('')
 const [finishing,setFinishing]=useState('')
 const [back,setBack]=useState('')
 const [failure,setFailure]=useState('')
 const [busy,setBusy]=useState(false)
 const {data,error}=useLoad(async()=>{
  const queries=await Promise.all([
   db!.from('production_orders').select('*').eq('id',id).single(),
   db!.from('order_stage_cycles').select('*').eq('order_id',id).is('exited_at',null).single(),
   db!.from('order_documents').select('*').eq('order_id',id),
   eventPeriod(db!.from('order_events').select('*').eq('order_id',id).order('created_at').order('id'),from,to),
   db!.from('order_observations').select('*').eq('order_id',id).order('created_at'),
   db!.from('external_finishing').select('*').eq('order_id',id)
  ])
  for(const q of queries)if(q.error)throw q.error
  const [order,cycle,docs,events,notes,external]=queries.map(q=>q.data)
  return {order:order as DetailOrder,cycle,docs,events:events as EventRow[],notes,external}
 },[id,revision,from,to])
 useEffect(()=>{const listener=(e:KeyboardEvent)=>{if(e.key==='Escape')close()};window.addEventListener('keydown',listener);return()=>window.removeEventListener('keydown',listener)},[close])
 async function action(p_action:string,p_data:Record<string,unknown>){
  if(!data)return false
  setBusy(true);setFailure('')
  try{await rpc('eco_action',{p_id:id,p_version:data.order.version,p_action,p_data});return true}
  catch(error){setFailure(message(error));return false}
  finally{setBusy(false);refresh()}
 }
 async function pdf(path:string){
  try{
   const {data,error}=await db!.storage.from('ecosimple-orders').download(path)
   if(error)throw error
   const url=URL.createObjectURL(data)
   const link=document.createElement('a');link.href=url;link.download='OP-'+id+'.pdf';link.click()
   setTimeout(()=>URL.revokeObjectURL(url),60_000)
  }catch(error){setFailure(message(error))}
 }
 const o=data?.order
 const editable=['PCP','SUPERVISOR','ADMINISTRADOR'].includes(profile.role)
 const supervisor=['SUPERVISOR','ADMINISTRADOR'].includes(profile.role)
 const normal=o&&nextStage(o)
 const external=data?.external.find((row:any)=>row.cycle_id===data.cycle.id)
 return <div className="overlay" onClick={close}><section className="drawer" role="dialog" aria-modal="true" aria-label="Detalhes da OP" onClick={e=>e.stopPropagation()}>
 <div className="section-head"><div><small>{o?.current_stage}</small><h2>{o?'OP '+o.op_number:'Detalhes da OP'}</h2></div><button autoFocus className="icon" aria-label="Fechar detalhes" onClick={close}><X size={21}/></button></div>
 <div className="tabs">{['Dados','Processo','Histórico','Observações','Retrabalhos'].map(t=><button key={t} className={t===tab?'active':''} onClick={()=>setTab(t)}>{t}</button>)}</div>
 <div className="drawer-body">
 {(failure||error)&&<p className="alert" role="alert">{failure||error}</p>}
 {!data&&!error&&<p>Carregando OP…</p>}
 {data&&o&&!error&&<>
 {tab==='Dados'&&<>
  <dl className="facts">{Object.entries({Pedido:o.pedido,Cliente:o.cliente,Artigo:o.artigo,Descrição:o.artigo_descricao,SIT:o.sit,Cor:o.cor,Tear:o.tear,Metros:metres(o.metros),Entrega:day(o.delivery_date),'Prazo original':day(o.original_delivery_date),'Prazo na conclusão':day(o.completion_deadline),Conclusão:time(o.completed_at),Acabamento:o.finishing_type,Peça:o.numero_peca,Item:o.item,'Rolo de urdume':o.rolo_urdume,Ligamento:o.ligamento,Batidas:o.batidas,Padronagem:o.padronagem,Impressão:day(o.printed_on)}).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value||'—'}</dd></div>)}</dl>
  {data.docs.map((d:any)=><button key={d.id} onClick={()=>pdf(d.storage_path)}><FileText size={16}/> {d.source_file_name} · Página {d.source_page}, bloco {d.source_region}</button>)}
  {editable&&<><details><summary>Alterar prazo</summary><form className="form-grid" key={o.version} onSubmit={e=>{e.preventDefault();void action('deadline',Object.fromEntries(new FormData(e.currentTarget)))}}>
   <label>Novo prazo <input type="date" name="date" defaultValue={o.delivery_date} required/></label><label>Justificativa <input name="reason" required/></label><button disabled={busy||!online}>Salvar prazo</button></form></details>
  <details><summary>Corrigir dados da OP</summary><form className="form-grid" key={o.version} onSubmit={e=>{e.preventDefault();void action('edit',Object.fromEntries(new FormData(e.currentTarget)))}}>
   {([['pedido','Pedido'],['cliente','Cliente'],['artigo','Artigo'],['artigo_descricao','Descrição'],['sit','SIT'],['cor','Cor'],['tear','Tear'],['metros','Metros']] as const).map(([key,label])=><label key={key}>{label}<input name={key} defaultValue={o[key]??''} required={!['tear','artigo_descricao'].includes(key)} type={key==='metros'?'number':'text'} min={key==='metros'?0:undefined} step={key==='metros'?'0.001':undefined}/></label>)}
   <label>Prioridade<select name="priority" defaultValue={o.priority}><option>NORMAL</option><option>ALTA</option></select></label>
   <label>Justificativa<input name="reason" required/></label><button disabled={busy||!online}>Salvar correção</button></form></details></>}
 </>}
 {tab==='Processo'&&<>
  <dl className="facts"><div><dt>Situação</dt><dd>{o.operational_status.replaceAll('_',' ')}</dd></div><div><dt>Entrada</dt><dd>{time(data.cycle.entered_at)}</dd></div><div><dt>Início</dt><dd>{time(data.cycle.started_at)}</dd></div><div><dt>Responsável</dt><dd>{names(people,data.cycle.started_by||data.cycle.entered_by)}</dd></div></dl>
  {o.operational_status==='AGUARDANDO'&&o.current_stage!=='PCP'&&can(o.current_stage,'start')&&<div className="actions">{o.current_stage==='SALA DE PANO'&&<label>Acabamento<select value={finishing} onChange={e=>setFinishing(e.target.value)}><option value="">Selecione</option><option value="COM">Com acabamento externo</option><option value="SEM">Sem acabamento externo</option></select></label>}<button className="primary" disabled={busy||!online||(o.current_stage==='SALA DE PANO'&&!finishing)} onClick={()=>action('start',{finishing})}>Iniciar processo</button></div>}
  {o.current_stage==='ACABAMENTO EXTERNO'&&can(o.current_stage,'start')&&<form key={o.version} className="form-grid" onSubmit={e=>{e.preventDefault();void action('external',Object.fromEntries(new FormData(e.currentTarget)))}}>
  <label>Fornecedor <input name="supplier" defaultValue={external?.supplier_name}/></label><label>Data de envio <input name="sent" type="date" defaultValue={external?.sent_at}/></label><label>Previsão de retorno <input name="expected" type="date" defaultValue={external?.expected_return_at}/></label><label>Retorno efetivo <input name="returned" type="date" defaultValue={external?.returned_at}/></label><label>Observações<input name="notes" defaultValue={external?.notes}/></label><button disabled={!online||busy}>Salvar acabamento</button></form>}
  {can(o.current_stage,'move')&&<div className="actions">
   {normal&&(o.current_stage==='PCP'||o.operational_status==='EM_PROCESSO')&&<button className="primary" disabled={!online||busy} onClick={async()=>{setBusy(true);try{await move(o,normal)}finally{setBusy(false)}}}>Mover para {normal} <ArrowRight size={15}/></button>}
   {stages.indexOf(o.current_stage)>0&&(!o.completed_at||supervisor)&&<><select aria-label="Etapa de retorno" value={back} onChange={e=>setBack(e.target.value)}><option value="">Etapa de retorno</option>{stages.slice(0,stages.indexOf(o.current_stage)).filter(s=>supervisor||stages.indexOf(s)===stages.indexOf(o.current_stage)-1).map(s=><option key={s}>{s}</option>)}</select><button disabled={!back||!online||busy} onClick={async()=>{setBusy(true);try{await move(o,back as Stage)}finally{setBusy(false)}}}>{o.completed_at?'Reabrir':'Registrar retrabalho'}</button></>}
  </div>}
 </>}
 {(tab==='Histórico'||tab==='Retrabalhos')&&<><div className="actions"><Period from={from} to={to} setFrom={setFrom} setTo={setTo}/></div><Timeline people={people} events={data.events.filter(e=>tab==='Histórico'||['RETRABALHO','REABERTURA'].includes(e.event_type))}/></>}
 {tab==='Observações'&&<>
  {can(o.current_stage,'note')&&<form className="stack" onSubmit={async e=>{e.preventDefault();const form=e.currentTarget;if(await action('observe',Object.fromEntries(new FormData(form))))form.reset()}}><label>Nova observação <textarea name="text" required maxLength={4000}/></label><button disabled={!online||busy}>Registrar observação</button></form>}
  <ol className="timeline">{data.notes.map((n:any)=><li key={n.id}><strong>{n.stage}</strong><small>{time(n.created_at)} · {names(people,n.created_by)}</small><p>{n.content}</p></li>)}</ol>{!data.notes.length&&<p className="empty">Nenhuma observação.</p>}
 </>}
 </>}
 </div></section></div>
}
type Metrics={summary:Record<string,number|null>;stages:{stage:string;ops:number;metros:number;hours:number|null;waiting:number|null;execution:number|null;returns:number}[]}
export async function exportRows(name:string,rows:Record<string,string|number|null>[],format:'csv'|'xlsx'){
 const headers=Object.keys(rows[0]??{})
 const spreadsheetText=(v:unknown)=>typeof v==='string'&&/^[\s]*[=+\-@]/.test(v)?"'"+v:String(v??'')
 let output:Blob
 if(format==='csv'){
  const quote=(v:unknown)=>'"'+spreadsheetText(v).replaceAll('"','""')+'"'
  const lines=[headers.map(quote).join(';'),...rows.map(row=>headers.map(h=>quote(row[h])).join(';'))]
  output=new Blob(['\ufeff'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'})
 }else{
  const {Workbook}=await import('exceljs')
  const workbook=new Workbook()
  const sheet=workbook.addWorksheet('EcoSimple')
  sheet.addRow(headers)
  for(const row of rows)sheet.addRow(headers.map(h=>row[h]))
  output=new Blob([new Uint8Array(await workbook.xlsx.writeBuffer())],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})
 }
 const url=URL.createObjectURL(output)
 const anchor=document.createElement('a');anchor.href=url;anchor.download=name+'.'+format;anchor.click()
 setTimeout(()=>URL.revokeObjectURL(url),1000)
}
export function Indicators({revision}:{revision:number}){
 const [from,setFrom]=useState(''),[to,setTo]=useState(''),[failure,setFailure]=useState('')
 const {data,error}=useLoad(()=>rpc<Metrics>('eco_indicators',{p_from:from||null,p_to:to||null}),[from,to,revision])
 async function download(format:'csv'|'xlsx'){
  if(!data)return
  try{await exportRows('ecosimple-indicadores',[
   ...Object.entries(data.summary).map(([name,value])=>({Indicador:name,Valor:value,Etapa:'',Unidade:''})),
   ...data.stages.flatMap(s=>([['OPs',s.ops,'OP'],['Metros',s.metros,'m'],['Tempo médio',s.hours,'h'],['Espera',s.waiting,'h'],['Execução',s.execution,'h'],['Retornos',s.returns,'OP']] as const).map(([name,value,unit])=>({Indicador:name,Valor:value,Etapa:s.stage,Unidade:unit})))
  ],format)}catch(error){setFailure(message(error))}
 }
 return <div className="stack"><div className="toolbar"><span>Período do prazo de entrega</span><Period from={from} to={to} setFrom={setFrom} setTo={setTo}/><button disabled={!data} onClick={()=>download('csv')}>Exportar CSV</button><button disabled={!data} onClick={()=>download('xlsx')}>Excel</button></div>
 {(error||failure)&&<p className="alert">{error||failure}</p>}{!data&&!error&&<p>Carregando indicadores…</p>}
 {data&&<><div className="metrics">{Object.entries(data.summary).map(([name,value])=><article className="panel padded" key={name}><span>{name}</span><strong>{value===null?'—':metres(value)}</strong></article>)}</div>
 <section className="panel padded"><h2>OPs por etapa</h2><ResponsiveContainer width="100%" height={360}><BarChart data={data.stages} layout="vertical" margin={{right:30}}><CartesianGrid strokeDasharray="4 4"/><XAxis type="number" allowDecimals={false}/><YAxis type="category" dataKey="stage" width={132} tick={{fontSize:10}}/><Tooltip/><Bar dataKey="ops" name="OPs" fill="#26887e"><LabelList dataKey="ops" position="right"/></Bar></BarChart></ResponsiveContainer></section>
 <section className="panel table-scroll"><table><thead><tr>{['Etapa','OPs','Metros','Tempo médio (h)','Espera (h)','Execução (h)','Retornos'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{data.stages.map(s=><tr key={s.stage}><td>{s.stage}</td>{[s.ops,s.metros,s.hours,s.waiting,s.execution,s.returns].map((n,i)=><td key={i}>{n===null?'—':metres(n)}</td>)}</tr>)}</tbody></table></section></>}
 </div>
}
type AdminUser=Profile&{email:string;sectors:Permission[]}
export function Admin({me,near,refresh}:{me:Profile;near:number;refresh:()=>void}){
 const [revision,setRevision]=useState(0)
 const [editing,setEditing]=useState<AdminUser|null>(null)
 const [failure,setFailure]=useState(''),[notice,setNotice]=useState('')
 const [busy,setBusy]=useState(false)
 const {data,error}=useLoad(async()=>{
  const result=await db!.functions.invoke('ecosimple-admin',{body:{action:'list'}})
  if(result.error)throw result.error
  return result.data as AdminUser[]
 },[revision])
 const audit=useLoad(async()=>{const {data,error}=await db!.from('audit_logs').select('*').order('created_at',{ascending:false}).limit(30);if(error)throw error;return data},[revision])
 async function run(work:()=>Promise<unknown>,success:string){
  setBusy(true);setFailure('');setNotice('')
  try{await work();setRevision(n=>n+1);refresh();setNotice(success)}
  catch(error){setFailure(message(error))}
  finally{setBusy(false)}
 }
 async function invoke(body:Record<string,unknown>){
  const result=await db!.functions.invoke('ecosimple-admin',{body})
  if(result.error){
   const response='context' in result.error?result.error.context:null
   if(response instanceof Response){const data=await response.json();throw new Error(data.error||result.error.message)}
   throw result.error
  }
 }
 return <div className="stack">
 {(failure||error)&&<p className="alert">{failure||error}</p>}{notice&&<p className="success">{notice}</p>}
 <section className="panel padded"><h2>Prazo próximo</h2><form className="actions" key={near} onSubmit={e=>{e.preventDefault();const days=Number(new FormData(e.currentTarget).get('days'));void run(()=>rpc('eco_settings_update',{p_days:days}),'Parâmetro salvo.')}}><label>Dias corridos <input name="days" type="number" min="0" max="365" defaultValue={near} required/></label><button disabled={busy}>Salvar parâmetro</button></form></section>
 <section className="panel padded"><div className="section-head"><h2>Usuários</h2><button onClick={()=>setEditing({id:'',email:'',full_name:'',active:true,role:'OPERADOR',sectors:[]})}>Cadastrar usuário</button></div>
 {!data&&!error&&<p>Carregando usuários…</p>}{data&&<div className="table-scroll"><table><thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Situação</th><th>Ações</th></tr></thead><tbody>{data.map(u=><tr key={u.id}><td>{u.full_name}</td><td>{u.email}</td><td>{u.role}</td><td>{u.active?'Ativo':'Desativado'}</td><td><button disabled={u.id===me.id||busy} onClick={()=>setEditing(u)}>Editar</button> <button disabled={busy||!u.active} onClick={()=>run(()=>invoke({action:'reset',id:u.id}),'Redefinição enviada.')}>Redefinir acesso</button></td></tr>)}</tbody></table></div>}
 {editing&&<form key={editing.id} className="stack" onSubmit={e=>{
  e.preventDefault();const form=new FormData(e.currentTarget)
  const sectors=stages.map(stage=>({stage,can_view:form.has(stage+'view'),can_start:form.has(stage+'start'),can_move:form.has(stage+'move')})).filter(s=>s.can_view)
  const user={id:editing.id,email:form.get('email'),name:form.get('name'),role:form.get('role'),active:form.has('active'),sectors}
  void run(async()=>{if(editing.id)await rpc('eco_update_user',{p_id:editing.id,p_name:user.name,p_role:user.role,p_active:user.active,p_sectors:sectors});else await invoke({action:'invite',...user});setEditing(null)},editing.id?'Usuário atualizado.':'Convite enviado.')
 }}>
  <h3>{editing.id?'Editar usuário':'Cadastrar usuário por convite'}</h3>
  <div className="form-grid"><label>Nome<input name="name" defaultValue={editing.full_name} required/></label><label>E-mail<input type="email" name="email" defaultValue={editing.email} required readOnly={Boolean(editing.id)}/></label><label>Perfil<select name="role" defaultValue={editing.role}>{roles.map(r=><option key={r}>{r}</option>)}</select></label><label><input type="checkbox" name="active" defaultChecked={editing.active}/> Ativo</label></div>
  <div className="table-scroll"><table><thead><tr><th>Setor</th><th>Visualizar</th><th>Iniciar</th><th>Mover</th></tr></thead><tbody>{stages.map(stage=>{const p=editing.sectors.find(s=>s.stage===stage);return <tr key={stage}><td>{stage}</td>{([['view',p?.can_view],['start',p?.can_start],['move',p?.can_move]] as const).map(([key,value])=><td key={key}><input type="checkbox" aria-label={stage+' '+key} name={stage+key} defaultChecked={value}/></td>)}</tr>})}</tbody></table></div>
  <div className="actions"><button type="button" onClick={()=>setEditing(null)}>Cancelar</button><button className="primary" disabled={busy}>Salvar usuário</button></div>
 </form>}</section>
 <section className="panel padded"><h2>Registros administrativos</h2>{audit.error&&<p className="alert">{audit.error}</p>}{audit.data?.length===0&&<p>Nenhum registro.</p>}<ol className="timeline">{audit.data?.map(e=><li key={e.id}><strong>{e.entity_type} · {e.action}</strong><small>{time(e.created_at)} · {data?.find(u=>u.id===e.actor_id)?.full_name||e.actor_id}</small></li>)}</ol></section>
 </div>
}
