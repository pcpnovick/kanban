import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile} from 'node:fs/promises'
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs'
import {extractRegions,parseMetres} from '../src/regions.ts'
import {deadline,nextStage} from '../src/domain.ts'
import type {Order} from '../src/domain.ts'

test('metragem e zeros no número da OP',()=>{
 assert.equal(parseMetres('1.234,567'),1234.567)
 assert.equal(parseMetres('110,0'),110)
 assert.ok(Number.isNaN(parseMetres('')))
 const rows=extractRegions([{str:'ORDEM DE PRODUÇÃO',transform:[0,0,0,0,120,804]},{str:'000012345678901',transform:[0,0,0,0,429,767]}],1)
 assert.equal(rows[0].op_number,'000012345678901')
 assert.equal(rows[0].tear,'')
})
test('PDF inválido é rejeitado pelo PDF.js',async()=>{
 const pdf=getDocument({data:new Uint8Array([1,2,3])})
 try{await assert.rejects(pdf.promise)}finally{await pdf.destroy()}
})
test('prazos e ramificação na Sala de Pano',()=>{
 const o={delivery_date:'2026-11-13',current_stage:'SALA DE PANO',finishing_type:'SEM'} as Order
 assert.equal(deadline(o,2,'2026-11-14').label,'Atrasada')
 assert.equal(deadline(o,2,'2026-11-13').label,'Prazo próximo')
 assert.equal(nextStage(o),'EXPEDIÇÃO')
 assert.equal(nextStage({...o,finishing_type:'COM'}),'ACABAMENTO EXTERNO')
 assert.equal(deadline({...o,completed_at:'2026-11-14T01:00:00Z',completion_deadline:'2026-11-13'},2).label,'Concluída no prazo')
})
test('cinco PDFs reais Microdata',{skip:!process.env.ECO_PDF_DIR},async()=>{
 const expected=[['186220100022001','00003853','2215-2',8],['186200100010001','00003241','2417-1',66],['183090100007001','00002554','1788-1',66],['186950100001001','00003517','3306-1',17],
 ...['001','002','003','004'].map(x=>['187230100002'+x,'00003913','1072-1',110])]
 const rows=[]
 for(const name of ['DENYS SENAI.pdf','2°.pdf','3°.pdf','4°.pdf','5°.pdf']){
  const task=getDocument({data:new Uint8Array(await readFile(process.env.ECO_PDF_DIR+'/'+name))})
  try{
   const pdf=await task.promise
   const matches=[]
   for(let n=1;n<=pdf.numPages;n++) matches.push(...extractRegions((await (await pdf.getPage(n)).getTextContent()).items,n))
   if(name==='5°.pdf'){
    assert.deepEqual(matches.map(r=>r.source_page),[1,1,2,2])
    assert.ok(new Set(matches.map(r=>r.cliente)).size>1)
   }
   rows.push(...matches)
  }finally{await task.destroy()}
 }
 assert.deepEqual(rows.map(r=>[r.op_number,r.pedido,r.artigo,parseMetres(r.metros)]),expected)
 assert.equal(rows[2].tear,'')
 assert.equal(rows.reduce((total,row)=>total+parseMetres(row.metros),0),597)
})
