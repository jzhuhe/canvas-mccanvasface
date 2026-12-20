// Keep ticket URLs out of board data, drafts and the shared thumbnail cache.
const bound=new WeakMap()
export function ticketSource(issue,extend,demo=false) {
  function receive(ticket,options) {
    return fetch(ticket.url,{...options,credentials:'omit',...(ticket.proof&&{
      method:'POST',body:new URLSearchParams({proof:ticket.proof})
    })})
  }

  // Keep the second half out of the URL, including browser history and copied links.
  function submit(ticket,node) {
    const form=document.createElement('form')
    form.method='post'
    form.target=node.name
    form.action=ticket.url
    form.append(Object.assign(document.createElement('input'),{type:'hidden',name:'proof',value:ticket.proof}))
    document.body.append(form)
    form.submit()
    form.remove()
  }
  async function read(options,entry,download=false) {
    for(let attempt=0;attempt<2;attempt++) {
      const ticket=await issue(false)
      if(entry) {
        const path=entry.split('/').map(encodeURIComponent).join('/')
        ticket.url=ticket.url.replace(/(\/page\/[^/]+\/).+$/,(_,root)=>root+path)
      }
      if(download) ticket.url+='?download'
      try {
        const response=await receive(ticket,options)
        if(response.ok||attempt) return response
        await response.body?.cancel()
      } catch(e) {if(attempt) throw e}
    }
  }

  function bind(node,{picture=false,failed=()=>{}}={}) {
    if(demo&&node.tagName==='IFRAME'&&!node.name) node.name='page-'+crypto.randomUUID()
    const token={}
    bound.set(node,token)
    const current=()=>bound.get(node)===token
    const player=['VIDEO','AUDIO'].includes(node.tagName)
    let ticket,loading=false,position=0,playing=false,retried=false
    if(player) {
      node.crossOrigin='anonymous'
      node.ontimeupdate=()=>{if(!node.error&&!loading) position=node.currentTime}
      node.onplay=()=>{playing=true}
      node.onpause=()=>{if(!node.error&&!loading) playing=false}
      node.onended=()=>{playing=false}
    }
    function keepOpen() {
      const delay=Math.max(50,(ticket.expires-Date.now())/2)
      setTimeout(async()=>{
        if(!current()||!node.isConnected) return
        try {
          const renewed=await extend(ticket.renew)
          ticket.expires=renewed.expires
        } catch {
          if(Date.now()>=ticket.expires) return
        }
        if(current()&&node.isConnected) keepOpen()
      },delay)
    }
    async function renew() {
      if(loading||!current()) return
      loading=true
      const resume=playing,time=position
      try {
        ticket=await issue(picture)
        if(!current()) return
        if(node.tagName==='IFRAME') {
          if(ticket.proof) {
            if(!node.isConnected) return
            submit(ticket,node)
          } else node.src=ticket.url
          keepOpen()
          return
        }
        if(ticket.proof) {
          const response=await receive(ticket)
          if(!response.ok) return failed()
          const blob=await response.blob()
          if(!current()) return
          const url=URL.createObjectURL(blob)
          node.src=url
          const release=()=>{
            if(current()&&node.isConnected) setTimeout(release,5000)
            else URL.revokeObjectURL(url)
          }
          setTimeout(release,5000)
          return
        }
        node.onerror=()=>{
          if(!current()) return
          if(retried&&Date.now()<ticket.expires) return failed()
          retried=true
          renew()
        }
        if(player) {
          node.onloadedmetadata=()=>{
            if(!current()) return
            if(time) node.currentTime=time
            if(resume) node.play().catch(()=>{})
          }
          node.onseeking=()=>{
            if(!current()||Date.now()<ticket.expires) return
            position=node.currentTime
            renew()
          }
        }
        node.src=ticket.url
      } catch {if(current()) failed()}
      finally {loading=false}
    }
    renew()
  }

  function link(anchor,download=false) {
    anchor.href='#'
    anchor.onclick=async event=>{
      event.preventDefault()
      const tab=download?null:window.open('about:blank','_blank')
      if(tab) tab.opener=null
      try {
        const ticket=await issue(false)
        if(ticket.proof) {
          const response=await receive(ticket)
          if(!response.ok) throw Error()
          const blob=await response.blob()
          const url=URL.createObjectURL(blob)
          setTimeout(()=>URL.revokeObjectURL(url),60000)
          if(!download&&tab&&blob.type==='application/pdf') tab.location.replace(url)
          else {
            tab?.close()
            Object.assign(document.createElement('a'),{download:anchor.download||'file',href:url}).click()
          }
          return
        }
        const {url}=ticket
        if(download) location.assign(url+'?download')
        else if(tab) tab.location.replace(url)
        else location.assign(url)
      } catch {
        tab?.close()
        anchor.textContent='Could not open. Try again'
      }
    }
  }
  return {read,bind,link}
}
