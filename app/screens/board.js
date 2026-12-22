import * as core from '../core.js'
import {el,box,button,toggle,date,row,title,primary,para,compact} from '../ui.js'
import {canvas} from '../canvas.js'
import {exportVersion} from '../media-view.js'
import {share} from '../share.js'

export function createBoardScreen({canEdit,canComment,app,screens,store,screen,find,base,url,go,home,open,demo,sharing,seeAsViewer,notice,refuse,sheet,closeAll,run,act,redraw,newView,render,memory,encode}) {
  function clear() {app.view.selected=[];app.view.mode='';app.map?.paint()}
  function choose(v,multiple) {
    const ids=app.view.selected
    if(!canEdit()) multiple=false
    if(['compare','combine'].includes(app.view.mode)) {
      if(!ids.includes(v.id)) together(app.view.mode,[ids[0],v.id])
      return
    }
    if(multiple||app.view.mode==='multi') {
      app.view.mode='multi'
      app.view.selected=ids.includes(v.id)?ids.filter(id=>id!==v.id):ids.concat(v.id)
      if(!app.view.selected.length) app.view.mode=''
    } else if(ids[0]===v.id) return open(v)
    else app.view.selected=[v.id]
    app.map.paint()
  }
  function together(mode,ids) {
    clear()
    go(base()+'/'+mode+'/'+ids.map(encode).join('/'))
  }
  function setStatus(ids,status) {
    return run(async()=>{
      await app.changes?.flush()
      if(status==='dropped'&&ids.includes(app.board.mainId)) refuse('Make another version main before dropping this one.')
      await act('version.status',{ids,status})
      closeAll();clear();redraw()
      if(status==='picked') notice(ids.length===1?'Picked '+find(ids[0]).label+'.':'Picked '+ids.length+' versions.')
    })
  }
  function extra(v) {
    const id=v.id,was=app.board.mainId,main=was===id
    const start=mode=>()=>{
      app.view.mode=mode;app.view.selected=[id]
      closeAll()
      if(app.map) app.map.paint()
      else home()
    }
    return [
      button(main?'Clear main':'Make main',()=>run(async()=>{
        const saved=await act('main.set',{id:main?null:id,...(store.team&&{was})})
        if(!saved) return
        closeAll();clear();redraw()
        if(!saved.kept) notice(main?'Main cleared.':v.label+' is now main.')
      })),
      button('Compare with',start('compare')),button('Combine with',start('combine')),
      app.map&&button('Select several',start('multi'))].filter(Boolean)
  }
  function shareBoard() {
    if(store.team) share(app.board,sharing,null,sheet,null,store.team,run)
    else share(app.board,sharing,store.people?.[app.board.id],sheet,seeAsViewer)
  }
  function more(v,ids) {
    const {body,close}=sheet(v.label+' '+v.title)
    const action=(name,fn)=>button(name,()=>{close();fn()})
    if(ids.length>1) {
      if(ids.length===2) body.append(action('Compare',()=>together('compare',ids)))
      body.append(action('Combine',()=>together('combine',ids)),action('Pick',()=>setStatus(ids,'picked')),action('Done',clear))
      return
    }
    const picked=v.status==='picked'
    body.append(...extra(v),action('Note',()=>screens.noteSheet(find(v.id))),
      action(picked?'Unpick':'Pick',()=>setStatus(ids,picked?'open':'picked')),
      action('History',screens.historyPanel))
    if(demo()||store.team&&app.current.role==='owner'&&!store.team.demoServer) body.append(action('Share',shareBoard))
    if(store.team?.demoServer) body.append(action('Report',()=>store.team.report(sheet,app.board.id,v.id)))
  }
  function decisions(v,ids=[v.id]) {
    const multi=ids.length>1,dropped=ids.every(id=>find(id).status==='dropped')
    if(store.guest) {
      const signIn=()=>store.guest(sheet,v.id)
      return [button(dropped?'Restore':'Drop',signIn),primary('Refine',signIn),button('Export',signIn)]
    }
    const refine=()=>run(async()=>{
      await app.changes?.flush()
      if(store.team?.demoServer&&(await store.ai()).exhausted) {
        sheet('Refine').body.append(store.team.exhausted())
        return
      }
      if(multi) together('combine',ids)
      // On the board, Refine opens the version full size with its changes box ready. Refine there asks the AI.
      else if(app.path?.[2]!=='v') {app.focusChanges=true;open(find(v.id))}
      else screens.branch(find(v.id),true)
    })
    return [button(dropped?'Restore':'Drop',()=>setStatus(ids,dropped?'open':'dropped')),
      store.team?.demoServer?store.team.askButton(refine):primary('Refine',refine),
      !multi&&button('Export',()=>run(()=>exportVersion(find(v.id),url,store.original))),
      button('…',()=>run(async()=>{await app.changes?.flush();more(find(v.id),ids)}),'overflow','More options')].filter(Boolean)
  }
  function selectBar() {
    const {mode,selected:ids}=app.view,v=find(ids[0])
    if(!v) return []
    if(mode==='compare'||mode==='combine') return [el('span','',mode==='compare'?'Choose another version to compare':'Choose another version to combine'),button('Cancel',clear)]
    if(store.guest) return [button('Open',()=>open(v)),...decisions(v)]
    if(!canEdit()) return [primary('Open',()=>open(v)),canComment()&&button('Note',()=>screens.noteSheet(v)),app.board.versions.length>1&&button('Compare with',()=>{
      app.view.mode='compare';app.map.paint()
    })].filter(Boolean)
    if(mode==='multi'&&ids.length===1) return [el('span','','Choose more versions'),button('Done',clear)]
    return decisions(v,ids)
  }
  function drawBoard(past) {
    const preview=!!past
    const count=core.reviewSummary(app.board).waiting.length
    if(preview) {
      const at=date(app.board.updatedAt),line=compact('')
      app.pastLine=()=>{
        const {newer,changed:since}=app.current
        line.textContent=(newer?'Going back hides '+newer+' newer version'+(newer===1?'':'s')+' and any other changes since. ':
          since?'Going back hides the changes made since. ':'')+'Nothing is deleted. You can undo this.'
        if(store.team&&app.current.role!=='owner') line.textContent='Only a board owner can restore this point.'
        app.confirming?.()
      }
      app.pastLine()
      screen.append(box('banner',box('grow',el('strong','','Viewing the board from '+at),line),
        button('Back to now',home),(!store.team||app.current.role==='owner')&&primary('Go back to this point',()=>store.guest?store.guest(sheet):screens.restore(past,app.opened))))
    } else if(app.viewing) screen.append(el('header','',title(app.board.title)))
    else screen.append(el('header','',button('←',()=>go('#/'),'back','All boards'),canEdit()||store.guest?button(app.board.title,()=>screens.rename(true),'board-title truncate'):el('strong','truncate',app.board.title),
      el('span','grow'),store.contact?.(),app.board.versions.length>0&&button(count?count+' to review':'All reviewed',review,'review-count'),
      store.team&&app.current.role==='owner'&&button('Share',shareBoard,'share-button'),
      demo()&&!store.guest&&button('Share',e=>{
        e.currentTarget.focus({preventScroll:true})
        shareBoard()
      },'share-button')))
    if(app.damaged) screen.append(box('banner',para((app.damaged===1?'1 saved change':app.damaged+' saved changes')+' could not be read and '+(app.damaged===1?'is':'are')+' not shown. The history file was left as it is.')))
    const host=box('stage')
    screen.append(host)
    if(store.team&&!preview) host.append(store.team.looking(app.board.id,sheet))
    const tools=()=>{
      if(preview||app.viewing) return []
      if(store.guest) return [primary('Add',()=>store.guest(sheet)),button('History',screens.historyPanel),button('Sign in',()=>store.guest(sheet))]
      const undo=button(store.team?app.current.undoLabel:'Undo',()=>run(async()=>{
        if(store.team&&app.current.undoReason) return notice(app.current.undoReason)
        const result=await act('undo',{revision:app.current.revision})
        app.view=Object.assign(newView(),{x:app.view.x,y:app.view.y,z:app.view.z});render()
        notice(result.undoText||'Change undone.')
      }))
      undo.disabled=!store.team&&!app.current.canUndo
      if(store.team) {
        undo.classList.add('personal-undo')
        if(app.current.undoReason) undo.title=app.current.undoReason
      }
      if(!canEdit()) return undo.disabled?[]:[undo]
      const dropped=app.board.versions.filter(v=>v.status==='dropped').length
      return [primary('Add',()=>screens.edit(find(app.view.selected[0]))),undo,button('History',screens.historyPanel),
        dropped>0&&toggle('Dropped ('+dropped+')',!app.view.hide,()=>{app.view.hide=!app.view.hide;memory.set('studio-hide-'+app.board.id,app.view.hide?'yes':'no');clear();render()})].filter(Boolean)
    }
    app.map=canvas({team:store.team,board:app.board,jobs:preview?{}:app.current.jobs,view:preview?newView():app.view,url,choose:preview?()=>{}:choose,open,clear,waiting:screens.waiting,selectBar:preview?()=>[]:selectBar,tools,preview,host})
    screens.paintWaiting()
    if(!app.board.versions.length) host.append(box('empty',para(preview||!canEdit()?'No versions yet.':store.team?.demoServer?'Add a file or text to start this board.':'Add a file, text or a link to start this board.'),
      !preview&&canEdit()&&primary('Add a new starting version',()=>screens.edit())))
    if(!preview&&app.view.reveal) {app.map.reveal(app.view.reveal);app.view.reveal=null}
  }
  function review() {
    const {body,d}=sheet('Review','panel')
    let summary,all=false,parts=false
    d.addEventListener('close',()=>{app.panel=null})
    const jump=v=>open(v,v.items.find(i=>!v.reviewed.includes(i.id))?.id)
    const next=primary('Next to review',()=>jump(find(summary.waiting[0])))
    const filters=box('filters',next)
    d.insertBefore(filters,body)
    // Drawn again when the board changes in another window, so it never points at a version that went.
    function draw() {
      summary=core.reviewSummary(app.board)
      next.disabled=!summary.waiting.length
      filters.replaceChildren(next,row(toggle('To review',!all,()=>{all=false;draw()}),toggle('All',all,()=>{all=true;draw()})),
        row(toggle('By version',!parts,()=>{parts=false;draw()}),toggle('By part',parts,()=>{parts=true;draw()})))
      body.replaceChildren()
      const status=(n,t)=>n===t?'Reviewed':n?'Partly reviewed':'Not reviewed'
      if(parts) for(const p of summary.parts) {
        if(!all&&p.done===p.total) continue
        body.append(el('h3','',p.part),compact(status(p.done,p.total)+(p.mainVersionId?', main is '+find(p.mainVersionId).label:'')))
        for(const e of p.entries) if(all||!e.reviewed)
          body.append(button(e.label+' '+find(e.versionId).title+', '+(e.reviewed?'reviewed':'not reviewed'),()=>open(find(e.versionId),e.itemId),'list-item'))
      }
      else for(const v of app.board.versions) {
        if(v.status==='dropped'||(!all&&!summary.waiting.includes(v.id))) continue
        const {done,total}=core.reviewState(v)
        const b=button('',()=>jump(v),'list-item')
        b.append(el('strong','',v.label+' '+v.title),compact(status(done,total)+' ('+done+' of '+total+')'))
        body.append(b)
      }
      if(!body.childElementCount) body.append(para('All reviewed'))
    }
    app.panel=draw
    draw()
  }
  return {clear,together,setStatus,extra,decisions,drawBoard}
}
