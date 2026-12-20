const appIcons=ICON_MAP
function installAsset(req,path){
 const manifest=path==='/engageflow.webmanifest'
 if(!manifest&&!Object.hasOwn(appIcons,path))return null
 if(!['GET','HEAD'].includes(req.method))return reply('Method not allowed',405)
 const type=manifest?'application/manifest+json':path.endsWith('.ico')?'image/x-icon':'image/png'
 const body=manifest?JSON.stringify({
   name:'EngageFlow',short_name:'EngageFlow',id:'/automation',start_url:'/automation',scope:'/',display:'standalone',
   theme_color:'#10121f',background_color:'#080a11',
   icons:[{src:'/ef42-192.png',sizes:'192x192',type:'image/png',purpose:'any'},
          {src:'/ef42-512.png',sizes:'512x512',type:'image/png',purpose:'any'},
          {src:'/ef42-mask.png',sizes:'512x512',type:'image/png',purpose:'maskable'}]
 }):Uint8Array.from(atob(appIcons[path]),c=>c.charCodeAt(0))
 return new Response(req.method==='HEAD'?null:body,{headers:{'Content-Type':type,'Cache-Control':manifest?'no-cache':'public, max-age=86400','X-Content-Type-Options':'nosniff'}})
}
