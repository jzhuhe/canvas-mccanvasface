import * as core from './core.js'
import {el,box,button,phone,title,primary,para} from './ui.js'
import {sharedBoard} from './share.js'
import {createDrafts} from './drafts.js'
import {createBoardsScreen} from './screens/boards.js'
import {createBoardScreen} from './screens/board.js'
import {createHistoryScreen} from './screens/history.js'
import {createAddScreen} from './screens/add.js'
import {createAskScreen} from './screens/ask.js'
import {createVersionScreen} from './screens/version.js'
import {createCompareScreen} from './screens/compare.js'

const encode=encodeURIComponent

// Private windows can refuse storage. The app works without it.
const memory={
  get:key=>{try {return localStorage.getItem(key)} catch {return null}},
  set:(key,value)=>{try {localStorage.setItem(key,value)} catch {}},
}
// prefix: set when the app sits inside another page. Addresses then look like #demo--b--coffee.
// exit: a function that leaves the app for the page around it.
export function startStudio({store,root,route,prefix='',exit}) {
  root.classList.add('studio')
  // A saved page cannot leave for another address, wherever the app sits. The local server adds a stricter rule of its own.
  if(!store.team&&!document.head.querySelector('[data-studio-frames]')) {
    const rule=Object.assign(el('meta'),{httpEquiv:'Content-Security-Policy',content:"frame-src 'self' blob: data:"})
    rule.dataset.studioFrames=''
    document.head.append(rule)
  }
  const screen=box('screen'),toast=box('toast')
  toast.role='status'
  screen.tabIndex=-1
  function liveRegion() {
    const region=box('announcements')
    region.role='status'
    return region
  }
  const live=liveRegion()
  root.replaceChildren(screen,toast,live)
  const app={damaged:0,lost:[],path:[],view:{selected:[],mode:'',hide:false},viewing:null,
    appearance:memory.get('studio-appearance')||'system',pastLine:null,confirming:null,panel:null,picture:null}
  let stop,serial=0,busy=false,timeout
  const newView=()=>({selected:[],mode:'',hide:!store.guest&&!!app.board&&memory.get('studio-hide-'+app.board.id)==='yes'})
  const combos=new Map(),labels=new Map()
  const find=id=>core.find(app.board,id)
  const base=()=>'#/b/'+encode(app.board.id)
  const url=i=>store.fileUrl(app.board.id,i,store.team&&app.board.versions.find(v=>v.items.includes(i))?.id)
  const canEdit=()=>!store.guest&&!app.viewing&&(!store.team||['owner','edit'].includes(app.current?.role))
  const canComment=()=>canEdit()||!!store.team&&app.current?.role==='comment'
  const address=hash=>prefix?'#'+[prefix,...hash.slice(2).split('/').filter(Boolean)].join('--'):hash
  const inside=hash=>prefix?'#/'+hash.split('--').slice(1).join('/'):hash||'#/'
  const mine=()=>!prefix||location.hash.slice(1).split('--')[0]===prefix
  const go=hash=>{closeAll();if(location.hash===address(hash)) load(address(hash));else location.hash=address(hash)}
  const home=()=>go(base())
  const open=(v,part)=>{
    screens.clear()
    go(base()+'/v/'+encode(v.id)+(part?'/'+encode(part):''))
  }
  const back=()=>button('←',home,'back','Back to board')
  const demo=()=>app.info.mode==='demo'
  const sharing=store.sharing||=new Map() // the demo keeps this until a reload
  function seeAsViewer(state) {
    app.viewing={id:app.board.id,state,editor:app.view}
    app.view={selected:[],mode:'',hide:false}
    home()
  }
  function editAgain() {
    app.view=app.viewing.editor
    app.viewing=null
    home()
  }
  function theme(mode) {
    app.appearance=mode
    root.dataset.theme=mode
    memory.set('studio-appearance',mode)
  }
  theme(app.appearance)
  function notice(message,error=false) {
    toast.role=error?'alert':'status'
    clearTimeout(timeout)
    toast.textContent=message
    timeout=setTimeout(()=>toast.textContent='',4000)
  }
  function failure(e) {
    const message=e.user?e.message:'Couldn’t finish. Check the local server and try again.'
    const alert=root.querySelector('dialog[open]:last-of-type .error')
    if(alert) alert.textContent=message
    else notice(message,true)
  }
  const refuse=message=>{throw Object.assign(new Error(message),{user:true})}
  // unsaved: a function that says whether closing now would lose something. kept: it comes back next time.
  function sheet(name,cls='',unsaved,kept) {
    const opener=document.activeElement
    const openerName=opener.ariaLabel||opener.textContent
    const selected=app.view.selected[0]
    const d=el('dialog',cls),body=box('sheet-body'),error=box('error')
    error.role='alert'
    d.ariaLabel=name
    d.oninput=()=>{error.textContent=''}
    let warned=false
    // Says no to the first try at leaving, and why.
    d.hold=(again='Close')=>{
      if(!unsaved?.()||warned) return false
      warned=true
      error.textContent='This isn’t saved yet. '+again+' again to leave it.'+(kept&&!store.team?' It will be here when you come back.':'')
      return true
    }
    d.unsaved=()=>!!unsaved?.()
    const guarded=()=>{if(!d.hold()) d.close()}
    const close=()=>d.close()
    d.oncancel=e=>{if(d.hold()) e.preventDefault()}
    d.addEventListener('input',()=>{warned=false})
    d.append(el('header','',title(name),button('×',guarded,'back','Close')),error,body,liveRegion())
    root.append(d)
    d.onclose=()=>{
      d.remove()
      if(root.querySelector('dialog[open]')) return
      if(turned&&mine()&&app.board) {turned=false;app.view.z=null;redraw()}
      if(opener.isConnected) return
      const replacement=[...screen.querySelectorAll('button')].find(b=>(b.ariaLabel||b.textContent)===openerName)
      const target=replacement||app.map?.cards.get(selected)||screen.querySelector('.back')
      target?.focus({preventScroll:true})
    }
    d.showModal()
    return {d,body,close}
  }
  let turned=false // the screen changed shape while a sheet was open
  const sheets=()=>[...root.querySelectorAll('dialog[open]')].reverse()
  function closeAll() {
    for(const d of sheets()) d.close()
  }
  // A second press while something is saving is ignored, so nothing is added twice.
  // Review ticks wait their turn instead, so quick ticking loses none.
  let line=Promise.resolve()
  const inTurn=fn=>{line=line.then(fn).catch(failure);return line}
  async function run(fn) {
    if(busy) return
    busy=true
    root.ariaBusy='true'
    try {await fn()} catch(e){failure(e)}
    finally {busy=false;root.ariaBusy='false'}
  }
  function accept(fresh) {
    if(store.team) {
      fresh.board.requests??=[]
      fresh.jobs??={}
      fresh.added??=app.board?.id===fresh.board.id?fresh.board.versions.filter(v=>!find(v.id)).map(v=>v.id):[]
    }
    if(app.board?.id===fresh.board.id&&!app.viewing&&app.path[2]!=='past') {
      const messages=[]
      for(const r of fresh.board.requests) {
        const job=fresh.jobs[r.id],old=app.current.jobs[r.id]
        if(!job||job.state===old?.state) continue
        const labels=r.from.map(id=>core.find(fresh.board,id)?.label).join(' and ')
        const state={waiting:'Waiting',working:'Working',done:'Done',stopped:'Stopped',failed:'Failed. '+job.error}
        messages.push('Request from '+labels+'. '+state[job.state])
      }
      const open=sheets()
      for(const d of open) d.updateJob?.(fresh.jobs)
      if(messages.length) (open[0]?.querySelector('.announcements')||live).textContent=messages.join('. ')
    }
    app.current=fresh
    app.board=fresh.board
    app.damaged=fresh.damaged||0
    app.lost=fresh.lost||[]
  }
  const read=(id,since=0)=>app.path[2]==='past'?store.at(id,app.path[3]):store.load(id,since)
  // saved runs as soon as the change is kept, even if the person has moved on by then.
  async function act(op,args,saved) {
    const id=app.board.id,started=serial
    let result
    while(!result) {
      try {result=await store.act(id,op,args,app.current.historyLength)}
      catch(e) {
        if(!store.team||!e.clash||started!==serial) throw e
        const choice=await store.team.resolveClash(sheet,op,args,e.clash,find)
        if(started!==serial||choice==='cancel') return null
        if(choice==='keep') {
          await sync(id)
          return {kept:true}
        }
        args={...args,was:e.clash.current}
      }
    }
    saved?.()
    if(started!==serial||id!==app.board?.id) {
      if(id===app.board?.id) sync(id) // left and came back before the save was through
      throw Object.assign(new Error('Saved.'),{user:true})
    }
    if(result.revision>=app.current.revision) accept(result)
    return result
  }
  function redraw() {
    const scrolls=[...screen.querySelectorAll('.scroll')].map(n=>n.scrollTop)
    const focus=document.activeElement
    const buttons=()=>[...screen.querySelectorAll('button,input,textarea,select')]
    const index=buttons().indexOf(focus)
    render()
    screen.querySelectorAll('.scroll').forEach((n,k)=>n.scrollTop=scrolls[k]||0)
    if(index>=0) {
      const next=buttons()[index]
      next?.focus({preventScroll:true})
      if(next?.matches('textarea,input[type=text]')) next.setSelectionRange(focus.selectionStart,focus.selectionEnd)
    }
  }
  let again
  // Undo only brings a version back when going back is what took it away.
  const wayBack=n=>store.team&&!canEdit()?'Return to the board to see what is shared.':(app.current.restored?'Undo brings ':'Open History on the board to bring ')+(n===1?'it':'them')+' back.'
  const listed=all=>all.length>4?all.length+' versions':all.map(v=>v.label).join(' and ')
  async function sync(id,wait=1000) {
    const key=serial
    clearTimeout(again)
    try {
      const fresh=await read(id,app.current.historyLength)
      if(key!==serial||app.board?.id!==id||fresh.revision<=app.current.revision) return
      const before=app.board.versions
      accept(fresh)
      if(app.path[2]==='past') return app.pastLine?.()
      if(app.viewing) {app.board=sharedBoard(app.board,app.viewing.state);redraw();return}
      if(app.path[2]!=='combine'||!app.path.slice(3).every(find)||screen.querySelector('.gone')) redraw()
      app.panel?.()
      const away=before.filter(v=>!find(v.id))
      if(away.length&&!screen.querySelector('.gone'))
        failure({user:true,message:listed(away)+(away.length===1?' is':' are')+' no longer on this board. '+wayBack(away.length)})
      const added=fresh.added.map(find).filter(v=>v&&!before.some(old=>old.id===v.id))
      if(added.length) {
        // A single board update can contain several completed versions.
        if(app.map&&added.length>1&&!matchMedia('(prefers-reduced-motion: reduce)').matches) {
          added.slice(0,5).forEach((v,index)=>{
            app.map.cards.get(v.id)?.animate([{opacity:0},{opacity:1}],
              {duration:140,delay:index*180,fill:'backwards'})
          })
        }
        app.map?.reveal(added.at(-1).id)
        notice(added.map(v=>v.label).join(' and ')+' added by '+added.at(-1).by)
      }
    } catch(e) {
      if(key!==serial) return
      if(wait===1000) notice('Couldn’t load the latest change. Trying again.')
      again=setTimeout(()=>sync(id,Math.min(wait*2,15000)),wait)
    }
  }
  async function load(hash=location.hash) {
    if(app.changes) {
      try {await app.changes.flush()}
      catch(error) {history.replaceState(null,'',here);failure(error);return}
      app.changes=null
    }
    const key=++serial
    here=location.href
    if(turned) app.view.z=null
    turned=false
    clearTimeout(again)
    closeAll()
    toast.textContent=''
    stop?.()
    stop=null
    try {
      app.info=await store.info()
      if(key!==serial) return
      app.path=inside(hash).replace(/^#?\/?/,'').split('/').map(decodeURIComponent)
      if(store.team?.demoServer&&app.path[0]==='b'&&app.path[1]==='coffee') {
        app.path=app.info.sample?['b',app.info.sample,...app.path.slice(2)]:[]
        history.replaceState(null,'',address('#/'+app.path.map(encode).join('/')))
        here=location.href
      }
      const id=app.path[1]
      if(app.viewing&&(!demo()||app.path[0]!=='b'||id!==app.viewing.id)) app.viewing=null
      if(app.path[0]!=='b'||!id) {
        app.board=null;app.map=null
        const boards=await store.listBoards()
        if(key===serial) screens.library(boards)
        return
      }
      const other=app.board?.id!==id
      if(app.viewing&&!['v','compare'].includes(app.path[2])) app.path=app.path.slice(0,2)
      const fresh=await read(id)
      if(key!==serial) return
      accept(fresh)
      app.opened=fresh.historyLength
      if(app.viewing) {
        app.board=sharedBoard(app.board,app.viewing.state)
        const ids=app.path.slice(3, app.path[2]==='v'?4:undefined)
        if(!ids.every(find)) app.path=app.path.slice(0,2)
      }
      if(!canEdit()&&app.path[2]==='combine') app.path=app.path.slice(0,2)
      if(other) app.view=newView()
      stop=store.subscribe(id,()=>sync(id),fresh.revision)
      if(store.team?.resume&&store.team.resume===app.path[3]&&app.path[2]==='v') {
        app.focusChanges=true
        store.team.resume=null
      }
      render(true)
      screen.focus({preventScroll:true})
    } catch(e) {
      screen.replaceChildren(box('empty',Object.assign(para(e.user?e.message:'Couldn’t open this board. Check the local server.'),{role:'alert'}),
        button('Try again',()=>load()),button('All boards',()=>go('#/'))))
    }
  }
  function render(navigating=false) {
    app.map=null
    const ids=app.path.slice(3)
    const retain=!navigating && app.path[2]==='v' && find(ids[0]) && screen.querySelector('.work') &&
      !!screen.querySelector('.mobile-nav')===phone()
    if(!retain) screen.replaceChildren()
    if(app.viewing&&!retain) screen.append(box('banner shared-view',el('strong','grow','This is what someone who can view sees'),
      button('Back to editing',editAgain)))
    app.view.selected=app.view.selected.filter(find)
    if(!app.view.selected.length) app.view.mode=''
    app.pastLine=null
    for(const v of app.board.versions) labels.set(v.id,v.label)
    const missing=(app.path[2]==='v'?ids.slice(0,1):['compare','combine'].includes(app.path[2])?ids:[]).filter(id=>!find(id))
    if(missing.length) {app.changes=null;gone(missing)}
    else if(app.path[2]==='v'&&find(ids[0])) screens.viewer(find(ids[0]),navigating?ids[1]:null,retain)
    else if((app.path[2]==='compare'?ids.length===2:app.path[2]==='combine'&&ids.length>=2)&&new Set(ids).size===ids.length&&ids.every(find)) {
      if(app.path[2]==='compare') screens.compare(ids.map(find))
      else screens.combine(ids.map(find))
    } else screens.drawBoard(app.path[2]==='past'?app.path[3]:null)
  }
  // The version on this screen was taken away, here or in another window.
  function gone(ids) {
    const names=ids.map(id=>labels.get(id)).filter(Boolean).join(' and ')||'This version'
    screen.replaceChildren(el('header','',back(),title(app.board.title)),box('stage gone',box('empty',
      para(names+(names.includes(' and ')?' are':' is')+' no longer on this board. '+wayBack(ids.length)),
      primary('Back to the board',home))))
  }
  const controller=new AbortController()
  const on=(node,event,fn)=>node.addEventListener(event,fn,{signal:controller.signal})
  const drafts=createDrafts(()=>!!store.team||demo(),failure,on)
  const screens={}
  const context={canEdit,canComment,app,screens,store,screen,exit,combos,drafts,find,base,url,address,go,home,open,back,demo,sharing,
    seeAsViewer,theme,notice,failure,refuse,sheet,closeAll,inTurn,run,act,redraw,load,newView,render,memory,encode}
  Object.assign(screens,
    createBoardsScreen(context),
    createBoardScreen(context),
    createHistoryScreen(context),
    createAddScreen(context),
    createAskScreen(context),
    createVersionScreen(context),
    createCompareScreen(context),
  )
  on(window,'message',e=>{for(const p of screens.pages) if(e.source&&e.source===p.frame.contentWindow) p.hear(e.data)})
  let stopped // two rules can report the same stop
  on(document,'securitypolicyviolation',e=>{
    if(e.effectiveDirective!=='frame-src') return
    clearTimeout(stopped)
    stopped=setTimeout(()=>screens.pages.forEach(p=>p.ask()),300)
  })
  let here=''
  on(window,'popstate',()=>{
    app.picture?.close()
    // Back with unsaved writing open: stay, and say so. A second Back leaves.
    if(location.href!==here&&sheets().some(d=>d.hold('Press Back'))) history.pushState(null,'',here)
  })
  on(window,'hashchange',()=>{if(location.href===here) return;if(mine()) load();else closeAll()})
  on(window,'beforeunload',e=>{if(app.changes?.dirty()||sheets().some(d=>d.unsaved())) e.preventDefault()})
  on(window,'keydown',e=>{
    if(!mine()||root.querySelector('dialog[open]')||!app.board||(!root.contains(e.target)&&e.target!==document.body)) return
    if(e.key==='Escape') {
      if(app.path[2]) home()
      else screens.clear()
    }
    if(e.target.closest('textarea,input,select,video,audio')) return
    if(app.path[2]==='v'&&['ArrowLeft','ArrowRight'].includes(e.key)) {
      e.preventDefault();app.step?.(e.key==='ArrowLeft'?-1:1)
    }
  })
  on(root,'dragover',e=>{if(app.map) e.preventDefault()})
  function incoming(e) {
    if(!canEdit()&&!store.guest&&mine()) {if(e.type==='drop') e.preventDefault();return}
    if(!mine()||!app.map||app.path[2]||root.querySelector('dialog[open]')||e.target.closest('input,textarea')) return
    if(e.type==='paste'&&!root.contains(e.target)&&!root.classList.contains('standalone')) return
    const data=e.dataTransfer||e.clipboardData
    const text=data.getData('text/plain')
    e.preventDefault()
    const files=Array.from(data.files) // the browser empties its own list once this handler ends
    if(files.length||text) {
      if(store.guest) store.guest(sheet)
      else screens.edit(find(app.view.selected[0]),files,text)
    }
  }
  on(root,'drop',incoming)
  on(window,'paste',incoming)
  on(matchMedia('(max-width:767px)'),'change',()=>{
    if(!mine()||!app.board) return
    if(root.querySelector('dialog[open]')) turned=true
    else {app.view.z=null;redraw()}
  })
  const interval=setInterval(async()=>{
    if(!screen.querySelector('.ai')||demo()) return
    try {app.info=await store.info()} catch {app.info.aiSeen=null}
    screens.paintWaiting()
  },3000)
  load(route)
  return ()=>{serial++;stop?.();clearTimeout(again);controller.abort();clearInterval(interval);clearTimeout(timeout);closeAll();root.replaceChildren()}
}
