import assert from 'node:assert/strict'
import test from 'node:test'
import {bytes,digest,sign,validPdf,verify} from '../supabase/functions/_shared/review-wire.ts'

test('HMAC vincula evento, manifesto, PDF, timestamp e chave',async()=>{
 const secret='01'.repeat(32), next='02'.repeat(32)
 const now=Date.parse('2026-12-14T18:00:00.000Z')
 const envelope={keyId:'current',eventId:crypto.randomUUID(),timestamp:new Date(now).toISOString(),nonce:crypto.randomUUID(),
  manifestHash:await digest(bytes('{"schema_version":1}')),pdfHash:await digest(bytes('%PDF-1.7'))}
 const signature=await sign(envelope,secret)
 assert.equal(await verify(envelope,secret,signature,now),true)
 assert.equal(await verify(envelope,next,signature,now),false)
 assert.equal(await verify(envelope,secret,signature,now+300001),false)
 for(const change of [{eventId:crypto.randomUUID()},{nonce:crypto.randomUUID()},{keyId:'next'},
  {manifestHash:'0'.repeat(64)},{pdfHash:'0'.repeat(64)}]){
  assert.equal(await verify({...envelope,...change},secret,signature,now),false)
 }
 const rotated={...envelope,keyId:'next'}
 assert.equal(await verify(rotated,next,await sign(rotated,next),now),true)
 const fakePdf=new TextEncoder().encode('%PDF-1.7').buffer
 assert.equal(await validPdf(fakePdf,envelope.pdfHash),true)
 assert.equal(await validPdf(fakePdf,'0'.repeat(64)),false)
 assert.equal(await validPdf(new ArrayBuffer(16),envelope.pdfHash),false)
})
