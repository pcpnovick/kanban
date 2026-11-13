import {createClient} from 'npm:@supabase/supabase-js@2.95.3'

const redirect = 'https://pcpnovick.github.io/kanban/'
const origins = new Set(['https://pcpnovick.github.io','http://localhost:5173','http://127.0.0.1:5173'])

Deno.serve(async request => {
  const origin = request.headers.get('Origin') || ''
  const headers = {
    'Access-Control-Allow-Origin': origins.has(origin) ? origin : redirect.slice(0,-8),
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
    'Content-Type': 'application/json',
  }
  const json = (body:unknown, status=200) => new Response(JSON.stringify(body),{status,headers})
  if(request.method==='OPTIONS') return new Response(null,{status:204,headers})
  if(request.method!=='POST') return json({error:'Método inválido.'},405)
  const token=request.headers.get('Authorization')
  if(!token?.startsWith('Bearer '))return json({error:'Sessão obrigatória.'},401)
  const url=Deno.env.get('SUPABASE_URL')!
  const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false}})
  const userClient=createClient(url,Deno.env.get('SUPABASE_ANON_KEY')!,{global:{headers:{Authorization:token}},auth:{persistSession:false}})
  const {data:{user}}=await userClient.auth.getUser(token.slice(7))
  if(!user)return json({error:'Sessão inválida.'},401)
  const {data:profile}=await userClient.from('profiles').select('active,role').eq('id',user.id).maybeSingle()
  if(!profile?.active||profile.role!=='ADMINISTRADOR')return json({error:'Acesso restrito a administradores.'},403)
  try{
    const body=await request.json()
    if(body.action==='list'){
      const output=[]
      for(let page=1;;page++){
        const {data,error}=await admin.auth.admin.listUsers({page,perPage:100})
        if(error)throw error
        const emails=new Map(data.users.map(u=>[u.id,u.email]))
        if(emails.size){
          const {data:profiles,error}=await admin.from('profiles').select('*,sectors:user_sector_permissions(*)').in('id',[...emails.keys()])
          if(error)throw error
          output.push(...profiles.map(p=>({...p,email:emails.get(p.id)})))
        }
        if(data.users.length<100)break
      }
      return json(output)
    }
    if(body.action==='invite'){
      if(!body.name?.trim()||typeof body.email!=='string'||!['ADMINISTRADOR','PCP','SUPERVISOR','OPERADOR','CONSULTA'].includes(body.role)
        ||!Array.isArray(body.sectors)||typeof body.active!=='boolean')return json({error:'Dados de cadastro inválidos.'},400)
      const {data,error}=await admin.auth.admin.inviteUserByEmail(body.email,{redirectTo:redirect})
      if(error)throw error
      const save=await userClient.rpc('eco_update_user',{p_id:data.user.id,p_name:body.name,p_role:body.role,p_active:body.active,p_sectors:body.sectors})
      if(save.error){
        await admin.auth.admin.deleteUser(data.user.id)
        throw save.error
      }
      return json({ok:true})
    }
    if(body.action==='reset'){
      const {data:target,error}=await admin.auth.admin.getUserById(body.id)
      if(error||!target.user?.email)return json({error:'Conta indisponível.'},404)
      const {data:active}=await admin.from('profiles').select('active').eq('id',body.id).maybeSingle()
      if(!active?.active)return json({error:'Conta desativada.'},400)
      const reset=await admin.auth.resetPasswordForEmail(target.user.email,{redirectTo:redirect})
      if(reset.error)throw reset.error
      const audit=await admin.from('audit_logs').insert({actor_id:user.id,entity_type:'USUÁRIO',entity_id:body.id,action:'REDEFINIÇÃO ENVIADA'})
      if(audit.error)throw audit.error
      return json({ok:true})
    }
    return json({error:'Ação inválida.'},400)
  }catch(error){
    console.error(error)
    return json({error:'Não foi possível concluir a operação administrativa.'},400)
  }
})
