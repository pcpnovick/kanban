import {useEffect,useState} from 'react'
import type {FormEvent, ReactNode} from 'react'
import {createRoot} from 'react-dom/client'
import type {Session} from '@supabase/supabase-js'
import {DndContext,PointerSensor,useSensor,useSensors,useDraggable,useDroppable} from '@dnd-kit/core'
import {LayoutDashboard,Upload,ClipboardList,ChartNoAxesCombined,History,Settings,Menu,LogOut,Search,GripVertical,ArrowRight,MessageSquare,X,FileText,Filter,ChevronLeft,ChevronRight} from 'lucide-react'
import {db,rpc} from './db'
import {stages,deadline,day,metres,time,nextStage,message} from './domain'
import type {Stage,Order,Profile,Permission} from './domain'
import {ImportOrders} from './import'
import {Details,HistoryView,Indicators,Admin,exportRows} from './views'
import './style.css'

const routes = [['Kanban',LayoutDashboard],['Importar OP',Upload],['Pedidos',ClipboardList],['Indicadores',ChartNoAxesCombined],['Histórico',History],['Administração',Settings]] as const
type Route=typeof routes[number][0]
export type FilterValues=Record<string,string|boolean>
export type OrderPage={rows:Order[];total:number;open:number;metros:number;late:number}
export type Person={id:string;full_name:string}
const initialFilters={hideDone:false,sort:'deadline',dateField:'delivery_date'}
const logo=import.meta.env.BASE_URL+'ECOSIMPLE.png'
const client=db

