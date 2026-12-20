const DAY=86400000
const tables=[
 'CREATE TABLE IF NOT EXISTS ef_rule(account TEXT PRIMARY KEY,body TEXT)',
 'CREATE TABLE IF NOT EXISTS ef_attempt(event TEXT PRIMARY KEY,status TEXT,created INTEGER)',
 'CREATE TABLE IF NOT EXISTS ef_pending(actor TEXT PRIMARY KEY,expires INTEGER)',
 'CREATE TABLE IF NOT EXISTS ef_book(account TEXT PRIMARY KEY,body TEXT,rev INTEGER)',
 'CREATE TABLE IF NOT EXISTS ef_route(actor TEXT PRIMARY KEY,revision TEXT,expires INTEGER)',
 'CREATE TABLE IF NOT EXISTS ef_metric(event TEXT PRIMARY KEY,account TEXT,rid TEXT,kind TEXT,created INTEGER,verified INTEGER DEFAULT 0,sent INTEGER DEFAULT 0,resource INTEGER DEFAULT 0,failed INTEGER DEFAULT 0)',
 'CREATE INDEX IF NOT EXISTS ef_metric_time ON ef_metric(account,created)'
]
async function setup(db){
 await db.batch(tables.slice(0,-1).map(s=>db.prepare(s)))
 await db.prepare(tables.at(-1)).run()
}
const initialized=new WeakSet()
async function book(env){
 const db=env.DB,id=accountId(env)
 if(!initialized.has(db)){
 await db.batch([...extraTables.slice(0,6).map(q=>db.prepare(q)),
 db.prepare('CREATE TABLE IF NOT EXISTS ef_detail(event TEXT PRIMARY KEY,media TEXT,attempted INTEGER,created INTEGER)'),
 db.prepare('CREATE TABLE IF NOT EXISTS ef_origin(actor TEXT PRIMARY KEY,media TEXT,expires INTEGER)')])
 await db.batch(extraTables.slice(6).map(q=>db.prepare(q)))
 initialized.add(db)
 }
 let record
 const read=()=>db.prepare('SELECT body,rev FROM ef_book WHERE account=?').bind(id).first()
 try{record=await read()}catch(e){await setup(db);record=await read()}
 if(!record){
   await setup(db)
   const old=await db.prepare('SELECT body FROM ef_rule WHERE account=?').bind(id).first()
   const rules=[]
   if(old){
     const r=JSON.parse(old.body)
     rules.push({...r,id:'original',name:r.keyword+' delivery',keys:[r.keyword],trigger:'both',media:'',opening:'Thanks for your interest! Follow this account to receive the link.',publicReply:'',quick:false,skip:false,revision:r.revision||'original'})
   }
   await db.prepare('INSERT OR IGNORE INTO ef_book VALUES(?,?,1)').bind(id,JSON.stringify(rules)).run()
   record=await read()
 }
 return {rules:JSON.parse(record.body),rev:record.rev}
}
async function graphFor(env){
 const row=await env.DB.prepare('SELECT sealed FROM ef_login WHERE id=1').first()
 const [iv,cipher]=row.sealed.split('.').map(s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)))
 const secret=await crypto.subtle.importKey('raw',await hash(env.TOKEN_KEY),'AES-GCM',false,['decrypt'])
 const token=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv},secret,cipher))
 return async(path,body)=>{
   const res=await fetch('https://graph.facebook.com/v24.0/'+path,{method:body?'POST':'GET',redirect:'manual',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})
   const data=await res.json()
   if(!res.ok||data.error)throw Error('Meta '+res.status+' / '+(Number(data.error?.code)||0))
   return data
 }
}
const safeError=e=>/^Meta \d+ \/ \d+$/.test(e.message)?e.message:'Request failed · check Profile'
const json=(data,status=200)=>reply(JSON.stringify(data),status,{'Content-Type':'application/json'})
function cleanRule(input){
 const r={}
 for(const [k,max] of Object.entries({name:80,opening:700,publicReply:2004,delivery:900,url:900,media:30,label:150})){
   r[k]=String(input[k]??'').trim()
   if(r[k].length>max)throw Error('Shorten '+k)
 }
 r.anyComment=input.anyComment===true
 if(r.anyComment&&(input.trigger!=='comment'||!r.media))throw Error('Choose one post or reel for Any comment.')
 if(!r.name)throw Error('Enter an automation name.')
 r.keys=r.anyComment?[]:[...new Set(String(input.keys||'').split(',').map(k=>k.trim().toUpperCase()).filter(Boolean))]
 if((!r.anyComment&&!r.keys.length)||r.keys.length>15||r.keys.some(k=>['CHECK','STOP'].includes(k)||k.length>50))throw Error('Enter a name and 1–15 keywords up to 50 characters. CHECK and STOP are reserved.')
 if(!['test','off','live'].includes(input.mode)||!['comment','dm','both'].includes(input.trigger))throw Error('Select a mode and trigger.')
 r.mode=input.mode;r.trigger=input.trigger
 if(r.trigger==='dm'){r.media='';r.publicReply=''}
 if(r.media&&(!/^\d{5,30}$/.test(r.media)||r.trigger!=='comment'))throw Error('A specific post requires the Comments trigger.')
 for(const k of ['gate','quick','skip','buttons','variants'])r[k]=input[k]===true
 const replies=r.variants?r.publicReply.split(/\r?\n/).map(v=>v.trim()).filter(Boolean):[r.publicReply]
 if(replies.length>5||replies.some(v=>v.length>400))throw Error('Use up to five replies of 400 characters each.')
 if(r.variants)r.publicReply=replies.join('\n')
 for(const k of ['url2','url3','title1','title2','title3'])r[k]=String(input[k]||'').trim()
 const links=linksFor(r)
 if(!r.url&&(r.mode==='live'||links.length))throw Error('Use a public HTTPS resource link.')
 for(const {url,title} of links){
   if(title.length>20)throw Error('Keep button titles within 20 characters.')
   if(!/^https:\/\//i.test(url)||/\s/.test(url)||!URL.canParse(url)||new URL(url).username||new URL(url).hostname.endsWith('preview.chatgpt.site'))throw Error('Use a public HTTPS resource link.')
 }
 if(!r.delivery||plain(r).length>950||r.gate&&!r.opening)throw Error('Enter your messages. Keep delivery text and links within 950 characters.')
 if(r.buttons&&r.gate&&r.opening.length>640&&r.mode!=='off')throw Error('Keep the follow prompt within 640 characters.')
 if(r.buttons&&r.delivery.length>640)throw Error('Keep button messages within 640 characters.')
 for(const k of ['track','dedup','followup'])r[k]=input[k]===true
 for(const k of ['introTitle','profileTitle','followTitle']){
   r[k]=String(input[k]||'').trim()
   if(r[k].length>20)throw Error('Keep button labels within 20 characters.')
 }
 r.followup=r.followup&&r.gate&&r.trigger!=='comment'
 r.reminderText=String(input.reminderText||'Still want your link?').trim()
 if(!r.reminderText||r.reminderText.length>400)throw Error('Use 1–400 characters for the reminder.')
 for(const k of ['openingAlt','deliveryAlt']){
   const lines=String(input[k]||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)
   if(lines.length>4||lines.some(x=>x.length>640||k==='deliveryAlt'&&plain({...r,delivery:x}).length>950))throw Error('Use up to four alternatives of 640 characters each. Keep delivery and URLs within 950 characters.')
   r[k]=lines.join('\n')
 }
 return r
}
function linksFor(r){
 return [r.url,r.url2,r.url3].map((url,i)=>({type:'web_url',title:r['title'+(i+1)]||(i?'Link '+(i+1):'Get link 🔗'),url})).filter(x=>x.url)
}
function plain(r){
 const links=linksFor(r)
 return [r.delivery,...links.map(x=>links.length>1?x.title+' · '+x.url:x.url)].join('\n')
}
function overlap(a,b){
 if(a.anyComment||b.anyComment)return !!(a.anyComment&&b.anyComment&&a.media===b.media)
 return a.keys.some(k=>b.keys.includes(k))&&((a.trigger!=='comment'&&b.trigger!=='comment')||(a.trigger!=='dm'&&b.trigger!=='dm'&&a.media===b.media))
}
async function panel(req,env){
 const db=env.DB,id=accountId(env)
 if(!/^\d{5,25}$/.test(id))return reply('Restore your numeric fallbackId or IG_ACCOUNT_ID and open /verify.',400)
 const url=new URL(req.url)
 if(req.method==='GET'&&!url.search){
   const nonce=crypto.randomUUID()
   return reply(renderUI(nonce),200,{'Referrer-Policy':'same-origin','Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'; connect-src 'self'; manifest-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'; base-uri 'none'"})
 }
 if(req.method==='GET'&&url.searchParams.has('profile')){
   try{
    const {username,name,profile_picture_url,followers_count,media_count}=await (await graphFor(env))(id+'?fields=username,name,profile_picture_url,followers_count,media_count')
    return json({username,name,image:profile_picture_url,followers:followers_count,posts:media_count})
   }catch(e){return json({error:safeError(e)},502)}
 }
 if(req.method==='GET'&&url.searchParams.has('media')){
   try{
     const p=new URLSearchParams({fields:'id,caption,timestamp,media_type,media_product_type,media_url,thumbnail_url,permalink',limit:'50'})
     const after=url.searchParams.get('after')
     if(after)p.set('after',after)
     const data=await (await graphFor(env))(id+'/media?'+p)
     return json({items:data.data.filter(m=>m.media_product_type!=='STORY').map(m=>({id:m.id,label:[m.media_product_type==='REELS'?'Reel':m.media_type,m.timestamp?.slice(0,10),m.caption?.slice(0,82)].filter(Boolean).join(' · '),image:m.thumbnail_url||(m.media_type!=='VIDEO'?m.media_url:null)})),after:data.paging?.next?data.paging.cursors?.after:''})
   }catch(e){return json({error:safeError(e)},502)}
 }
 const {rules,rev}=await book(env)
 if(req.method==='POST'){
   const origin=req.headers.get('Origin'),site=req.headers.get('Sec-Fetch-Site')
   if((origin!==url.origin&&(![null,'null'].includes(origin)||site!=='same-origin'))||(site&&site!=='same-origin')||req.headers.get('Content-Type')!=='application/json')return json({error:'Invalid origin or request type'},403)
   const input=await req.json().catch(()=>null)
   if(input?.rev!==rev)return json({error:'Settings changed. Refresh before saving.'},409)
   const i=rules.findIndex(x=>x.id===input.id)
   if(input.id&&i<0)return json({error:'Missing rule'},404)
   if(input.remove===true&&i>=0)rules.splice(i,1)
   else{
     let r
     try{r=cleanRule(input)}catch(e){return json({error:e.message},400)}
     if(r.mode==='live'&&input.confirm!==true)return json({error:'Please authorize live replies.'},400)
     const conflict=rules.find((x,j)=>j!==i&&x.mode!=='off'&&r.mode!=='off'&&overlap(r,x))
     if(conflict)return json({error:r.anyComment?'Any comment is already active on this post or reel in '+conflict.name+'. Pause that rule first.':'Keyword already used by '+conflict.name+' for the same trigger. Change the keyword or pause that rule.'},409)
     Object.assign(r,{id:i<0?crypto.randomUUID():rules[i].id,revision:crypto.randomUUID(),start:Date.now()})
     if(i<0)rules.unshift(r);else rules[i]=r
   }
   const update=await db.prepare('UPDATE ef_book SET body=?,rev=rev+1 WHERE account=? AND rev=?').bind(JSON.stringify(rules),id,rev).run()
   return update.meta.changes?json({ok:true}):json({error:'Refresh and retry. Another edit was saved.'},409)
 }
 const cutoff=Math.floor(Date.now()/DAY)*DAY-6*DAY
 const group=field=>db.prepare('SELECT '+field+' AS bucket,count(*) matches,sum(m.verified) verified,sum(m.sent) sent,sum(m.resource) resources,sum(m.failed) failures,sum(coalesce(d.attempted,0)) attempts,sum(CASE WHEN d.attempted=1 THEN m.sent ELSE 0 END) accepted FROM ef_metric m LEFT JOIN ef_detail d ON d.event=m.event WHERE m.account=? AND m.created>=? GROUP BY bucket ORDER BY matches DESC').bind(id,cutoff)
 const [journeys,targets,stats,days,reels,events]=await db.batch([
   db.prepare("SELECT f.rid,f.origin,count(*) starts,sum(f.verified) confirmed,sum(f.delivered) delivered,sum(f.tracked) tracked,sum(CASE WHEN f.tracked AND EXISTS(SELECT 1 FROM ef_click c WHERE c.fid=f.fid AND c.hits>0) THEN 1 ELSE 0 END) clicked FROM ef_flow f WHERE f.account=? AND f.created>=? GROUP BY f.rid,f.origin").bind(id,cutoff),
   db.prepare('SELECT f.rid,c.label,c.target,count(*) copies,sum(c.hits) hits FROM ef_click c JOIN ef_flow f ON f.fid=c.fid WHERE f.account=? AND f.created>=? AND f.tracked=1 GROUP BY f.rid,c.label,c.target ORDER BY hits DESC').bind(id,cutoff),
   group('m.rid'),group("date(m.created/1000,'unixepoch')"),group('d.media'),
   db.prepare('SELECT m.rid,m.kind,a.status,a.created FROM ef_attempt a LEFT JOIN ef_metric m ON m.event=a.event WHERE (m.account=? OR m.account IS NULL) AND a.created>=? ORDER BY a.created DESC,a.rowid DESC LIMIT 60').bind(id,cutoff)
 ])
 return json({rules,rev,journeys:journeys.results,targets:targets.results,stats:stats.results.map(x=>({...x,rid:x.bucket})),days:days.results,reels:reels.results.filter(x=>x.bucket),events:events.results})
}
async function processEvents(env,entries,id){
 const db=env.DB,{rules}=await book(env),now=Date.now()
 const active=rules.filter(r=>r.mode!=='off')
 const stmt=(q,...v)=>db.prepare(q).bind(...v)
 const actor=async user=>b64(await hash([id,'conversation',user].join(':')))
 let client
 async function event(type,mid,user,text,time,media,payload){
   if(!mid||!user||String(user)===id)return
   const word=String(text||'').trim().toUpperCase()
   const button=typeof payload==='string'&&payload.startsWith('ef:')
   const firstTap=button&&payload.endsWith(':start')
   const check=type==='DM'&&(word==='CHECK'||button)
   const who=await actor(user)
   if(type==='DM'&&word==='STOP'){
     await db.batch([stmt('INSERT OR IGNORE INTO ef_stop VALUES(?)',who),stmt('DELETE FROM ef_job WHERE actor=?',who)])
     return
   }
   let fid=crypto.randomUUID(),lock
   let rule,legacy
   if(check){
     const route=await stmt('SELECT r.revision,r.expires,o.media FROM ef_route r LEFT JOIN ef_origin o ON o.actor=r.actor AND o.expires=r.expires WHERE r.actor=?',who).first()
     media=route?.media
     if(route)fid=(await stmt('SELECT fid FROM ef_session WHERE actor=? AND expires=?',who,route.expires).first())?.fid||fid
     if(route&&route.expires>now)rule=active.find(r=>r.revision===route.revision&&r.gate)
     if(!route){
       const r=active.find(r=>r.id==='original'&&r.gate)
       if(r){
         legacy=b64(await hash([id,r.revision,user].join(':')))
         if((await stmt('SELECT expires FROM ef_pending WHERE actor=?',legacy).first())?.expires>now)rule=r
       }
     }
     if(button&&payload!=='ef:'+rule?.revision+(firstTap?':start':''))return
   }else{
     const options=active.filter(r=>r.keys.includes(word)&&(type==='DM'?r.trigger!=='comment':r.trigger!=='dm'))
     rule=options.find(r=>r.media&&r.media===String(media))||
       (type==='Comment'&&media&&active.find(r=>r.anyComment&&r.trigger==='comment'&&r.media===String(media)))||
       options.find(r=>!r.media)
   }
   const key=b64(await hash([id,type,mid].join(':')))
   if(!rule){
     if(check&&active.some(r=>r.mode==='test'))await stmt('INSERT OR IGNORE INTO ef_attempt VALUES(?,?,?)',key,'CHECK · no active request for this account',now).run()
     return
   }
   const live=rule.mode==='live'
   const stamp=Number(time)*(Number(time)<1e11?1000:1)
   if(live&&(!Number.isFinite(stamp)||stamp<rule.start-2000||stamp>now+60000||now-stamp>DAY-60000))return
   if(!(await stmt('INSERT OR IGNORE INTO ef_attempt VALUES(?,?,?)',key,'Processing',now).run()).meta.changes)return
   if(live&&!check&&rule.dedup){
     lock=who+':'+rule.id
     const claim=await stmt('INSERT INTO ef_lock VALUES(?,?) ON CONFLICT(k) DO UPDATE SET until_ms=excluded.until_ms WHERE until_ms<=?',lock,now+DAY,now).run()
     if(!claim.meta.changes)return await stmt('UPDATE ef_attempt SET status=? WHERE event=?','Live · Repeat request skipped · '+rule.name,key).run()
   }
   if(live&&!check)await stmt('INSERT INTO ef_flow(fid,account,rid,origin,created) VALUES(?,?,?,?,?)',fid,id,rule.id,type,now).run()
   const choose=(v,alt)=>{const options=[v,...(alt?alt.split('\n'):[])];return options[Math.floor(Math.random()*options.length)]}
   rule={...rule,opening:choose(rule.opening,rule.openingAlt),delivery:choose(rule.delivery,rule.deliveryAlt)}
   await stmt('INSERT INTO ef_metric(event,account,rid,kind,created) VALUES(?,?,?,?,?)',key,id,rule.id,check?'Check':type,now).run()
   const source=String(media||rule.media||'')
   let verified=0,sent=0,resource=0,attempted=0
   const log=(status,failed=0)=>db.batch([
     stmt('INSERT OR REPLACE INTO ef_detail VALUES(?,?,?,?)',key,source,attempted,now),
     stmt('UPDATE ef_attempt SET status=? WHERE event=?',(live?'Live · ':'Test · ')+status,key),
     stmt('UPDATE ef_metric SET verified=?,sent=?,resource=?,failed=? WHERE event=?',verified,sent,resource,failed,key)])
   const remember=async userId=>{
     const a=await actor(userId)
     return db.batch([stmt('INSERT OR REPLACE INTO ef_session VALUES(?,?,?)',a,fid,now+DAY),stmt('DELETE FROM ef_job WHERE actor=?',a),stmt('INSERT OR REPLACE INTO ef_route VALUES(?,?,?)',a,rule.revision,now+DAY),stmt('INSERT OR REPLACE INTO ef_origin VALUES(?,?,?)',a,source,now+DAY)])
   }
   const current=async()=> (await book(env)).rules.some(r=>r.revision===rule.revision&&r.mode==='live')
   try{
     const lookup=rule.gate
     let follows
     if(lookup&&/^\d+$/.test(user)){
       try{
         client??=await graphFor(env)
         follows=(await client(user+'?fields=is_user_follow_business')).is_user_follow_business
         verified=Number(follows===true)
       }catch(e){if(check)throw e}
     }
     const opening=rule.gate&&(!check||firstTap)&&!verified
     const intro=opening&&!check&&typeof follows!=='boolean'
     if(!live){
       if(opening&&!check)await remember(user)
       const status=follows===true?'Following':follows===false?'Not following':'Unknown'
       return await log((lookup?status+' · ':'')+(check?'CHECK':intro?'Interaction needed':opening?'Opening DM matched':'Resource matched')+' · nothing sent')
     }
     if(check&&typeof follows!=='boolean')return await log('Follow unknown · held',1)
     
     const reminder=check&&!firstTap&&!verified
     const prompt=opening||reminder
     let profileURL=''
     if(prompt&&!intro){
       try{
         client??=await graphFor(env)
         const {username}=await client(id+'?fields=username')
         if(/^[a-zA-Z0-9_.]{1,30}$/.test(username||''))profileURL='https://www.instagram.com/'+username+'/'
       }catch{}
     }
     const body=intro?'Hey! 😊 Tap below to get your link.':reminder?"Instagram hasn’t confirmed your follow yet. If you just followed, wait a moment and try again.":rule.opening
     if(!prompt&&rule.track){
       const inserts=[]
       for(const [i,k] of ['url','url2','url3'].entries())if(rule[k]){
         const token=crypto.randomUUID()
         inserts.push(stmt('INSERT INTO ef_click(token,fid,label,target) VALUES(?,?,?,?)',token,fid,rule['title'+(i+1)]||(i?'Link '+(i+1):'Get link 🔗'),rule[k]))
         rule[k]=home+'r/'+token
       }
       await db.batch(inserts)
     }
     const textBody=prompt?body+(profileURL?'\n'+profileURL:'')+'\nReply CHECK within 24 hours.':plain(rule)
     let message={text:textBody}
     const template=(text,buttons)=>({attachment:{type:'template',payload:{template_type:'button',text,buttons}}})
     if(prompt){
       const title=intro?(rule.introTitle||'Click here'):(rule.followTitle||"I'm following ✅"),payload='ef:'+rule.revision+(intro?':start':'')
       if(rule.buttons){
         const actions=profileURL?[{type:'web_url',title:rule.profileTitle||'Visit Profile',url:profileURL}]:[]
         actions.push({type:'postback',title,payload})
         message=template(body.length<=640?body:'Follow this account to get the link.',actions)
       }else if(type==='DM'&&rule.quick)message.quick_replies=[{content_type:'text',title,payload}]
     }else if(rule.buttons)message=template(rule.delivery,linksFor(rule))
     if(!await current())return await log('Rule changed · skipped')
     if(check&&verified){
       const claim=legacy?stmt('DELETE FROM ef_pending WHERE actor=? AND expires>?',legacy,now):stmt('DELETE FROM ef_route WHERE actor=? AND revision=? AND expires>?',who,rule.revision,now)
       if(!(await claim.run()).meta.changes)return await log('Already handled')
     }
     client??=await graphFor(env)
     const recipient=type==='Comment'?{comment_id:String(mid)}:{id:String(user)}
     let res,fallback=false
     attempted=1
     try{res=await client(id+'/messages',{recipient,message})}
     catch(e){
       if(e.message!=='Meta 400 / 100'||!(message.attachment||message.quick_replies)||!await current())throw e
       fallback=true
       res=await client(id+'/messages',{recipient,message:{text:textBody}})
     }
     if(!res.message_id)return await log('DM unconfirmed',1)
     sent=1
     resource=Number(!opening&&!reminder)
     if(opening&&!check)await remember(res.recipient_id||user)
     await stmt('UPDATE ef_flow SET verified=max(verified,?),delivered=max(delivered,?),tracked=max(tracked,?) WHERE fid=?',verified,resource,Number(resource&&!!rule.track),fid).run()
     if(resource)await db.batch([stmt('DELETE FROM ef_job WHERE actor=? AND revision=?',who,rule.revision),stmt('DELETE FROM ef_route WHERE actor=? AND revision=? AND expires<=?',who,rule.revision,now+DAY)])
     if(opening&&!check&&type==='DM'&&rule.followup&&stamp+23*3600000>now+3600000){
       await stmt('INSERT OR REPLACE INTO ef_job SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM ef_stop WHERE actor=?)',who,rule.revision,await privateId(env,who,String(user)),now+3600000,stamp+23*3600000,now+DAY,who).run()
     }
     const result=(intro?'Interaction prompt':opening?'Follow prompt':reminder?'Follow reminder':verified&&!check?'Direct follower resource':'Resource')+' accepted by Meta'+(fallback?' · text fallback':'')
     if(type==='Comment'&&rule.publicReply&&await current()){
       try{
         if(!/^\d+$/.test(mid))throw Error()
         const options=rule.variants?rule.publicReply.split('\n'):[rule.publicReply]
         await client(mid+'/replies',{message:options[Math.floor(Math.random()*options.length)]})
         return await log(result+' · public reply accepted')
       }catch(e){return await log(result+' · public reply failed · '+safeError(e),1)}
     }
     await log(result)
   }catch(e){
     if(lock&&!sent&&(!attempted||/^Meta 4/.test(e.message)))await stmt('DELETE FROM ef_lock WHERE k=? AND until_ms=?',lock,now+DAY).run()
     await log(safeError(e),1)
   }
 }
 for(const e of entries){
   if(String(e.id)!==id)continue
   for(const c of e.changes||[])if(c.field==='comments'&&!c.value.parent_id)await event('Comment',c.value.id,c.value.from?.id,c.value.text,e.time,c.value.media?.id)
   for(const m of e.messaging||[])if(m.postback?.payload?.startsWith('ef:')&&String(m.recipient?.id)===id)await event('DM',m.postback.mid||[m.sender?.id,m.timestamp,m.postback.payload].join('-'),m.sender?.id,'',m.timestamp,null,m.postback.payload)
   else if(m.message&&!m.message.is_echo&&String(m.recipient?.id)===id)await event('DM',m.message.mid,m.sender?.id,m.message.text,m.timestamp,null,m.message.quick_reply?.payload)
 }
 await db.batch([stmt("DELETE FROM ef_lock WHERE until_ms<?",now),stmt("DELETE FROM ef_job WHERE deadline<?",now),...['ef_route','ef_pending','ef_origin','ef_session','ef_attempt','ef_metric','ef_detail','ef_flow'].map((name,i)=>stmt('DELETE FROM '+name+' WHERE '+(i<4?'expires':'created')+'<?',i<4?now:now-7*DAY))])
}
const extraTables=[
 'CREATE TABLE IF NOT EXISTS ef_lock(k TEXT PRIMARY KEY,until_ms INTEGER)',
 'CREATE TABLE IF NOT EXISTS ef_flow(fid TEXT PRIMARY KEY,account TEXT,rid TEXT,origin TEXT,created INTEGER,verified INTEGER DEFAULT 0,delivered INTEGER DEFAULT 0,tracked INTEGER DEFAULT 0)',
 'CREATE TABLE IF NOT EXISTS ef_session(actor TEXT PRIMARY KEY,fid TEXT,expires INTEGER)',
 'CREATE TABLE IF NOT EXISTS ef_click(token TEXT PRIMARY KEY,fid TEXT,label TEXT,target TEXT,hits INTEGER DEFAULT 0)',
 'CREATE TABLE IF NOT EXISTS ef_job(actor TEXT PRIMARY KEY,revision TEXT,recipient TEXT,due INTEGER,deadline INTEGER,expires INTEGER)',
 'CREATE TABLE IF NOT EXISTS ef_stop(actor TEXT PRIMARY KEY)',
 'CREATE INDEX IF NOT EXISTS ef_flow_date ON ef_flow(account,created)',
 'CREATE INDEX IF NOT EXISTS ef_click_flow ON ef_click(fid)',
 'CREATE INDEX IF NOT EXISTS ef_job_due ON ef_job(due)'
]
async function redirectLink(req,env,token){
 if(!/^[a-f0-9-]{36}$/.test(token)||!['GET','HEAD'].includes(req.method))return reply('Unknown link',404)
 const db=env.DB
 const row=await db.prepare('SELECT target FROM ef_click WHERE token=?').bind(token).first()
 if(!row||!/^https:\/\//i.test(row.target))return reply('Unknown link',404)
 if(req.method==='GET'&&!/bot|crawler|facebookexternalhit|meta-external|preview|spider/i.test(req.headers.get('user-agent')||'')&&!/prefetch/i.test(req.headers.get('purpose')||req.headers.get('sec-purpose')||'')){
   try{await db.prepare('UPDATE ef_click SET hits=hits+1 WHERE token=?').bind(token).run()}catch{}
 }
 return reply(null,302,{Location:new URL(row.target).href,'X-Robots-Tag':'noindex, nofollow'})
}
async function privateId(env,actor,value,decode=false){
 const key=await crypto.subtle.importKey('raw',await hash('reminder:'+env.TOKEN_KEY),'AES-GCM',false,['encrypt','decrypt'])
 const raw=decode?Uint8Array.from(atob(value),c=>c.charCodeAt(0)):null
 const iv=decode?raw.slice(0,12):crypto.getRandomValues(new Uint8Array(12))
 const opts={name:'AES-GCM',iv,additionalData:bytes(actor)}
 if(decode)return new TextDecoder().decode(await crypto.subtle.decrypt(opts,key,raw.slice(12)))
 return b64([...iv,...new Uint8Array(await crypto.subtle.encrypt(opts,key,bytes(value)))])
}
async function scheduledJobs(env){
 const db=env.DB,now=Date.now(),id=accountId(env)
 await book(env)
 await db.batch(['DELETE FROM ef_lock WHERE until_ms<?','DELETE FROM ef_session WHERE expires<?','DELETE FROM ef_job WHERE deadline<?','DELETE FROM ef_flow WHERE created<?'].map((q,i)=>db.prepare(q).bind(i===3?now-7*DAY:now)))
 const {results}=await db.prepare('SELECT * FROM ef_job WHERE due<=? ORDER BY due LIMIT 3').bind(now).all()
 for(const j of results){
   if(!(await db.prepare('DELETE FROM ef_job WHERE actor=? AND due=? AND revision=?').bind(j.actor,j.due,j.revision).run()).meta.changes)continue
   let status='Follow-up skipped',sent=0,attempt=0
   const r=(await book(env)).rules.find(x=>x.revision===j.revision&&x.mode==='live'&&x.followup&&x.gate)
   if(!r)continue
   try{
     const user=await privateId(env,j.actor,j.recipient,true),client=await graphFor(env)
     const pending=()=>db.prepare('SELECT 1 FROM ef_route WHERE actor=? AND revision=? AND expires=? AND expires>? AND NOT EXISTS (SELECT 1 FROM ef_stop WHERE actor=?)').bind(j.actor,j.revision,j.expires,Date.now(),j.actor).first()
     if(Date.now()>=j.deadline||!await pending())continue
     const f=await client(user+'?fields=is_user_follow_business')
     if(typeof f.is_user_follow_business!=='boolean'||!await pending()||Date.now()>=j.deadline||!(await book(env)).rules.some(x=>x.revision===j.revision&&x.mode==='live'))continue
     const text=r.reminderText+'\nReply CHECK to verify or STOP to disable reminders.'
     attempt=1
     const result=await client(id+'/messages',{recipient:{id:user},message:{text}})
     sent=Number(!!result.message_id)
     status=sent?'Follow-up accepted by Meta':'Follow-up unconfirmed'
   }catch(e){status='Follow-up · '+safeError(e)}
   const key=crypto.randomUUID()
   await db.batch([db.prepare('INSERT INTO ef_attempt VALUES(?,?,?)').bind(key,'Live · '+status,now),db.prepare('INSERT INTO ef_metric VALUES(?,?,?,?,?,?,?,0,?)').bind(key,id,r.id,'Reminder',now,0,sent,1-sent),db.prepare('INSERT INTO ef_detail VALUES(?,?,?,?)').bind(key,'',attempt,now)])
 }
}
