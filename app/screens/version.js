import {fileView} from '../media-view.js'
import {tileItems,pdfCover} from '../media.js'
import * as core from '../core.js'
import {el,box,button,field,toggle,select,date,phone,markdown,link,row,title,primary,para,compact,thumbnail} from '../ui.js'
import {sharedNotes} from '../share.js'

export function createVersionScreen({canEdit,canComment,store,app,screens,screen,drafts,find,url,open,back,demo,sheet,closeAll,failure,inTurn,run,act,redraw}) {
  function display(node,item) {
    const src=url(item)
    // Only the built-in sample has inline HTML. Saved pages always use tickets.
    if(store.guest&&item.kind==='page') node.srcdoc=decodeURIComponent(src.slice(src.indexOf(',')+1)).replace('href="#','href="about:srcdoc#')
    else if(src.bind) src.bind(node,{failed:()=>node.replaceWith(compact('Could not load this file. Reopen the version to try again.'))})
    else node.src=src
  }
  function details(v) {
    closeAll()
    const {body,close}=sheet('Edit details','',()=>name.input.value!==v.title||summary.input.value!==v.summary)
    const name=field('Title',v.title),summary=field('Summary',v.summary,true)
    body.append(name.wrap,summary.wrap,primary('Save',()=>run(async()=>{
      const change={id:v.id}
      if(name.input.value!==v.title) Object.assign(change,{title:name.input.value,...(store.team&&{was:v.title})})
      if(summary.input.value!==v.summary) change.summary=summary.input.value
      if(Object.keys(change).length>1) {
        const result=await act('version.edit',change)
        if(!result) return
        if(result.kept&&change.summary!==undefined) await act('version.edit',{id:v.id,summary:change.summary})
      }
      close();redraw()
    })))
  }
  function noteSheet(v) {
    const {body,d}=sheet('Notes on '+v.label,'notes')
    d.addEventListener('close',()=>{screens.clear();app.map?.cards.get(v.id)?.focus({preventScroll:true})})
    notes(body,v.id)
  }
  function notes(parent,id) {
    const key=app.board.id+'/'+id
    const draft={text:'',itemId:'',editing:null,edited:'',...drafts.get(key)}
    const keep=()=>draft.text||draft.editing||draft.itemId?drafts.set(key,draft):drafts.delete(key)
    function draw() {
      const v=find(id)
      if(!v) return
      // The note being changed was taken off meanwhile. Keep the words as a new one.
      if(draft.editing&&!v.notes.some(n=>n.id===draft.editing)) {
        Object.assign(draft,{text:[draft.text,draft.edited].filter(Boolean).join('\n\n'),editing:null,edited:''})
        keep()
      }
      if(!v.items.some(i=>i.id===draft.itemId)) draft.itemId=''
      const f=field('Note',draft.editing?draft.edited:draft.text,true,value=>{draft[draft.editing?'edited':'text']=value;keep()})
      f.wrap.classList.add('unlabelled')
      const part=select('Note on',[['','Whole version'],...v.items.map(i=>[i.id,i.part])],draft.itemId,value=>{draft.itemId=value;keep()})
      const save=(op,args,reset=false)=>run(async()=>{
        const which=draft.editing?'edited':'text',original=draft[which]
        await act(op,{id,...args},()=>{
          if(reset&&draft[which]===original) Object.assign(draft,which==='edited'?{edited:'',editing:null}:{text:'',itemId:''})
          keep()
        })
        if(parent.closest('dialog')) draw()
        redraw()
      })
      const commit=()=>draft.editing?save('note.edit',{noteId:draft.editing,text:draft.edited,was:draft.was},true):save('note.add',{text:draft.text,itemId:draft.itemId},true)
      const quick=box('row quick',...core.QUICK_NOTES.map(text=>button(text,()=>save('note.add',{text,itemId:draft.itemId}))))
      parent.replaceChildren(f.wrap,!draft.editing&&quick||'',draft.editing?button('Cancel edit',()=>{draft.editing=null;draft.edited='';keep();draw()}):part,
        primary(draft.editing?'Save note':'Add note',commit))
      for(const n of v.notes) {
        const item=v.items.find(i=>i.id===n.itemId)
        parent.append(box('note',store.team?row(store.team.credit(n.by),compact((item?item.part+', ':'')+date(n.at))):compact((item?item.part+', ':'')+n.by+', '+date(n.at)),para(n.text),
          (!store.team||n.mine)&&row(button('Edit note',()=>{draft.editing=n.id;draft.edited=draft.was=n.text;keep();draw();parent.querySelector('textarea').focus()}),
            button('Remove note',()=>save('note.hide',{noteId:n.id},n.id===draft.editing)))))
      }
    }
    draw()
  }
  // A picture on its own. It opens fitted; press it to zoom. Left and right go through the pictures of the same version.
  function fullSize(i) {
    const all=app.board.versions.find(v=>v.items.some(x=>x.id===i.id)).items.filter(x=>x.kind==='image')
    let n=all.findIndex(x=>x.id===i.id)
    const {body,d}=sheet(i.part,'full')
    const img=el('img'),zoom=button(img,()=>{
      const on=zoom.classList.toggle('zoomed')
      zoom.ariaLabel=on?'Fit to the screen':'Zoom in'
    },'zoomer','Zoom in')
    function show() {
      display(img,all[n]);img.alt=all[n].part
      d.querySelector('h2').textContent=all[n].part+(all.length>1?', '+(n+1)+' of '+all.length:'')
      zoom.classList.remove('zoomed')
      body.scrollTo(0,0)
    }
    d.onkeydown=e=>{
      const to=n+({ArrowLeft:-1,ArrowRight:1}[e.key]||0)
      if(to!==n&&all[to]) {e.preventDefault();n=to;show()}
    }
    body.append(zoom)
    show()
    // The browser's Back button closes the picture and stays on the version.
    try {history.pushState({picture:true},'',location.href)} catch {}
    app.picture=d
    d.addEventListener('close',()=>{
      app.picture=null
      if(history.state?.picture) history.back()
    })
  }
  const pages=new Set() // the saved pages on this screen
  function content(i,items=[]) {
    if(i.kind==='text') {
      const text=markdown(i.text)
      if(app.viewing) for(const a of text.querySelectorAll('a')) a.replaceWith(a.textContent+' ('+a.href+')')
      return text
    }
    if(app.viewing&&i.kind==='link') return box('stack',i.name&&el('strong','',i.name),para(i.url))
    if(i.kind==='link') return link(i.name||i.url,i.url)
    if(i.kind==='file') {
      const cover=pdfCover(i,items)
      return fileView(i,url(i),cover&&content(cover))
    }
    if(i.kind==='image') {
      const img=Object.assign(el('img'),{alt:i.part})
      display(img,i)
      return button(img,()=>fullSize(i),'picture','Full size '+i.part)
    }
    const frame=el('iframe')
    frame.title=i.part
    frame.setAttribute('sandbox',store.guest?'':'allow-scripts')
    frame.referrerPolicy='no-referrer'
    display(frame,i)
    const said=compact('')
    said.role='status'
    // A page that tries to go somewhere else is stopped. Show it again without its code, not the browser's error.
    let here=false,still=false,loaded=false,asked=false,round=0,watching=0
    frame.addEventListener('load',()=>{loaded=true;if(asked||Date.now()<watching) page.ask()})
    const online=()=>/\?online=1$/.test(frame.src)
    let since=0
    const page={frame,
      hear(word) {
        if(word==='studio-here') here=true
        if(word==='studio-link') said.textContent='That link goes to the internet and wasn’t opened.'
      },
      // Some page here was stopped. If this is the one, it no longer answers.
      ask() {
        if(online()&&frame.isConnected) {
          // The app keeps showing the saved page. One that leaves by itself is shown without its code.
          const alone=Date.now()-since<3000
          since=Date.now()
          if(alone) frame.setAttribute('sandbox','')
          said.textContent=alone?'This page sends itself to another address. Showing the saved page without its code.':
            'That goes to another address. The saved page is still open.'
          frame.src=url(i)+'?online=1'
          return
        }
        if(still||!frame.isConnected) return
        // A page that leaves at once can be gone before its first word arrives, so a finished load counts too.
        asked=!here&&!loaded
        if(asked) return
        // A page on its way out can still answer once. Ask again a little later, and when the browser's error takes its place.
        watching=Date.now()+10000
        const check=again=>{
          if(still||!frame.isConnected) return
          const mine=++round
          here=false
          frame.contentWindow.postMessage('studio-ask','*')
          setTimeout(()=>{
            if(mine!==round||still||!frame.isConnected) return
            if(here) {if(again) setTimeout(()=>{if(mine===round) check(false)},500);return}
            still=true
            frame.setAttribute('sandbox','')
            display(frame,i)
            said.textContent='This page tried to go to another address. Showing the page without its code.'
          },1000)
        }
        check(true)
      }}
    pages.add(page)
    // Once this screen is built, let go of the pages that left it.
    setTimeout(()=>{for(const p of pages) if(!p.frame.isConnected) {pages.delete(p);p.observer.disconnect()}})
    const viewport=box('viewport',frame)
    const controls=box('row')
    const small=phone()
    let mobile=small,active=!small
    function adjust() {
      frame.inert=!active
      frame.style.pointerEvents=active?'auto':'none'
      controls.replaceChildren(toggle('Phone',mobile,()=>{mobile=true;adjust()}),toggle('Computer',!mobile,()=>{mobile=false;adjust()}))
      if(small) controls.append(button(active?'Stop using page':'Use this page',()=>{active=!active;adjust()}))
      if(!store.team&&!demo()&&!online()) controls.append(button('Let it use the internet',()=>{still=true;since=Date.now();said.textContent='';frame.setAttribute('sandbox','allow-scripts');frame.src=url(i)+'?online=1';adjust()},'plain'),
        i.online&&compact('This page asks for fonts, pictures or code from the internet, so it may look wrong until you allow it.')||'')
      // Lay phone pages out at their actual CSS width. Only a simulated computer
      // needs a larger layout scaled down to fit the available space.
      const scale=mobile?1:Math.min(1,viewport.clientWidth/1200)
      frame.style.width=mobile?'min(100%, 390px)':'1200px'
      frame.style.transform=scale===1?'none':'scale('+scale+')'
      const height=mobile?760:800
      viewport.style.height=height*scale+'px'
      frame.style.height=height+'px'
    }
    page.observer=new ResizeObserver(adjust)
    page.observer.observe(viewport)
    return box('stack',controls,said,viewport)
  }
  function changes(v) {
    const label='Changes for the next version',id=v.id
    const own=n=>!n.itemId&&(store.team?n.mine:n.by==='You')
    let note=v.notes.findLast(own),timer,saving,dirty=false
    const status=compact('')
    status.role='status'
    const {input,wrap}=field(label,note?.text||'',true,()=>{
      dirty=true
      status.textContent='Saving…'
      clearTimeout(timer)
      timer=setTimeout(()=>flush()?.catch(failure),350)
    })
    input.placeholder='What should change?'
    async function save() {
      while(dirty) {
        const text=input.value.trim()
        if(text!==(note?.text||'')) {
          const op=!note?'note.add':text?'note.edit':'note.hide'
          const result=await act(op,{id,text,...(note&&{noteId:note.id,was:note.text})})
          if(!result) throw Object.assign(Error('Changes were not saved.'),{user:true})
          const current=find(id)?.notes.find(n=>n.id===(result.made||note?.id))
          if(op!=='note.hide'&&!current) throw Object.assign(Error('This note is no longer here.'),{user:true})
          note=current
          if(input.value.trim()===text&&(result.kept||text!==(note?.text||''))) input.value=note?.text||''
        }
        dirty=input.value.trim()!==(note?.text||'')
      }
      status.textContent='Saved'
    }
    function flush() {
      clearTimeout(timer)
      if(saving) return saving
      if(!dirty) return
      saving=save().catch(error=>{status.textContent='Not saved';throw error}).finally(()=>saving=null)
      return saving
    }
    const fieldBox=box('changes',wrap,status)
    return {fieldBox,flush,dirty:()=>dirty,update(version) {
      if(!dirty) {
        note=version.notes.findLast(own)
        if(input.value.trim()!==(note?.text||'')) input.value=note?.text||''
      }
      return version.notes.filter(n=>n.id!==note?.id).map(n=>{
        const part=version.items.find(i=>i.id===n.itemId)
        return box('note',compact([part?.part,n.by,date(n.at)].filter(Boolean).join(', ')),para(n.text))
      })
    }}
  }
  function viewer(v,part,retain) {
    const index=app.board.versions.indexOf(v)
    const nav=(name,delta)=>{
      const target=app.board.versions[index+delta],b=button(name,()=>open(target))
      b.disabled=!target
      return b
    }
    const prev=nav('Previous',-1),next=nav('Next',1)
    const all=primary('Mark all reviewed',()=>mark(true))
    all.disabled=core.reviewState(v).state==='reviewed'
    function mark(on,itemIds) {
      if(store.guest) return store.guest(sheet)
      inTurn(async()=>{await act('review.set',{id:v.id,on,itemIds});redraw()})
    }
    const sources=row('From',...v.parents.map(id=>button(find(id).label,()=>open(find(id)))))
    const infoBox=box('stack',title(v.label+' '+v.title),v.summary&&para(v.summary),store.team?row(store.team.credit(v.by),compact(date(v.createdAt))):compact(v.by+', '+date(v.createdAt)),
      store.team&&v.status==='picked'&&v.statusBy&&store.team.credit(v.statusBy,'Picked by '),
      store.team&&app.board.mainId===v.id&&app.board.mainBy&&store.team.credit(app.board.mainBy,'Main by '),
      v.origin&&compact(v.origin),v.parents.length?sources:null,canEdit()&&button('Edit title and summary',()=>details(v),'plain'))
    if(!app.viewing) infoBox.append(all)
    if(canEdit()) {
      const receipt=screens.receipt(v)
      if(receipt) infoBox.append(receipt)
    }
    if(app.viewing?.state.notes||(store.guest||store.team&&!canComment())&&v.notes.length) infoBox.append(sharedNotes(v,store.team))
    const header=el('header','',back(),el('strong','grow truncate',v.label+' '+v.title),store.contact?.(),prev,next)
    const work=retain?screen.querySelector('.work'):box('work')
    const scroll=retain?work.parentNode:box('scroll view-scroll',work)
    const side=el('aside','stack')
    if(canComment()) {
      const panel=app.changes??=changes(v)
      side.append(panel.fieldBox,box('scroll stack',...panel.update(v),infoBox))
      if(app.focusChanges) {app.focusChanges=false;requestAnimationFrame(()=>panel.fieldBox.querySelector('textarea')?.focus())}
    } else {
      app.changes=null
      side.append(box('scroll stack',infoBox))
    }
    const actions=(canEdit()||store.guest)&&box('version-actions',...screens.decisions(v))
    if(phone()) {
      header.classList.add('mobile-nav')
      if(actions) side.append(actions)
    } else if(actions) header.append(actions)
    if(retain) {
      screen.querySelector('header').replaceWith(header)
      screen.querySelector('aside').replaceWith(side)
      const tick=work.querySelector('input[type=checkbox]')
      if(tick) tick.checked=v.reviewed.includes(work.querySelector('select')?.value||v.items[0].id)
      return
    }
    screen.append(header,box('viewer',scroll,side))
    const multiple=v.items.length>1
    const options=v.items.map(i=>[i.id,i.part+(i.name&&i.name!==i.part?' · '+i.name:'')])
    if(multiple) options.unshift(['','All parts'])
    const parts=select('Part',options,part,show)
    const check=Object.assign(el('input'),{type:'checkbox'})
    if(store.guest) check.onclick=e=>{e.preventDefault();store.guest(sheet)}
    else check.onchange=()=>mark(check.checked,[parts.value])
    const reviewed=el('label','row',check,'Reviewed')
    const overview=button('← All parts',()=>{show('');parts.focus()},'','All parts')
    work.append(box('part-list',multiple&&overview,multiple?parts:title(v.items[0].part),!app.viewing&&reviewed))
    const grid=box('parts-grid')
    if(multiple) {
      for(const item of tileItems(v.items)) {
        const tile=button([thumbnail(item,url,v.items),el('strong','',item.part)],()=>{
          show(item.id)
          overview.focus()
        },'part-tile',item.part)
        grid.append(tile)
      }
      work.append(grid)
    }
    const articles=v.items.map(i=>{
      const source=find(i.from?.versionId)
      const section=el('article','part',source&&button('From '+source.label,()=>open(source,i.from.itemId)),content(i,v.items))
      section.ariaLabel=i.part
      work.append(section)
      return section
    })
    function show(id) {
      parts.value=id
      grid.hidden=!!id
      overview.hidden=reviewed.hidden=!id
      check.checked=find(v.id).reviewed.includes(id)
      articles.forEach((a,k)=>{
        a.hidden=v.items[k].id!==id
        if(a.hidden) a.querySelectorAll('audio,video').forEach(player=>player.pause())
      })
      scroll.scrollTop=0
    }
    app.step=delta=>{
      const option=parts.options[parts.selectedIndex+delta]
      if(option) show(option.value)
    }
    show(parts.value)
  }
  return {noteSheet,content,viewer,pages}
}
