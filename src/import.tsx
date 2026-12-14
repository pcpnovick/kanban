import {useRef,useState} from 'react'
import {Upload,FileText} from 'lucide-react'
import {db,rpc} from './db'
import {message,metres} from './domain'
import {parseMetres} from './regions'
import type {Draft} from './regions'
import {ReviewIntegration} from './review-integration'
type Batch={file:File;hash:string;rows:Draft[];original:Draft[];reasons:Record<number,string>}
type Outcome={op:string;status:string;detail?:string;metros:number}
const fields=[['op_number','OP'],['pedido','Pedido'],['cliente','Cliente'],['artigo','Artigo'],['artigo_descricao','Descrição'],['sit','SIT'],['cor','Cor'],['tear','Tear'],['metros','Metros'],['delivery_date','Entrega']] as const
const correctionFields={pedido:'pedido',cliente:'cliente',artigo:'artigo',artigo_descricao:'descricao_artigo',sit:'situacao_microdata',
 cor:'cor',tear:'tear',metros:'metragem_prevista'} as const
const correctionKeys=Object.keys(correctionFields) as (keyof typeof correctionFields)[]
const comparable=(key:keyof typeof correctionFields,value:string)=>key==='metros'?parseMetres(value):value.trim().replace(/\s+/g,' ')
const changes=(row:Draft,original:Draft)=>correctionKeys.filter(key=>comparable(key,row[key])!==comparable(key,original[key]))
function valid(row:Draft){
 return /^\d{1,40}$/.test(row.op_number.trim()) && [row.pedido,row.cliente,row.artigo,row.sit,row.cor,row.delivery_date].every(v=>v.trim())
  && parseMetres(row.metros)>=0 && parseMetres(row.metros)<100_000_000_000
}
export function ImportOrders({online,onImported,admin}:{online:boolean;onImported:()=>void;admin:boolean}){
 const [batches,setBatches]=useState<Batch[]>([])
 const [errors,setErrors]=useState<string[]>([])
 const [duplicates,setDuplicates]=useState<Record<string,string>>({})
 const [result,setResult]=useState<Outcome[]>([])
 const [busy,setBusy]=useState(false)
 const [date,setDate]=useState('')
 const [checked,setChecked]=useState(false)
 const [integrationVersion,setIntegrationVersion]=useState(0)
 const [integrationEnabled,setIntegrationEnabled]=useState(false)
 const uploads=useRef(new WeakMap<File,string>())
 async function load(files:File[]){
  setBusy(true);setErrors([]);setResult([]);setDuplicates({});setChecked(false)
  const next:Batch[]=[]
  const failures:string[]=[]
  try{
   const {readPdf}=await import('./pdf')
   for(const file of files){
    try{const draft=await readPdf(file);next.push({...draft,original:draft.rows,reasons:{}})}catch(error){failures.push(file.name+' — '+message(error))}
   }
   setBatches(next)
  }catch(error){failures.push(message(error))}
  finally{setErrors(failures);setBusy(false)}
 }
 function edit(b:number,r:number,patch:Partial<Draft>){
  setBatches(items=>items.map((batch,i)=>i===b?{...batch,rows:batch.rows.map((row,j)=>j===r?{...row,...patch}:row)}:batch))
  if(patch.op_number!==undefined)setChecked(false)
 }
 async function check(){
  if(!db)return
  const numbers=[...new Set(batches.flatMap(batch=>batch.rows.filter(r=>r.selected).map(r=>r.op_number.trim()).filter(Boolean)))]
  const found:Record<string,string>={}
  for(let i=0;i<numbers.length;i+=75){
   const {data,error}=await db.from('production_orders').select('op_number,pedido,current_stage').in('op_number',numbers.slice(i,i+75))
   if(error)throw error
   for(const order of data)found[order.op_number]='OP já cadastrada. Pedido '+order.pedido+' · '+order.current_stage
  }
  setDuplicates(found);setChecked(true)
  return found
 }
 async function verify(){
  setBusy(true);setErrors([])
  try{await check()}catch(error){setErrors([message(error)])}finally{setBusy(false)}
 }
 async function confirm(){
  if(!db)return
  setBusy(true);setErrors([]);setResult([])
  const outcomes:Outcome[]=[]
  try{
   const known=await check()
   const {data:{user},error}=await db.auth.getUser()
   if(error||!user)throw error||new Error('Sessão encerrada.')
   for(const batch of batches){
    const selected=batch.rows.filter(row=>row.selected)
    const rows=selected.filter(row=>valid(row)&&(integrationEnabled||!known?.[row.op_number.trim()]))
    outcomes.push(...selected.filter(row=>!rows.includes(row)).map(row=>({op:row.op_number,metros:0,status:known?.[row.op_number.trim()]?'duplicada':'erro',detail:known?.[row.op_number.trim()]||'Revise os campos obrigatórios.'})))
    if(!rows.length)continue
    try{
     let path=uploads.current.get(batch.file)
     if(!path){
      path=user.id+'/'+crypto.randomUUID()+'.pdf'
      const upload=await db.storage.from('ecosimple-orders').upload(path,batch.file,{contentType:'application/pdf'})
      if(upload.error)throw upload.error
      uploads.current.set(batch.file,path)
     }
     const saved=await rpc<Outcome[]>('eco_confirm_import',{p_file:batch.file.name,p_hash:batch.hash,p_path:path,p_detected:batch.rows.length,
      p_rows:rows.map(row=>{
       const index=batch.rows.indexOf(row),original=batch.original[index],reason=batch.reasons[index]?.trim()
       return {...row,metros:parseMetres(row.metros),review_corrections:reason?Object.fromEntries(changes(row,original).map(key=>[
        correctionFields[key],{before:comparable(key,original[key]),after:comparable(key,row[key]),reason},
       ])):undefined}
      })})
     outcomes.push(...saved)
    }catch(error){outcomes.push(...rows.map(row=>({op:row.op_number,metros:0,status:'erro',detail:message(error)})))}
   }
   setResult(outcomes);setIntegrationVersion(version=>version+1);onImported()
  }catch(error){setErrors([message(error)])}finally{setBusy(false)}
 }
 function preview(file:File){
  const url=URL.createObjectURL(file)
  window.open(url,'_blank','noopener,noreferrer')
  setTimeout(()=>URL.revokeObjectURL(url),60_000)
 }
 const reset=()=>{setBatches([]);setErrors([]);setResult([]);setChecked(false)}
 return <div className="stack">
  {errors.map((error,i)=><p key={i} className="alert" role="alert">{error}</p>)}
  {!batches.length&&<label className="upload panel"><Upload size={30}/><strong>Selecionar PDFs do Microdata</strong><small>Um ou mais arquivos de até 25 MB cada</small><input type="file" accept=".pdf,application/pdf" multiple disabled={busy} onChange={e=>{if(e.target.files?.length)void load([...e.target.files])}}/></label>}
  {busy&&<p role="status">Processando…</p>}
  {!!batches.length&&!result.length&&<>
   <div className="toolbar"><label>Prazo em lote <input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
    <button disabled={!date||busy} onClick={()=>setBatches(items=>items.map(batch=>({...batch,rows:batch.rows.map(row=>row.selected?{...row,delivery_date:date}:row)})))}>Aplicar prazo aos selecionados</button>
    <button disabled={!online||busy} onClick={verify}>Verificar duplicidades</button></div>
   {batches.map((batch,b)=><section className="panel" key={b}><div className="section-head"><h2>{batch.file.name}</h2><button onClick={()=>preview(batch.file)}><FileText size={16}/> Abrir PDF</button></div>
    <div className="table-scroll"><table className="review"><thead><tr><th>Selecionar</th>{fields.map(([key,label])=><th key={key}>{label}</th>)}<th>Validação</th></tr></thead>
    <tbody>{batch.rows.map((row,r)=><tr key={r}><td><input type="checkbox" aria-label={'Selecionar OP '+(r+1)} checked={row.selected} onChange={e=>edit(b,r,{selected:e.target.checked})}/></td>
    {fields.map(([key,label])=><td key={key}><input aria-label={label+' da linha '+(r+1)} type={key==='delivery_date'?'date':'text'} value={row[key]} onChange={e=>edit(b,r,{[key]:e.target.value})}/></td>)}
    <td>{duplicates[row.op_number.trim()] || [valid(row)?'Válida':'Campos pendentes',row.warning,!row.tear?'Tear vazio':''].filter(Boolean).join(' · ')}
    {integrationEnabled&&changes(row,batch.original[r]).length>0&&<label>Justificativa da correção para a Revisão<input maxLength={500} value={batch.reasons[r]??''} onChange={event=>{
      const reason=event.target.value
      setBatches(items=>items.map((item,i)=>i===b?{...item,reasons:{...item.reasons,[r]:reason}}:item))
    }}/></label>}</td></tr>)}</tbody></table></div></section>)}
   <div className="actions"><button onClick={reset} disabled={busy}>Voltar</button><button onClick={reset} disabled={busy}>Cancelar</button><button className="primary" disabled={busy||!online||!batches.some(b=>b.rows.some(r=>r.selected&&valid(r)))} onClick={confirm}>Confirmar importação</button>{checked&&<span>Duplicidades consultadas</span>}</div>
  </>}
  {!!result.length&&<section className="panel padded"><h2>Resultado da importação</h2><p>{result.filter(r=>r.status==='criada').length} criadas · {result.filter(r=>r.status==='duplicada').length} duplicadas · {result.filter(r=>r.status==='erro').length} com erro · {metres(result.reduce((sum,r)=>sum+r.metros,0))} m</p>
   <ul>{result.map((r,i)=><li key={i}>OP {r.op||'sem número'} · {r.status}{r.detail?' · '+r.detail:''}</li>)}</ul><button onClick={reset}>Importar outros PDFs</button></section>}
  <ReviewIntegration admin={admin} refreshToken={integrationVersion} onEnabled={setIntegrationEnabled}/>
 </div>
}
