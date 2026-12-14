import {expect,test} from '@playwright/test'

for(const width of [768,1280]){
 test(`PCP acompanha o envio e simula carga em ${width}px`,async({page})=>{
  const actor='00000000-0000-4000-8000-000000000002'
  const token=[{alg:'HS256',typ:'JWT'},{sub:actor,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600}]
   .map(value=>Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')+'.synthetic'
  const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,HEAD,OPTIONS'}
  await page.setViewportSize({width,height:900})
  await page.route('http://127.0.0.1:54398/**',async route=>{
   const request=route.request(),path=new URL(request.url()).pathname
   if(request.method()==='OPTIONS')return route.fulfill({status:204,headers})
   let json:unknown=[]
   if(path.endsWith('/token'))json={access_token:token,refresh_token:'synthetic-refresh',expires_in:3600,token_type:'bearer',user:{id:actor}}
   if(path.endsWith('/profiles'))json={id:actor,full_name:'PCP sintético',role:'PCP',active:true}
   if(path.endsWith('/eco_settings'))json={near_days:2}
   if(path.endsWith('/eco_orders'))json={rows:[],total:0,open:0,metros:0,late:0}
   if(path.endsWith('/eco_review_history'))json={settings:{enqueue_enabled:true,dispatch_enabled:false,backfill_enabled:false,dry_run:true},rows:[{
    id:actor,file_name:'sintetico.pdf',created_at:'2026-12-14T12:00:00Z',state:'paused',attempts:0,detected_count:1,created_count:1,duplicate_count:0,error_count:0,
   }]}
   const candidate={order_id:actor,op:'700000000000001',stage:'PCP',operational_status:'AGUARDANDO',meters:10,file_name:'sintetico.pdf',eligible:true}
   if(path.endsWith('/eco_review_backfill_preview'))json={total:1,meters:10,rows:[candidate]}
   if(path.endsWith('/eco_review_backfill_prepare'))json={id:actor,rows:[candidate]}
   return route.fulfill({status:200,headers,json})
  })
  await page.goto('/kanban/')
  await page.getByRole('textbox',{name:'E-mail'}).fill('pcp@example.test')
  await page.getByLabel('Senha').fill('senha-sintetica')
  await page.getByRole('button',{name:'Entrar'}).click()
  await page.getByRole('navigation').getByRole('button',{name:'Importar OP'}).click()
  await expect(page.getByText('As peças confirmadas também serão disponibilizadas no sistema de revisão.')).toBeVisible()
  await page.getByText('Histórico de sincronização').click()
  await expect(page.getByText(/sintetico\.pdf · Pausado/)).toBeVisible()
  await page.getByRole('button',{name:'Carga histórica seletiva'}).click()
  await expect(page.getByText(/Envio histórico desativado/)).toBeVisible()
  await page.getByRole('button',{name:'Buscar OPs'}).click()
  await expect(page.getByRole('checkbox',{name:/700000000000001/})).toBeVisible()
  await page.getByRole('checkbox',{name:/700000000000001/}).check()
  await page.getByRole('textbox',{name:'Justificativa'}).fill('Conferência sintética')
  await page.getByRole('button',{name:'Simular carga'}).click()
  await expect(page.getByText('Simulação de 1 OPs selecionadas.')).toBeVisible()
  await expect(page.getByRole('button',{name:'Aprovar e enfileirar'})).toBeDisabled()
  await expect(page.getByRole('button',{name:'Configurar integração'})).toHaveCount(0)
 })
}
