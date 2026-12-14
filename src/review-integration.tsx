import {useCallback,useEffect,useState} from 'react'
import {rpc} from './db'
import {message,metres} from './domain'

const states:Record<string,string>={pending:'Pendente',processing:'Sincronizando',retry:'Pendente',synced:'Sincronizado',
 conflict:'Conflito',dead_letter:'Falha',paused:'Pausado'}
type Event={id:string;file_name:string;created_at:string;state:string;attempts:number;detected_count:number;created_count:number;
 duplicate_count:number;error_count:number;error_code?:string;receipt?:{counts:Record<string,number>;items:{codigo_barras:string;outcome:string;reason?:string}[]}}
type History={settings:{enqueue_enabled:boolean;dispatch_enabled:boolean;backfill_enabled:boolean;dry_run:boolean};rows:Event[]}
type Health={states:Record<string,number>;alerts:string[];oldest_pending?:string;last_success?:string;last_claim?:string;
 pending:{source_import_id:string;codigo_barras:string;reason:string;file_name:string}[]}
type Candidate={order_id:string;op:string;stage:string;operational_status:string;meters:number;file_name?:string;eligible:boolean}
type Preview={total:number;meters:number;rows:Candidate[]}
const historyFilters=[['p_file','Arquivo','text'],['p_code','Código','text'],['p_from','De','date'],['p_to','Até','date']] as const
const backfillFilters=[['stage','Etapa','text'],['status','Status','text'],['pedido','Pedido','text'],['tear','Tear','text'],
 ['artigo','Artigo','text'],['code','Código','text'],['from','De','date'],['to','Até','date']] as const
const populated=(value:Record<string,string>)=>Object.fromEntries(Object.entries(value).filter(([,value])=>value.trim()).map(([key,value])=>[key,value.trim()]))