function App(){
 const [recovering,setRecovering]=useState(/(?:^|[&#])type=(recovery|invite)(?:&|$)/.test(location.hash))
 const [session,setSession]=useState<Session|null>(null)
 const [checking,setChecking]=useState(Boolean(client))
 const [profile,setProfile]=useState<Profile|null>(null)
 const [permissions,setPermissions]=useState<Permission[]>([])
 const [people,setPeople]=useState<Person[]>([])
 const [near,setNear]=useState(2)
 const [route,setRoute]=useState<Route>('Kanban')
 const [compact,setCompact]=useState(false)
 const [draft,setDraft]=useState<FilterValues>(initialFilters)
 const [filters,setFilters]=useState<FilterValues>(initialFilters)
 const [shipping,setShipping]=useState({period:'30',from:'',to:''})
 const [advanced,setAdvanced]=useState(false)
 const [revision,setRevision]=useState(0)
 const [selected,setSelected]=useState<string|null>(null)
 const [online,setOnline]=useState(navigator.onLine)
 const [live,setLive]=useState(false)
 const [notice,setNotice]=useState('')
 const [failure,setFailure]=useState('')
 const [exporting,setExporting]=useState(false)
 const refresh=()=>setRevision(value=>value+1)
 const sensors=useSensors(useSensor(PointerSensor,{activationConstraint:{distance:7}}))
 useEffect(()=>{
  if(!client) return
  const {data:{subscription}}=client.auth.onAuthStateChange((event,next)=>{if(event==='PASSWORD_RECOVERY')setRecovering(true);setSession(next);setChecking(false)})
  return ()=>subscription.unsubscribe()
 },[])
 useEffect(()=>{
  const update=()=>{setOnline(navigator.onLine);if(navigator.onLine) refresh()}
  window.addEventListener('online',update);window.addEventListener('offline',update)
  return ()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update)}
 },[])
 useEffect(()=>{
  if(!client || !session?.user.id) return
  let current=true
  Promise.all([
   client.from('profiles').select('*').eq('id',session.user.id).maybeSingle(),
   client.from('user_sector_permissions').select('*').eq('user_id',session.user.id),
   client.from('eco_settings').select('near_days').maybeSingle(),rpc<Person[]>('eco_people')
  ]).then(([account,sectors,settings,names])=>{
   if(!current) return
   if(account.error) throw account.error
   if(sectors.error) throw sectors.error
   if(settings.error) throw settings.error
   setProfile(account.data);setPermissions(sectors.data || []);setNear(settings.data?.near_days ?? 2);setPeople(names)
  }).catch(error=>{if(current)setFailure(message(error))})
  return ()=>{current=false}
 },[session?.user.id,revision])
 useEffect(()=>{
  if(!client || !profile?.active) return
  let timer:ReturnType<typeof setTimeout>
  const channel=client.channel('ecosimple-orders').on('postgres_changes',{event:'*',schema:'public',table:'production_orders'},()=>{
   clearTimeout(timer);timer=setTimeout(refresh,160)
  }).subscribe(status=>{setLive(status==='SUBSCRIBED');if(status==='SUBSCRIBED') refresh()})
  const fallback=setInterval(refresh,45_000)
  return ()=>{clearTimeout(timer);clearInterval(fallback);void client.removeChannel(channel)}
 },[profile?.id,profile?.active])
 const canImport=profile?.role==='PCP'||profile?.role==='ADMINISTRADOR'
 const canAdmin=profile?.role==='ADMINISTRADOR'
 const can=(stage:Stage,action:'move'|'start'|'note')=> profile?.role==='ADMINISTRADOR'||profile?.role==='SUPERVISOR'
  || (profile?.role==='PCP'&&(action==='note'||(action==='move'&&stage==='PCP')))
  || (profile?.role==='OPERADOR'&&permissions.some(p=>p.stage===stage&&p.can_view&&(action==='note'||(action==='start'?p.can_start:p.can_move))))
 async function move(order:Order,stage:Stage){
  if(!online || !can(order.current_stage,'move') || stage===order.current_stage) return
  const returning=stages.indexOf(stage)<stages.indexOf(order.current_stage)
  const reason=returning?window.prompt(order.completed_at?'Justificativa da reabertura':'Justificativa do retrabalho'):null
  if(returning&&!reason?.trim()) return
  setFailure('');setNotice('')
  try{await rpc('eco_action',{p_id:order.id,p_version:order.version,p_action:'move',p_data:{stage,reason}});setNotice('OP movimentada.'+(stage==='EXPEDIÇÃO' && (filters.hideDone || shipping.period!=='30' || Object.keys(filters).some(key=>!['hideDone','sort','dateField'].includes(key)&&filters[key]))?' Os filtros ativos podem deixar o card fora dos resultados da Expedição.':''))}
  catch(error){setFailure(message(error))}
  finally{refresh()}
 }
 function go(next:Route){
  setRoute(next);setAdvanced(false);setFailure('');setNotice('');setSelected(null)
  const base={...initialFilters,hideDone:false}
  setDraft(base);setFilters(base);setShipping({period:'30',from:'',to:''})
 }
 async function exportOrders(format:'csv'|'xlsx'){
  setExporting(true);setFailure('')
  try{
   const rows:Order[]=[]
   for(let offset=0;;offset+=250){
    const page=await rpc<OrderPage>('eco_orders',{p_filter:filters,p_offset:offset,p_limit:250})
    rows.push(...page.rows)
    if(offset+page.rows.length>=page.total||page.rows.length===0)break
   }
   await exportRows('ecosimple-pedidos',rows.map(o=>({OP:o.op_number,Pedido:o.pedido,Cliente:o.cliente,Artigo:o.artigo,Metros:o.metros,Entrega:o.delivery_date,Etapa:o.current_stage,Situação:o.operational_status})),format)
  }catch(error){setFailure(message(error))}finally{setExporting(false)}
 }
 async function signOut(){
  await client?.auth.signOut()
  setProfile(null);go('Kanban')
 }
 if(checking)return <div className="login"><p>Verificando sessão…</p></div>
 if(recovering)return <Login recovery onSaved={()=>{history.replaceState(null,'',location.pathname);setRecovering(false)}}/> 
 if(!session)return <Login/>
 if(!profile?.active)return <div className="login"><div className="login-panel"><img src={logo} alt="EcoSimple"/><h1>Acesso ao Kanban</h1><p>{failure|| (profile?'Esta conta está desativada.':'Aguardando perfil de acesso. Se necessário, solicite a ativação ao administrador.')}</p><button onClick={signOut}>Sair</button></div></div>
 return <div className={'shell '+(compact?'compact':'')}>
  <aside className="sidebar">
   <div className="brand"><img src={logo} alt="EcoSimple"/><button className="icon" aria-label="Recolher menu" onClick={()=>setCompact(!compact)}><Menu size={19}/></button></div>
   <nav aria-label="Navegação principal">
    {routes.filter(([name])=>(name!=='Administração'||canAdmin)&&(name!=='Importar OP'||canImport)).map(([name,Icon])=>
     <button key={name} className={route===name?'active':''} aria-current={route===name?'page':undefined} title={name} onClick={()=>go(name)}><Icon size={18}/><span>{name}</span></button>)}
   </nav>
   <div className="sidebar-foot"><span className={online&&live?'connected':'disconnected'}/><span>{!online?'Sem conexão':live?'Tempo real':'Reconectando'}</span></div>
  </aside>
  <main>
   <header className="top"><div className="crumb">Produção <ChevronRight size={13}/> <strong>{route}</strong></div><div className="identity"><div className="avatar">{profile.full_name.slice(0,2).toUpperCase()}</div><div><strong>{profile.full_name}</strong><small>{profile.role}</small></div><button className="icon" aria-label="Sair" title="Sair" onClick={signOut}><LogOut size={18}/></button></div></header>
   <section className="workspace">
    <div className="title"><div><h1>{route==='Kanban'?'Kanban de produção':route}</h1>{route==='Kanban'&&<p>Acompanhe as ordens de produção por etapa.</p>}</div>
    {route==='Kanban'&&canImport&&<button className="primary" onClick={()=>go('Importar OP')}><Upload size={16}/> Importar OP</button>}</div>
    {!online&&<p className="alert" role="alert">Sem conexão. Reconecte-se para gravar alterações.</p>}
    {failure&&<div className="alert" role="alert">{failure}<button className="icon" aria-label="Fechar aviso" onClick={()=>setFailure('')}><X size={16}/></button></div>}
    {notice&&<p className="success" role="status">{notice}</p>}
    {(route==='Kanban'||route==='Pedidos')&&<>
     <form className="toolbar" onSubmit={event=>{event.preventDefault();setFilters({...draft})}}>
      <label className="search"><Search size={17}/><input aria-label="Pesquisar OPs" placeholder="Buscar por OP, pedido, cliente ou artigo" value={String(draft.search??'')} onChange={event=>setDraft({...draft,search:event.target.value})}/></label>
      <button type="button" onClick={()=>setAdvanced(!advanced)} aria-expanded={advanced}><Filter size={16}/> Filtros</button>
      <button type="submit">Aplicar</button>
      <button type="button" onClick={()=>{const base={...initialFilters,hideDone:false};setDraft(base);setFilters(base);setShipping({period:'30',from:'',to:''})}}>Limpar filtros</button>
      {route==='Pedidos'&&<><button type="button" disabled={exporting} onClick={()=>exportOrders('csv')}>Exportar CSV</button><button type="button" disabled={exporting} onClick={()=>exportOrders('xlsx')}>Excel</button></>}
      {advanced&&<Filters draft={draft} setDraft={setDraft} people={people}/>}
      <div className="toolbar-bottom"><label><input type="checkbox" checked={Boolean(filters.hideDone)} onChange={e=>{setFilters({...filters,hideDone:e.target.checked});setDraft({...draft,hideDone:e.target.checked})}}/> Ocultar concluídas</label>
      <label>Ordenar por <select value={String(filters.sort)} onChange={e=>{setFilters({...filters,sort:e.target.value});setDraft({...draft,sort:e.target.value})}}><option value="deadline">Prazo de entrega</option><option value="priority">Prioridade</option><option value="entered">Entrada no setor</option></select></label></div>
     </form>
     {route==='Kanban'?<DndContext sensors={sensors} onDragEnd={({active,over})=>{if(over&&stages.includes(over.id as Stage)) void move(active.data.current?.order as Order,over.id as Stage)}}>
      <div className="board">{stages.filter(stage=>!filters.stage||filters.stage===stage).map(stage=><Column key={stage} stage={stage} filters={stage==='EXPEDIÇÃO'?{...filters,shippingPeriod:shipping.period,shippingFrom:shipping.from,shippingTo:shipping.to}:filters} shipping={shipping} setShipping={setShipping} revision={revision} near={near} open={setSelected} canMove={can(stage,'move')&&online}/>)}</div>
     </DndContext>:<Orders filters={filters} revision={revision} near={near} open={setSelected}/>}
    </>}
    {route==='Importar OP'&&canImport&&<ImportOrders online={online} onImported={refresh} admin={canAdmin}/>}
    {route==='Indicadores'&&<Indicators revision={revision}/>}
    {route==='Histórico'&&<HistoryView people={people} revision={revision} open={setSelected}/>}
    {route==='Administração'&&canAdmin&&<Admin me={profile} near={near} refresh={refresh}/>}
   </section>
  </main>
  {selected&&<Details id={selected} key={selected} revision={revision} people={people} profile={profile} can={can} online={online} close={()=>setSelected(null)} move={move} refresh={refresh}/>}
 </div>
}
function Login({recovery=false,onSaved}:{recovery?:boolean;onSaved?:()=>void}){
 const [error,setError]=useState('')
 const [busy,setBusy]=useState(false)
 async function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!client)return
  setBusy(true);setError('')
  const form=new FormData(e.currentTarget)
  const password=String(form.get('password'))
  const result=recovery?await client.auth.updateUser({password}):await client.auth.signInWithPassword({email:String(form.get('email')),password})
  if(result.error)setError(result.error.message)
  else if(recovery)onSaved?.()
  setBusy(false)
 }
 return <div className="login"><form className="login-panel" onSubmit={submit}><img src={logo} alt="EcoSimple"/><h1>{recovery?'Definir senha':'Kanban de produção'}</h1><p>Acesse sua conta Ecosimple.</p>
 {!client&&<p className="alert">Configure a URL e a chave publicável do Supabase para conectar a aplicação.</p>}
 {!recovery&&<label>E-mail <input type="email" name="email" autoComplete="username" required/></label>}<label>Senha <input type="password" name="password" autoComplete={recovery?'new-password':'current-password'} required/></label>
 {error&&<p className="alert" role="alert">{error}</p>}<button className="primary" disabled={!client||busy}>{busy?'Aguarde…':recovery?'Salvar senha':'Entrar'}</button></form></div>
}
function Filters({draft,setDraft,people}:{draft:FilterValues;setDraft:(value:FilterValues)=>void;people:Person[]}){
 const value=(key:string)=>String(draft[key]??'')
 const input=(key:string,label:string,type:string)=><label>{label}<input type={type} value={value(key)} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></label>
 const select=(key:string,label:string,choices:[string,string][],all=true)=><label>{label}<select value={value(key)} onChange={e=>setDraft({...draft,[key]:e.target.value})}>{all&&<option value="">Todos</option>}{choices.map(([v,name])=><option key={v} value={v}>{name}</option>)}</select></label>
 return <div className="filters">
 {select('dateField','Campo de data',[['delivery_date','Prazo de entrega'],['created_at','Criação'],['completed_at','Conclusão']],false)}
 {input('from','Data inicial','date')}{input('to','Data final','date')}{input('month','Mês','number')}{input('year','Ano','number')}
 {select('stage','Etapa',stages.map(s=>[s,s]))}{select('status','Situação',[['AGUARDANDO','Aguardando'],['EM_PROCESSO','Em processo'],['CONCLUIDO','Concluído']])}
 {select('rework','Retrabalho',[['true','Sim'],['false','Não']])}{select('finishing','Acabamento',[['COM','Com acabamento externo'],['SEM','Sem acabamento externo']])}
 {select('operator','Operador',people.map(p=>[p.id,p.full_name]))}
 </div>
}
function useOrders(filters:FilterValues,revision:number,offset:number,limit:number){
 const [page,setPage]=useState<OrderPage|null>(null)
 const [error,setError]=useState('')
 const [loading,setLoading]=useState(true)
 const key=JSON.stringify(filters)
 useEffect(()=>{
  let current=true
  setLoading(true);setError('')
  rpc<OrderPage>('eco_orders',{p_filter:JSON.parse(key),p_offset:offset,p_limit:limit})
   .then(result=>{if(current)setPage(result)}).catch(error=>{if(current)setError(message(error))}).finally(()=>{if(current)setLoading(false)})
  return ()=>{current=false}
 },[key,revision,offset,limit])
 return {page,error,loading}
}
function Column({stage,filters,revision,near,open,canMove,shipping,setShipping}:{shipping:{period:string;from:string;to:string};setShipping:(value:{period:string;from:string;to:string})=>void;stage:Stage;filters:FilterValues;revision:number;near:number;open:(id:string)=>void;canMove:boolean}){
 const {setNodeRef,isOver}=useDroppable({id:stage})
 const [offset,setOffset]=useState(0)
 const filterKey=JSON.stringify(filters)
 useEffect(()=>setOffset(0),[filterKey,revision])
 const {page,error,loading}=useOrders({...filters,stage},revision,offset,24)
 return <section ref={setNodeRef} className={'column '+(isOver?'over':'')} aria-label={stage}>
  <div className="column-head"><div><span className="stage-dot"/><h2>{stage}</h2><span className="count">{(stage==='EXPEDIÇÃO'?page?.total:page?.open)??'—'}</span></div>
  {stage==='EXPEDIÇÃO'&&<div className="shipping-filter"><label>Data de conclusão<select value={shipping.period} onChange={e=>setShipping({...shipping,period:e.target.value})}>{['7','15','30','60','90'].map(days=><option key={days} value={days}>Últimos {days} dias</option>)}<option value="all">Todas as OPs</option><option value="custom">Período personalizado</option></select></label>{shipping.period==='custom'&&<><label>Conclusão inicial<input type="date" value={shipping.from} max={shipping.to||undefined} onChange={e=>setShipping({...shipping,from:e.target.value})}/></label><label>Conclusão final<input type="date" min={shipping.from||undefined} value={shipping.to} onChange={e=>setShipping({...shipping,to:e.target.value})}/></label></>}</div>}
  <div><span>{stage==='EXPEDIÇÃO'?String(page?.total??0)+' concluídas no período':metres(page?.metros??0)+' m em aberto'}</span><span className={page?.late?'text-late':''}>{page?.late??0} atrasadas</span></div></div>
  <div className="column-body">
   {error&&<p className="alert">{error}</p>}
   {!page&&loading&&<p className="empty">Carregando…</p>}
   {page?.rows.length===0&&!loading&&<p className="empty">Nenhuma OP nesta etapa</p>}
   {page?.rows.map(order=><Card key={order.id} order={order} near={near} open={open} canMove={canMove}/>)}
   {page&&page.total>24&&<div className="pager"><button disabled={!offset||loading} onClick={()=>setOffset(n=>Math.max(0,n-24))}>Anterior</button><span>{offset+1}–{Math.min(offset+24,page.total)} de {page.total}</span><button disabled={offset+24>=page.total||loading} onClick={()=>setOffset(n=>n+24)}>Próxima</button></div>}
  </div>
 </section>
}
function Card({order,near,open,canMove}:{order:Order;near:number;open:(id:string)=>void;canMove:boolean}){
 const {attributes,listeners,setNodeRef,transform,isDragging}=useDraggable({id:order.id,data:{order},disabled:!canMove})
 const due=deadline(order,near)
 return <article ref={setNodeRef} className={'card '+(isDragging?'dragging':'')} style={transform?{transform:'translate3d('+transform.x+'px,'+transform.y+'px,0)'}:undefined}>
  <div className="card-top"><button className="link" onClick={()=>open(order.id)}>OP {order.op_number}</button>{canMove&&<button className="icon grip" aria-label={'Arrastar OP '+order.op_number} {...listeners} {...attributes}><GripVertical size={16}/></button>}</div>
  <button className="card-data" onClick={()=>open(order.id)}><strong>{order.cliente}</strong><small>Pedido {order.pedido}</small><span>{order.artigo}{order.artigo_descricao?' · '+order.artigo_descricao:''}</span>
  <small>Cor {order.cor} · SIT {order.sit} · Tear {order.tear||'—'}</small></button>
  <div className="card-meta"><strong>{metres(order.metros)} m</strong><span>{day(order.delivery_date)}</span></div>
  <div className="tags"><span className={'tag '+due.className}>{due.label}</span><span className={'tag '+(order.operational_status==='EM_PROCESSO'?'working':'')}>{order.operational_status.replaceAll('_',' ').replace('CONCLUIDO','CONCLUÍDO')}</span>{order.has_rework&&<span className="tag rework">Retrabalho</span>}</div>
  <div className="card-foot"><span>{order.responsible_name||'—'}</span><button className="icon" aria-label={'Detalhes e observações da OP '+order.op_number} onClick={()=>open(order.id)}><MessageSquare size={14}/> {order.observation_count}</button></div>
 </article>
}
function Orders({filters,revision,near,open}:{filters:FilterValues;revision:number;near:number;open:(id:string)=>void}){
 const [offset,setOffset]=useState(0)
 const key=JSON.stringify(filters)
 useEffect(()=>setOffset(0),[key])
 const {page,error,loading}=useOrders(filters,revision,offset,30)
 if(error)return <p className="alert">{error}</p>
 if(!page)return <p className="empty">Carregando pedidos…</p>
 return <div className="panel"><div className="table-scroll"><table><thead><tr>{['OP','Pedido','Cliente','Artigo','Metros','Entrega','Etapa','Prazo'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>{page.rows.map(o=>{
  const due=deadline(o,near)
  return <tr key={o.id}><td><button className="link" onClick={()=>open(o.id)}>{o.op_number}</button></td><td>{o.pedido}</td><td>{o.cliente}</td><td>{o.artigo}</td><td>{metres(o.metros)}</td><td>{day(o.delivery_date)}</td><td>{o.current_stage}</td><td><span className={'tag '+due.className}>{due.label}</span></td></tr>
 })}</tbody></table>{!page.total&&<p className="empty">Nenhum pedido encontrado.</p>}</div><div className="pager"><button disabled={!offset||loading} onClick={()=>setOffset(n=>n-30)}><ChevronLeft size={16}/>Anterior</button><span>{page.total?offset+1:0}–{Math.min(offset+30,page.total)} de {page.total}</span><button disabled={offset+30>=page.total||loading} onClick={()=>setOffset(n=>n+30)}>Próxima<ChevronRight size={16}/></button></div></div>
}
createRoot(document.getElementById('root')!).render(<App/>)

