// EngageFlow 4.2 - automation
const home = 'https://engageflow-api.thanush-hb.workers.dev/'
const bytes = text => new TextEncoder().encode(text)
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)))
const hash = text => crypto.subtle.digest('SHA-256', bytes(text))
function reply(text, status=200, extra={}) {
  return new Response(text, {status, headers:{
    'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer',
    'X-Frame-Options':'DENY', 'Content-Type':'text/plain; charset=utf-8', ...extra
  }})
}
const fallbackId = '' // Keep the same numeric ID here if you used fallbackId before
const receipts = 'CREATE TABLE IF NOT EXISTS ef_receipts(kind TEXT PRIMARY KEY, received TEXT NOT NULL)'
async function receive(request,env,ctx){
  if(!env.META_APP_SECRET || !env.DB)return reply('Webhook setup incomplete',503)
  const hex=request.headers.get('X-Hub-Signature-256')?.match(/^sha256=([0-9a-f]{64})$/i)?.[1]
  if(!hex)return reply('Missing signature',403)
  const body=await request.arrayBuffer()
  const key=await crypto.subtle.importKey('raw',bytes(env.META_APP_SECRET.trim()),{name:'HMAC',hash:'SHA-256'},false,['verify'])
  const sig=Uint8Array.from(hex.match(/../g),x=>parseInt(x,16))
  if(!await crypto.subtle.verify('HMAC',key,sig,body))return reply('Invalid signature',403)
  let payload
  try{payload=JSON.parse(new TextDecoder().decode(body))}catch{return reply('Invalid event',400)}
  if(payload?.object!=='instagram'||!Array.isArray(payload.entry))return reply('Ignored')
  const id=accountId(env)
  if(!/^\d{5,25}$/.test(id))return reply('Check /verify',503)
  const kinds=new Set()
  for(const entry of payload.entry){
    if(String(entry?.id)!==id){kinds.add('Test or different account');continue}
    kinds.add('Signed Instagram event')
    for(const change of entry.changes||[]){
      if(change.field==='comments' && String(change.value?.from?.id)!==id)kinds.add('Comment')
    }
    for(const m of entry.messaging||[]){
      if(m.postback && String(m.recipient?.id)===id)kinds.add('Button tap')
      if(m.message && !m.message.is_echo && String(m.sender?.id)!==id && String(m.recipient?.id)===id)kinds.add('Incoming DM')
    }
  }
  if(kinds.size){
    await env.DB.prepare(receipts).run()
    await env.DB.batch([...kinds].map(kind=>env.DB.prepare('INSERT OR REPLACE INTO ef_receipts(kind,received) VALUES(?,CURRENT_TIMESTAMP)').bind(kind)))
  }
  if(ctx && kinds.has('Signed Instagram event'))ctx.waitUntil(processEvents(env,payload.entry,id))
  return reply('EVENT_RECEIVED')
}
function accountId(env){
 const raw=fallbackId||env.IG_ACCOUNT_ID
 if(typeof raw!=='string')return ''
 return raw.trim().replace(/^IG_ACCOUNT_ID\s*=\s*/,'').replace(/^"([0-9]+)"$/,'$1').replace(/^'([0-9]+)'$/,'$1').replace(/[\u200B-\u200D\uFEFF]/g,'').trim()
}
export default { async scheduled(event,env,ctx){ctx.waitUntil(scheduledJobs(env))},
 async fetch(req, env,ctx) {
  let stage='Worker settings'
  try {
    const url = new URL(req.url)
    if(url.pathname==='/verify/')url.pathname='/verify'
    const q = url.searchParams
    if(url.origin+'/' !== home) return reply('Use the production Worker address.',400)
    const asset=installAsset(req,url.pathname)
    if(asset)return asset
    if(url.pathname.startsWith('/r/'))return await redirectLink(req,env,url.pathname.slice(3))
    if(url.pathname === '/webhook'){
      if(req.method==='POST')return await receive(req,env,ctx)
      if(req.method!=='GET')return reply('Unsupported method',405)
      if(env.VERIFY_TOKEN && q.get('hub.verify_token')===env.VERIFY_TOKEN &&
         q.get('hub.mode')==='subscribe' && q.get('hub.challenge')) return reply(q.get('hub.challenge'))
      return reply('Verification failed',403)
    }
    if(req.method!=='GET'&&!(req.method==='POST'&&url.pathname==='/automation')) return reply('GET only',405)
    if(url.pathname==='/' && !url.search) return reply('EngageFlow 4.2 online. See /automation for delivery mode.')
    if(!env.DB || !env.META_APP_SECRET || (!env.META_LOGIN_URL && !env.META_APP_ID) ||
       !env.OWNER_PASSWORD || env.OWNER_PASSWORD.length<20 || !env.TOKEN_KEY || env.TOKEN_KEY.length<32)
      return reply('Check DB binding and Worker secrets.',503)
    stage='L1 - copy the full Login URL from Meta into META_LOGIN_URL'
    const login = new URL('https://www.facebook.com/dialog/oauth')
    const params = login.searchParams
    if(env.META_APP_ID){
      params.set('client_id',String(env.META_APP_ID).trim())
      if(!env.META_CONFIG_ID)return reply('Set META_CONFIG_ID for direct login.',503)
      params.set('config_id',env.META_CONFIG_ID)
      params.set('override_default_response_type','true')
    }else{
      const original = new URL(env.META_LOGIN_URL.trim().replace(/^["']|["']$/g,'').replaceAll('&amp;', '&'))
      if(original.origin!=='https://www.facebook.com' || !/^\/(v\d+\.\d+\/)?dialog\/oauth\/?$/.test(original.pathname))
        return reply('L3 - expected the Meta Facebook OAuth Login URL. Set META_APP_ID to use direct setup.',400)
      login.pathname=original.pathname
      login.search=original.search
    }
    if(!/^\d+$/.test(params.get('client_id'))) return reply('L4 - set META_APP_ID to the numeric Meta app ID.',400)
    if(!/^\d+$/.test(params.get('config_id'))) return reply('L5 - select a Unified Login configuration and copy its full Login URL.',400)
    params.set('redirect_uri',home)
    const sql = s => env.DB.prepare(s)
    if(url.pathname==='/automation'||url.pathname==='/events'||url.pathname==='/connect'||url.pathname==='/verify'){
      stage='A1 - owner authentication'
      if(!/^[ -~]+$/.test(env.OWNER_PASSWORD)) return reply('A2 - use a random ASCII OWNER_PASSWORD of at least 20 characters.',503)
      if(!req.headers.has('Authorization')) return reply('Owner login required',401,{'WWW-Authenticate':'Basic realm="EngageFlow"'})
      const supplied=await hash(req.headers.get('Authorization')||'')
      const expected=await hash('Basic '+btoa('owner:'+env.OWNER_PASSWORD))
      if(!crypto.subtle.timingSafeEqual(supplied,expected))
        return reply('Owner login required',401,{'WWW-Authenticate':'Basic realm="EngageFlow"'})
      if(url.pathname==='/automation'){stage='Automation settings';return await panel(req,env)}
      if(url.pathname==='/events'){
        stage='Webhook history'
        await sql(receipts).run()
        const {results}=await sql('SELECT kind,received FROM ef_receipts ORDER BY received DESC').all()
        return reply('EngageFlow 4.2 · Check /automation for delivery mode.\nLatest signed deliveries (UTC)\n'+(results.map(r=>r.received+'  '+r.kind).join('\n')||'None received yet.'))
      }
      if(url.pathname==='/verify'){

        const raw = fallbackId || env.IG_ACCOUNT_ID
        if(raw==null){
          const typo=Object.keys(env).some(k=>k!=='IG_ACCOUNT_ID'&&k.toUpperCase().replace(/[^A-Z]/g,'')==='IGACCOUNTID')
          return reply(typo?'V1a - correct the variable name to IG_ACCOUNT_ID (exact case and underscores).':'V1b - production Worker has no IG_ACCOUNT_ID. Check the active deployment and Production variables.',400)
        }
        if(typeof raw!=='string')return reply('V1c - replace the numeric or JSON binding with Text to avoid rounding.',400)
        const id=accountId(env)
        if(!id)return reply('V1d - IG_ACCOUNT_ID is empty.',400)
        if(!/^[0-9]+$/.test(id))return reply('V1e - IG_ACCOUNT_ID contains non-digit characters. Use the number under the Instagram username.',400)
        if(id.length<5||id.length>25)return reply('V1f - unexpected ID length. Copy the full numeric Instagram ID.',400)
        stage='V2 - reading login record from DB'
        const row=await sql('SELECT sealed FROM ef_login WHERE id=1').first()
        if(!row?.sealed)return reply('V2 - no saved authorization. Start at /connect.',409)
        stage='V3 - check that TOKEN_KEY still matches the key used at login'
        const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0))
        const [iv,cipher]=row.sealed.split('.').map(decode)
        const key=await crypto.subtle.importKey('raw',await hash(env.TOKEN_KEY),'AES-GCM',false,['decrypt'])
        const token=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv},key,cipher))
        stage='V4 - reading Instagram profile from Meta'
        const r=await fetch('https://graph.facebook.com/v24.0/'+id+'?fields=id,username,media_count',{
          headers:{Authorization:'Bearer '+token},redirect:'manual'
        })
        const profile=await r.json()
        if(!r.ok || profile?.id!==id || !profile.username){
          const code=profile?.error?.code
          return reply('V4 - profile unavailable. HTTP '+r.status+(Number.isSafeInteger(code)?' Meta '+code:'')+'. Check the Instagram account ID and account access.',502)
        }
        return reply('Instagram profile access confirmed for @'+profile.username+'. See /automation for delivery mode.')
      }
      stage='D1-1 - check that the production D1 binding is named DB and allows table creation'
    await sql('CREATE TABLE IF NOT EXISTS ef_login (id INTEGER PRIMARY KEY, state TEXT, expires INTEGER, sealed TEXT)').run()
      const state=crypto.randomUUID()
      stage='D1-2 - failed to save login state in ef_login'
    await sql('INSERT INTO ef_login(id,state,expires) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, expires=excluded.expires').bind(state,Date.now()+600000).run()
      stage='L2 - failed to build Meta redirect'
    params.set('state',state)
      params.set('response_type','code')
      return reply('',302,{Location:login.href,'Set-Cookie':'__Host-ef='+state+'; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=600'})
    }
    if(url.pathname==='/done') return reply('Authorization token saved. Instagram account verification pending. See /automation for delivery mode.')
    if(url.pathname!=='/') return reply('Unknown path',404)
    const state=q.get('state')
    if(!state || !(req.headers.get('Cookie')||'').split(/; */).includes('__Host-ef='+state))
      return reply('Start again at /connect in the same browser.',403)
    stage='D1-3 - login state lookup'
    const result=await sql('UPDATE ef_login SET state=NULL WHERE id=1 AND state=? AND expires>?').bind(state,Date.now()).run()
    if(result.meta.changes!==1) return reply('Expired or used login. Restart at /connect.',403)
    if(q.has('error')||!q.get('code')) return reply('Authorization cancelled or incomplete.',400)
    stage='M1a - creating Meta request'
    const body=new URLSearchParams({
      client_id:params.get('client_id'),client_secret:env.META_APP_SECRET.trim(),
      redirect_uri:home,code:q.get('code'),grant_type:'authorization_code'
    }).toString()
    stage='M1b - contacting Meta'
    const r=await fetch('https://graph.facebook.com/v24.0/oauth/access_token',{
      method:'POST',redirect:'manual',body,
      headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'}
    })
    const status=' HTTP '+r.status
    if(r.status>=300 && r.status<400) return reply('M1c - unexpected redirect blocked.'+status,502)
    stage='M1d - reading Meta response'+status
    const raw=await r.text()
    let data
    try {data=JSON.parse(raw)} catch {
      if(r.ok && raw.startsWith('access_token=')) data={access_token:new URLSearchParams(raw).get('access_token')}
      else return reply('M1e - unexpected response format.'+status,502)
    }
    if(!r.ok || typeof data?.access_token!=='string' || !data.access_token){
      const ids=[data?.error?.code,data?.error?.error_subcode].filter(Number.isSafeInteger)
      return reply('M1f - Meta exchange rejected.'+status+(ids.length?' Meta '+ids.join('/') : ''),502)
    }
    stage='K1 - token encryption'
    const key=await crypto.subtle.importKey('raw',await hash(env.TOKEN_KEY),'AES-GCM',false,['encrypt'])
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const sealed=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,bytes(data.access_token))
    stage='D1-4 - storing encrypted token'
    await sql('UPDATE ef_login SET sealed=? WHERE id=1').bind(b64(iv)+'.'+b64(sealed)).run()
    return reply('',303,{Location:home+'done','Set-Cookie':'__Host-ef=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'})
  } catch { return reply('EngageFlow 4.2 setup failed at '+stage,503) }
 }
}