function exportHistory(rows:Event[]){
 const cell=(value:unknown)=>{
  const raw=String(value??'')
  return '"'+(/^[=+\-@\t\r]/.test(raw)?"'"+raw:raw).replaceAll('"','""')+'"'
 }
 const csv=[['Evento','Arquivo','Data','Status','Detectadas','Criadas','Duplicadas','Erros','Novas','Iguais','Conflitos','Pendentes'],
  ...rows.map(row=>[row.id,row.file_name,row.created_at,states[row.state],row.detected_count,row.created_count,row.duplicate_count,row.error_count,
   row.receipt?.counts.novas,row.receipt?.counts.iguais,row.receipt?.counts.conflitos,row.receipt?.counts.pendentes])]
 const url=URL.createObjectURL(new Blob(['\ufeff'+csv.map(row=>row.map(cell).join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'}))
 const link=document.createElement('a');link.href=url;link.download='sincronizacao-revisao.csv';link.click()
 setTimeout(()=>URL.revokeObjectURL(url),1000)
}

export function ReviewIntegration({admin,refreshToken,onEnabled}:{admin:boolean;refreshToken:number;onEnabled:(enabled:boolean)=>void}){
 const [history,setHistory]=useState<History>();const [error,setError]=useState('');const [busy,setBusy]=useState(false)
 const [filters,setFilters]=useState<Record<string,string>>({});const [offset,setOffset]=useState(0)
 const [backfill,setBackfill]=useState(false);const [criteria,setCriteria]=useState<Record<string,string>>({});const [preview,setPreview]=useState<Preview>()
 const [selection,setSelection]=useState<string[]>([]);const [previewOffset,setPreviewOffset]=useState(0);const [reason,setReason]=useState('')
 const [approval,setApproval]=useState<{id:string;rows:Candidate[]}>();const [notice,setNotice]=useState('')
 const [retry,setRetry]=useState<{id:string;reason:string}>()
 const [health,setHealth]=useState<Health>();const [flags,setFlags]=useState<History['settings']>()
 const [flagReason,setFlagReason]=useState('')
 const read=useCallback(async (filter:Record<string,string>,page:number)=>{
  const next=await rpc<History>('eco_review_history',{...populated(filter),p_offset:page})
  setHistory(next);onEnabled(next.settings.enqueue_enabled)
 },[onEnabled])
 useEffect(()=>{void read({},0).catch(error=>setError(message(error)))},[read,refreshToken])
 async function run(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action()}catch(error){setError(message(error))}finally{setBusy(false)}}
 async function search(page:number){await read(filters,page);setOffset(page)}
 async function inspect(page:number){setPreview(await rpc<Preview>('eco_review_backfill_preview',{p_filters:populated(criteria),p_offset:page}));setPreviewOffset(page);setSelection([]);setApproval(undefined)}
 return <section className="panel padded stack"><h2>Envio à Revisão</h2>
 {history?.settings.enqueue_enabled?<p>As peças confirmadas também serão disponibilizadas no sistema de revisão.</p>:history&&<p>Envio automático desativado.</p>}
 {history?.rows.some(row=>['retry','dead_letter'].includes(row.state))&&<p>Importação no Kanban concluída. Envio à revisão pendente. Não é necessário importar novamente.</p>}
 {error&&<p className="alert" role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 <details><summary>Histórico de sincronização</summary>
 <form className="toolbar" onSubmit={event=>{event.preventDefault();void run(()=>search(0))}}>
 {historyFilters.map(([key,label,type])=><label key={key}>{label}<input type={type} value={filters[key]??''} onChange={event=>setFilters({...filters,[key]:event.target.value})}/></label>)}
 <label>Status<select value={filters.p_state??''} onChange={event=>setFilters({...filters,p_state:event.target.value})}><option value="">Todos</option>{Object.entries(states).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
 <button disabled={busy}>Consultar histórico</button></form>
 {admin&&!!history?.rows.length&&<button onClick={()=>exportHistory(history.rows)}>Exportar página em CSV</button>}
 {history?.rows.map(row=><details key={row.id}><summary>{row.file_name} · {states[row.state]} · {new Date(row.created_at).toLocaleString('pt-BR')}</summary>
 <p>Detectadas {row.detected_count} · Processadas {row.created_count+row.duplicate_count+row.error_count} · Criadas {row.created_count} · Duplicadas {row.duplicate_count} · Erros {row.error_count}</p>
 {row.receipt&&<><p>Novas {row.receipt.counts.novas} · Iguais {row.receipt.counts.iguais} · Conflitos {row.receipt.counts.conflitos} · Pendentes {row.receipt.counts.pendentes}</p>
 <ul>{row.receipt.items.map(item=><li key={item.codigo_barras}>{item.codigo_barras} · {item.outcome}{item.reason&&` · ${item.reason}`}</li>)}</ul></>}
 {row.error_code&&<p>{row.error_code} · {row.attempts} tentativas</p>}
 {admin&&row.state==='dead_letter'&&(retry?.id===row.id?<form onSubmit={event=>{event.preventDefault();void run(async()=>{
  if(!await rpc<boolean>('eco_review_requeue',{p_id:row.id,p_reason:retry.reason}))throw new Error('Evento indisponível para reprocessar.')
  setRetry(undefined);await search(offset)
 })}}><label>Justificativa<input required maxLength={500} value={retry.reason} onChange={event=>setRetry({...retry,reason:event.target.value})}/></label>
 <button disabled={busy}>Confirmar reprocessamento</button></form>:<button onClick={()=>setRetry({id:row.id,reason:''})}>Reprocessar</button>)}
 </details>)}
 <div className="actions"><button disabled={busy||offset===0} onClick={()=>void run(()=>search(Math.max(0,offset-30)))}>Anterior</button><button disabled={busy||history?.rows.length!==30} onClick={()=>void run(()=>search(offset+30))}>Próxima</button></div>
 </details>
 <details><summary>Saúde da fila e divergências do Kanban</summary>
 <button disabled={busy} onClick={()=>void run(async()=>setHealth(await rpc('eco_review_health',{})))}>Atualizar situação</button>
 {health&&<><p>{Object.entries(health.states).map(([key,total])=>`${states[key]} ${total}`).join(' · ')||'Fila vazia.'}</p>
 {health.oldest_pending&&<p>Envio mais antigo · {new Date(health.oldest_pending).toLocaleString('pt-BR')}
 {Date.now()-Date.parse(health.oldest_pending)>300000&&' · Mais de cinco minutos na fila'}</p>}
 {health.last_success&&<p>Último envio confirmado · {new Date(health.last_success).toLocaleString('pt-BR')}</p>}
 {!!health.alerts.length&&<p role="alert">Alertas ativos · {health.alerts.join(' · ')}</p>}
 {!!health.pending.length&&<ul>{health.pending.map(item=><li key={`${item.source_import_id}/${item.codigo_barras}/${item.reason}`}>
  {item.file_name} · {item.codigo_barras} · {item.reason}
 </li>)}</ul>}</>}
 {admin&&history&&<button disabled={busy} onClick={()=>{setFlags(history.settings);setFlagReason('')}}>Configurar integração</button>}
 {flags&&<form className="stack" onSubmit={event=>{event.preventDefault();void run(async()=>{
  await rpc('eco_review_configure',{p_enqueue:flags.enqueue_enabled,p_dispatch:flags.dispatch_enabled,
   p_backfill:flags.backfill_enabled,p_dry_run:flags.dry_run,p_reason:flagReason})
  setFlags(undefined);await search(offset)
 })}}>{([['enqueue_enabled','Enfileirar importações novas'],['dispatch_enabled','Enviar à Revisão'],
  ['backfill_enabled','Permitir aprovação de carga histórica'],['dry_run','Somente simulação']] as const).map(([key,label])=><label key={key}>
  <input type="checkbox" checked={flags[key]} onChange={event=>setFlags({...flags,[key]:event.target.checked})}/>{label}
 </label>)}<label>Justificativa<input maxLength={500} required value={flagReason} onChange={event=>setFlagReason(event.target.value)}/></label>
 <div className="actions"><button type="button" onClick={()=>setFlags(undefined)}>Cancelar</button><button disabled={busy}>Salvar configuração</button></div></form>}
 </details>
 <button onClick={()=>setBackfill(!backfill)} aria-expanded={backfill}>Carga histórica seletiva</button>
 {backfill&&<div className="stack">
 {!history?.settings.backfill_enabled&&<p>Envio histórico desativado. A prévia está disponível para conferência.</p>}
 <form className="toolbar" onSubmit={event=>{event.preventDefault();void run(()=>inspect(0))}}>
 {backfillFilters.map(([key,label,type])=><label key={key}>{label}<input type={type} value={criteria[key]??''} onChange={event=>{setCriteria({...criteria,[key]:event.target.value});setPreview(undefined);setApproval(undefined);setSelection([])}}/></label>)}
 <button disabled={busy}>Buscar OPs</button></form>
 {preview&&<><p>{preview.total} OPs · {metres(preview.meters)} m</p><ul>{preview.rows.map(row=><li key={row.order_id}><label>
 <input type="checkbox" disabled={busy||!row.eligible} checked={selection.includes(row.order_id)} onChange={event=>{setApproval(undefined);setSelection(event.target.checked?[...selection,row.order_id]:selection.filter(id=>id!==row.order_id))}}/>
 {row.op} · {row.stage} · {row.operational_status} · {metres(row.meters)} m · {row.file_name??'Sem PDF'}{!row.eligible&&' · Inelegível'}</label></li>)}</ul>
 <div className="actions"><button disabled={busy||previewOffset===0} onClick={()=>void run(()=>inspect(previewOffset-30))}>Anterior</button>
 <button disabled={busy||previewOffset+30>=preview.total} onClick={()=>void run(()=>inspect(previewOffset+30))}>Próxima</button></div>
 <form onSubmit={event=>{event.preventDefault();void run(async()=>setApproval(await rpc('eco_review_backfill_prepare',{
  p_filters:populated(criteria),p_ids:selection,p_reason:reason})))}}>
 <label>Justificativa<input required maxLength={500} value={reason} onChange={event=>{setReason(event.target.value);setApproval(undefined)}}/></label>
 <button disabled={busy||!selection.length}>Simular carga</button></form>
 {approval&&<><p>Simulação de {approval.rows.length} OPs selecionadas.</p><button disabled={busy||!history?.settings.backfill_enabled||history.settings.dry_run} onClick={()=>void run(async()=>{
  const events=await rpc<string[]>('eco_review_backfill_confirm',{p_approval:approval.id});setApproval(undefined);setSelection([]);setNotice(`${events.length} arquivos enfileirados.`);await search(0)
 })}>Aprovar e enfileirar</button></>}
 </>}
 </div>}
 </section>
}
