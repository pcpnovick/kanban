import { createClient } from 'npm:@supabase/supabase-js@2.95.3';
import { bytes, digest, sign, targetProject, validPdf } from '../_shared/review-wire.ts';

const env = (name: string) => Deno.env.get(name) ?? '';
type Job = { id:string; lease_token:string; manifest_wire:string; manifest_hash:string; pdf_hash:string; storage_path:string };
const response = (status: number, body: unknown) => Response.json(body, {status});

function validReceipt(value:unknown,job:Job) {
  if (!value || typeof value!=='object') return false;
  const result=value as {event_id:string;manifest_hash:string;pdf_hash:string;state:string;
    counts:Record<string,number>;items:{source_order_id:string;codigo_barras:string;outcome:string}[]};
  const expected=JSON.parse(job.manifest_wire).items as {source_order_id:string;codigo_barras:string}[];
  const ids=new Map(expected.map(item=>[item.source_order_id,item.codigo_barras]));
  if (result.event_id!==job.id || result.manifest_hash!==job.manifest_hash || result.pdf_hash!==job.pdf_hash ||
    !['synced','conflict'].includes(result.state) || !Array.isArray(result.items) || result.items.length!==ids.size || !result.counts) return false;
  const totals={inserted:0,identical:0,conflict:0,skipped:0,pending:0};
  for (const item of result.items) {
    if (!item || !Object.hasOwn(totals,item.outcome) || ids.get(item.source_order_id)!==item.codigo_barras || !ids.delete(item.source_order_id)) return false;
    totals[item.outcome as keyof typeof totals]++;
  }
  const numbers=result.counts;
  return ids.size===0 && numbers.novas===totals.inserted && numbers.iguais===totals.identical &&
    numbers.conflitos===totals.conflict && numbers.omitidas===totals.skipped && numbers.pendentes===totals.pending &&
    typeof numbers.metros_novos==='number' && Number.isFinite(numbers.metros_novos) && numbers.metros_novos>=0 &&
    result.state===(totals.conflict||totals.pending?'conflict':'synced');
}

Deno.serve(async request => {
  if (request.method !== 'POST') return response(405,{error:'METHOD'});
  const token = env('REVIEW_CRON_TOKEN');
  const supplied = request.headers.get('authorization') ?? '';
  if (!/^[a-f0-9]{64}$/.test(token) || !/^Bearer [a-f0-9]{64}$/.test(supplied)) return response(401,{error:'AUTH'});
  const gate = await crypto.subtle.importKey('raw',bytes(token),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const tag = await crypto.subtle.sign('HMAC',gate,bytes(token));
  if (!await crypto.subtle.verify('HMAC',gate,tag,bytes(supplied.slice(7)))) return response(401,{error:'AUTH'});
  const url = env('REVIEW_RECEIVER_URL');
  const target = `https://${targetProject}.supabase.co/functions/v1/receive-kanban-import`;
  // An explicit endpoint supports isolated deployment without taking URLs from events.
  if (url !== target && (!env('REVIEW_HOMOLOGATION_RECEIVER_URL') || url !== env('REVIEW_HOMOLOGATION_RECEIVER_URL')))
    return response(503,{error:'CONFIG'});
  const secret = env('REVIEW_HMAC_SECRET');
  const keyId = env('REVIEW_HMAC_KEY_ID');
  if (!/^[a-f0-9]{64}$/.test(secret) || !/^[a-zA-Z0-9_-]{1,40}$/.test(keyId)) return response(503,{error:'CONFIG'});
  const db = createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
  const claimed = await db.rpc('eco_review_claim');
  if (claimed.error) return response(503,{error:'CLAIM'});
  const job = claimed.data as Job | null;
  if (!job) return response(200,{state:'idle'});
  let state='retry',code:string|null='NETWORK',receipt=null,retryAfter=0;
  try {
    const asset = await db.storage.from('ecosimple-orders').download(job.storage_path,{},{signal:AbortSignal.timeout(30000)});
    if (asset.error || !asset.data) {
      const status = String(asset.error && 'statusCode' in asset.error ? asset.error.statusCode : '');
      code = status==='404' ? 'PDF_MISSING' : 'STORAGE';
      if (status==='404') state='dead_letter';
    } else {
      const pdf = await asset.data.arrayBuffer();
      if (!await validPdf(pdf,job.pdf_hash) || await digest(bytes(job.manifest_wire))!==job.manifest_hash) {
        state='dead_letter'; code='SOURCE_HASH';
      } else {
        const timestamp=new Date().toISOString(), nonce=crypto.randomUUID();
        const signature=await sign({keyId,eventId:job.id,timestamp,nonce,manifestHash:job.manifest_hash,pdfHash:job.pdf_hash},secret);
        const body=new FormData();
        body.set('manifest',job.manifest_wire);
        body.set('pdf',new Blob([pdf],{type:'application/pdf'}),'original.pdf');
        const result=await fetch(url,{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(65000),headers:{
          'x-review-key':keyId,'x-review-event':job.id,'x-review-time':timestamp,'x-review-nonce':nonce,
          'x-review-manifest':job.manifest_hash,'x-review-pdf':job.pdf_hash,'x-review-signature':signature,
        }});
        if (result.ok) {
          const value=await result.json();
          if (!validReceipt(value,job)) {
            state='dead_letter'; code='INVALID_RECEIPT';
          } else { state=value.state; receipt=value; code=null; }
        } else if (result.status===429 || result.status===408 || result.status>=500) {
          const hint=result.headers.get('retry-after')??'';
          retryAfter=/^\d+$/.test(hint)?Number(hint):Math.max(0,Math.ceil((Date.parse(hint)-Date.now())/1000))||0;
          code=`HTTP_${result.status}`;
          await result.body?.cancel();
        } else {
          state='dead_letter'; code=`HTTP_${result.status}`;
          await result.body?.cancel();
        }
      }
    }
  } catch { /* The leased event can be retried after a transport failure. */ }
  const finished=await db.rpc('eco_review_finish',{p_id:job.id,p_lease:job.lease_token,p_state:state,p_code:code,p_receipt:receipt,p_retry_after:retryAfter});
  if (finished.error || !finished.data) return response(503,{error:'ACKNOWLEDGMENT'});
  return response(200,{state});
});
