import w from '../dist/worker.mjs'
import {DatabaseSync} from 'node:sqlite'
import {timingSafeEqual} from 'node:crypto'
import assert from 'node:assert/strict'
crypto.subtle.timingSafeEqual=timingSafeEqual
const db=new DatabaseSync(':memory:')
const home='https://engageflow-api.thanush-hb.workers.dev/'
const env={DB:{prepare:s=>{let a=db.prepare(s);return {first:()=>a.get(),run:()=>a.run(),bind:(...v)=>({run:()=>({meta:a.run(...v)})})}}},OWNER_PASSWORD:'x'.repeat(24),TOKEN_KEY:'z'.repeat(40),META_APP_SECRET:'mock',META_LOGIN_URL:'https://www.facebook.com/dialog/oauth?client_id=1&config_id=2&redirect_uri='+encodeURIComponent(home)}
global.fetch=async()=>Response.json({access_token:'example-secret'})
const call=(path,headers)=>w.fetch(new Request(home+path,{headers}),env)
assert.equal((await call('connect')).status,401)
const r=await call('connect',{Authorization:'Basic '+btoa('owner:'+env.OWNER_PASSWORD)})
const state=new URL(r.headers.get('location')).searchParams.get('state')
const cb='?code=abc&state='+state,h={Cookie:'__Host-ef='+state}
assert.equal((await call(cb)).status,403)
assert.equal((await call(cb,h)).status,303)
assert.equal((await call(cb,h)).status,403)
assert(!db.prepare('select sealed from ef_login').get().sealed.includes('example-secret'))
console.log('PASS')
for(const [patch,id] of [[{META_LOGIN_URL:'invalid'},'L1'],[{OWNER_PASSWORD:'😄'.repeat(20)},'A2'],[{DB:{}},'D1-1']]){
const response=await w.fetch(new Request(home+'connect',{headers:{Authorization:'Basic '+btoa('owner:'+env.OWNER_PASSWORD)}}),{...env,...patch})
assert((await response.text()).includes(id))
}
console.log('Diagnostics passed')
for(const patch of [{META_LOGIN_URL:env.META_LOGIN_URL.split('&redirect_uri')[0]},{META_APP_ID:'123',META_CONFIG_ID:'456',META_LOGIN_URL:'invalid'}]){
 const res=await w.fetch(new Request(home+'connect',{headers:{Authorization:'Basic '+btoa('owner:'+env.OWNER_PASSWORD)}}),{...env,...patch})
 assert.equal(res.status,302)
 const p=new URL(res.headers.get('location')).searchParams
 assert.equal(p.get('redirect_uri'),home)
 assert.equal(p.get('client_id'),patch.META_APP_ID||'1')
}
for(const [mock,id] of [
 [()=>{throw Error('private')},'M1b'],
 [()=>Response.redirect('https://example.com'),'M1c'],
 [()=>new Response('private',{status:503}),'M1e'],
 [()=>Response.json({error:{message:'private',code:100}},{status:400}),'Meta 100'],
 [()=>new Response('access_token=private'),'ok']]){
 const start=await call('connect',{Authorization:'Basic '+btoa('owner:'+env.OWNER_PASSWORD)})
 const s=new URL(start.headers.get('location')).searchParams.get('state')
 global.fetch=async (u,opt)=>{if(opt.redirect!=='manual')throw Error();return mock()}
 const response=await call('?code=abc&state='+s,{Cookie:'__Host-ef='+s})
 const text=await response.text()
 assert(!text.includes('private'))
 assert(id==='ok'?response.status===303:text.includes(id))
}
console.log('exchange checks passed')
const owner={Authorization:'Basic '+btoa('owner:'+env.OWNER_PASSWORD)}
assert.equal((await call('verify')).status,401)
assert.equal((await call('verify',owner)).status,400)
env.IG_ACCOUNT_ID='123456789'
global.fetch=async (url,opt)=>{assert.equal(opt.headers.Authorization,'Bearer private');return Response.json({id:env.IG_ACCOUNT_ID,username:'mockshop'})}
assert.match(await (await call('verify',owner)).text(),/@mockshop/)
global.fetch=async()=>Response.json({error:{code:190,message:'private'}},{status:400})
const message=await (await call('verify',owner)).text()
assert(message.includes('190')&&!message.includes('private'))
console.log('verification passed')
for(const [value,code] of [[undefined,'V1b'],[12345678,'V1c'],[' ','V1d'],['@invalid','V1e'],['123','V1f'],['"123456789"','V4']]){
 env.IG_ACCOUNT_ID=value
 assert((await (await call('verify',owner)).text()).startsWith(code))
}
console.log('ID checks passed')
import {createHmac} from 'node:crypto'
env.IG_ACCOUNT_ID='123456789'
env.VERIFY_TOKEN='sample'
env.DB={prepare:s=>{const a=db.prepare(s);return {run:()=>a.run(),all:()=>({results:a.all()}),bind:v=>()=>a.run(v)}},batch:xs=>xs.map(x=>x())}
assert.equal((await call('events')).status,401)
assert.equal(await (await call('webhook?hub.mode=subscribe&hub.verify_token=sample&hub.challenge=111')).text(),'111')
function post(id,key='mock'){
 const body=JSON.stringify({object:'instagram',entry:[{id,changes:[{field:'comments',value:{text:'confidential'}}],messaging:[{sender:{id:'1'},recipient:{id},message:{text:'confidential'}}]}]})
 return w.fetch(new Request(home+'webhook',{method:'POST',body,headers:{'X-Hub-Signature-256':'sha256='+createHmac('sha256',key).update(body).digest('hex')}}),env)
}
assert.equal((await post(env.IG_ACCOUNT_ID,'wrong')).status,403)
await post('000')
assert(!(await (await call('events',owner)).text()).includes('Incoming DM'))
assert.equal((await post(env.IG_ACCOUNT_ID)).status,200)
const report=await (await call('events',owner)).text()
assert(report.includes('Comment')&&report.includes('Incoming DM')&&!report.includes('confidential'))
console.log(report)
{
env.DB={prepare(sql){
 const a=db.prepare(sql)
 function build(...args){return {run:()=>({meta:a.run(...args)}),first:()=>a.get(...args),all:()=>({results:a.all(...args)}),bind:build}}
 return build()
},batch:list=>list.map(s=>s.all())}
const id=env.IG_ACCOUNT_ID
const legacy={keyword:'LINK',gate:true,mode:'live',revision:'old',url:'https://example.org/1',delivery:'Old',start:Date.now()-3000}
db.exec('CREATE TABLE ef_rule(account TEXT PRIMARY KEY,body TEXT)')
db.prepare('insert into ef_rule values(?,?)').run(id,JSON.stringify(legacy))
const state=async()=> (await call('automation?state',owner)).json()
const update=async patch=>w.fetch(new Request(home+'automation?state',{method:'POST',headers:{...owner,origin:new URL(home).origin,'Content-Type':'application/json'},body:JSON.stringify({rev:(await state()).rev,...patch})}),env)
assert.equal((await state()).rules[0].mode,'live')
assert.equal((await state()).rules[0].revision,'old')
const specific={name:'Reel',mode:'live',trigger:'comment',media:'987654',keys:'link,shop',publicReply:'Check DMs',opening:'Follow me',url:'https://example.org/2',delivery:'Reel',gate:true,quick:true,confirm:true}
assert.equal((await update({...specific,confirm:false})).status,400)
assert.equal((await update(specific)).status,200)
assert.equal((await update(specific)).status,409)
assert.equal((await update({...specific,rev:0})).status,409)
let posts=[],follow=true,failPublic=false
global.fetch=async(url,o)=>{
 if(url.includes('/media?'))return Response.json({data:[{id:'987654',caption:'Cool reel',media_product_type:'REELS'}]})
 if(url.endsWith('?fields=username'))return Response.json({username:'sample_account'})
 if(o.method==='GET')return Response.json({is_user_follow_business:follow})
 if(failPublic&&url.endsWith('/replies'))return Response.json({error:{code:10}},{status:403})
 posts.push([url,JSON.parse(o.body)])
 return Response.json({message_id:'ok',recipient_id:'123'})
}
async function send(mid,text,media=null,payload){
 const body=JSON.stringify({object:'instagram',entry:[{id,time:Date.now(),changes:media?[{field:'comments',value:{id:mid,media:{id:media},from:{id:'123'},text}}]:[],messaging:media?[]:[{recipient:{id},sender:{id:'123'},... (text==='postback'?{postback:{mid,payload}}:{message:{mid,text,quick_reply:{payload}}}),timestamp:Date.now()}]}]})
 let job
 const r=await w.fetch(new Request(home+'webhook',{method:'POST',body,headers:{'X-Hub-Signature-256':'sha256='+createHmac('sha256',env.META_APP_SECRET).update(body).digest('hex')}}),env,{waitUntil:j=>job=j})
 assert.equal(r.status,200);await job
}
follow=false;await send('33','link','987654')
await send('33','link','987654')
assert.equal(posts.length,2)
assert.match(posts[0][1].message.text,/Follow me/)
assert.match(posts[1][0],/33\/replies/)
follow=false;await send('34','check');assert.match(posts.at(-1)[1].message.text,/again/)
follow=true;await send('35','check');await send('36','check')
assert.equal(posts.length,4);assert.match(posts.at(-1)[1].message.text,/org\/2/)
await send('37','link','444444')
await send('38','check')
assert.match(posts.at(-1)[1].message.text,/org\/1/)
const dm={...specific,keys:'dm',name:'Inbox',trigger:'dm',skip:true}
assert.equal((await update(dm)).status,200)
await send('39','dm')
assert.match(posts.at(-1)[1].message.text,/org\/2/)
follow=false;await send('40','dm')
const p=posts.at(-1)[1].message.quick_replies[0].payload
follow=true;await send('41','Check follow',null,p)
assert.match(posts.at(-1)[1].message.text,/org\/2/)
const count=posts.length
const rule=(await state()).rules[0]
assert.equal((await update({...rule,mode:'test'})).status,200)
await send('42','dm')
assert.equal(posts.length,count)
assert.equal((await update({...rule,mode:'off'})).status,200)
await send('43','dm');assert.equal(posts.length,count)
assert.equal((await update({id:rule.id,remove:true})).status,200)
assert.equal((await state()).rules.length,2)
follow=false;await send('44','LINK','987654')
const before=posts.length
follow=undefined
await send('45','CHECK')
assert.equal(posts.length,before)
db.exec('UPDATE ef_route SET expires=1')
follow=true
await send('46','CHECK')
assert.equal(posts.length,before)
failPublic=true
await send('47','link','987654')
await send('47','link','987654')
assert.equal(posts.length,before+1)
assert((await state()).events.some(e=>e.status.includes('public reply failed')))
console.log('phase 5 passed', (await state()).stats)
failPublic=false
const rich={...specific,name:'Multi',media:'888888',keys:'MULTI',buttons:true,variants:true,publicReply:'Inbox!\nSent!',url2:'https://example.org/second',title2:'Second',url3:'https://example.org/third'}
assert.equal((await update({...rich,url2:'javascript:alert(1)'})).status,400)
assert.equal((await update({...rich,title1:'x'.repeat(21)})).status,400)
assert.equal((await update(rich)).status,200)
follow=undefined;await send('48','multi','888888')
const btn=posts.at(-2)[1].message.attachment.payload.buttons[0]
assert.equal(btn.type,'postback')
assert(['Inbox!','Sent!'].includes(posts.at(-1)[1].message))
assert.equal(btn.title,'Click here');follow=true
const mark=posts.length
await send('49','postback',null,'ef:old')
assert.equal(posts.length,mark)
await send('50','postback',null,btn.payload)
await send('50','postback',null,btn.payload)
assert.equal(posts.length,mark+1)
const links=posts.at(-1)[1].message.attachment.payload.buttons
assert.equal(links.length,3);assert.equal(links[1].url,rich.url2)
const reel=(await state()).reels.find(x=>x.bucket==='888888')
assert.equal(reel.resources,1);assert.equal(reel.attempts,2);assert.equal(reel.accepted,2)
const normal=global.fetch
let rejects=0
global.fetch=async(url,o)=>{if(o.body&&JSON.parse(o.body).message?.attachment){rejects++;return Response.json({error:{code:100}},{status:400})}return normal(url,o)}
follow=false;await send('51','multi','888888')
assert.match(posts.at(-2)[1].message.text,/CHECK/)
follow=true;await send('52','CHECK')
assert.equal(rejects,2)
assert.match(posts.at(-1)[1].message.text,/third/)
assert((await state()).events[0].status.includes('text fallback'))
global.fetch=normal
const flow=()=>posts.at(-1)[1].message.attachment.payload
await send('53','multi','888888')
assert.equal(posts.at(-2)[1].message.attachment.payload.buttons[0].url,rich.url)
assert.equal(posts.at(-2)[1].recipient.comment_id,'53')
follow=false
await send('54','multi','888888')
const buttons=posts.at(-2)[1].message.attachment.payload.buttons
assert.deepEqual(buttons.map(x=>x.title),['Visit Profile',"I'm following ✅"])
assert.equal(buttons[0].url,'https://www.instagram.com/sample_account/')
await send('55','postback',null,buttons[1].payload)
assert.deepEqual(flow().buttons,buttons)
follow=true
await send('56','postback',null,buttons[1].payload)
assert.equal(flow().buttons[0].url,rich.url)
const n=posts.length
await send('57','postback',null,buttons[1].payload)
assert.equal(posts.length,n)
global.fetch=async(url,o)=>url.includes('is_user_follow_business')?Response.json({error:{code:100}},{status:400}):normal(url,o)
await send('58','multi','888888')
const starter=posts.at(-2)[1].message.attachment.payload.buttons[0]
assert.equal(starter.title,'Click here')
global.fetch=normal
follow=false
await send('59','postback',null,starter.payload)
assert.equal(flow().text,rich.opening)
assert.deepEqual(flow().buttons,buttons)
follow=true
await send('60','CHECK')
assert.equal(flow().buttons[0].url,rich.url)
assert.equal((await update({...rich,trigger:'dm',keys:'inbox',skip:false})).status,200)
await send('61','inbox')
assert.equal(flow().buttons[0].url,rich.url)
follow=false
await send('62','inbox')
assert.equal(flow().buttons[0].title,'Visit Profile')
assert.equal((await update({id:(await state()).rules[0].id,remove:true})).status,200)
console.log('Two-path tests passed')
assert.equal((await update({id:(await state()).rules[0].id,remove:true})).status,200)
console.log('Phase 6 tests passed')
const smart={...rich,trigger:'both',media:'',keys:'rocket',name:'Rocket',track:true,dedup:true,followup:true,reminderText:'Checking in',openingAlt:'Welcome\nHi',deliveryAlt:'Enjoy',introTitle:'Start',profileTitle:'Open page',followTitle:'Ready'}
assert.equal((await update(smart)).status,200)
const smartId=(await state()).rules[0].id
const cron=async()=>{let job;await w.scheduled({},env,{waitUntil:x=>job=x});await job}
follow=false
await send('100','rocket')
assert.deepEqual(flow().buttons.map(x=>x.title),['Open page','Ready'])
assert(['Follow me','Welcome','Hi'].includes(flow().text))
const q=posts.length
await send('101','rocket')
await send('102','rocket','333333')
await cron()
assert.equal(posts.length,q)
db.exec('UPDATE ef_job SET due=1')
await cron();await cron()
assert.equal(posts.length,q+1)
assert.match(posts.at(-1)[1].message.text,/Checking in.*\n.*STOP/)
follow=true
await send('103','CHECK')
assert.equal(flow().buttons.length,3)
const dest=flow().buttons[0].url.slice(home.length)
assert(dest.startsWith('r/'))
assert.equal((await call(dest,{'user-agent':'facebookexternalhit'})).status,302)
assert.equal((await call(dest)).headers.get('location'),smart.url)
assert.equal((await call(dest+'?url=https://evil.example')).headers.get('location'),smart.url)
let metrics=await state()
assert.equal(metrics.targets.find(x=>x.target===smart.url).hits,2)
assert.equal(metrics.journeys.find(x=>x.rid===smartId).clicked,1)
assert.equal(metrics.journeys.find(x=>x.rid===smartId).starts,1)
assert.equal((await call('r/nonsense')).status,404)
db.exec('DELETE FROM ef_lock')
follow=false
await send('104','rocket','222222')
assert.equal(db.prepare('SELECT count(*) n FROM ef_job').get().n,0)
db.exec('DELETE FROM ef_lock')
await send('105','rocket')
db.exec('UPDATE ef_job SET due=1,deadline=1')
const cnt=posts.length
await cron()
assert.equal(posts.length,cnt)
db.exec('DELETE FROM ef_lock')
await send('106','rocket')
await send('107','STOP')
db.exec('UPDATE ef_job SET due=1')
await cron()
assert.equal(posts.length,cnt+1)
assert.equal((await update({id:smartId,remove:true})).status,200)
assert.equal((await call(dest)).headers.get('location'),smart.url)
console.log('Phase 7 passed')
const wildcard={...specific,anyComment:true,keys:'',publicReply:'',name:'Everything',gate:false,url:'https://example.org/all'}
for(const patch of [{media:''},{trigger:'dm'},{trigger:'both'},{confirm:false},{anyComment:false}])assert.equal((await update({...wildcard,...patch})).status,400)
assert.equal((await update(wildcard)).status,200)
assert.equal((await update(wildcard)).status,409)
const saved=(await state()).rules[0]
assert.deepEqual(saved.keys,[])
const start=posts.length
await send('201','🔥','987654')
await send('201','🔥','987654')
await send('202','love this reel','987654')
await send('203','🔥','111111')
await send('204','🔥')
assert.equal(posts.length,start+2)
assert.match(posts.at(-1)[1].message.text,/org\/all/)
follow=true
await send('205','link','987654')
assert.equal(posts.length,start+4)
assert.match(posts.at(-2)[1].message.text,/org\/2/)
assert.equal((await update({...saved,mode:'off'})).status,200)
await send('206','🔥','987654')
assert.equal(posts.length,start+4)
assert.equal((await update({id:saved.id,remove:true})).status,200)
console.log('Any comment routing passed')
if(process.argv[2]==='ui'){
 const {createServer}=await import('node:http')
 createServer(async(req,res)=>{
 const body=[];for await(const b of req)body.push(b)
 const resp=await w.fetch(new Request(home+req.url.slice(1),{method:req.method,headers:{...owner,origin:new URL(home).origin,'Content-Type':'application/json'},body:body.length?Buffer.concat(body):undefined}),env)
 res.writeHead(resp.status,Object.fromEntries(resp.headers)).end(Buffer.from(await resp.arrayBuffer()))
 }).listen(4596,'127.0.0.1')
}
}
