import {el,box,button,field,select,date,thumbnail,row,primary,para,compact,phone} from '../ui.js'
import {NAME} from '../config.js'

export function createBoardsScreen({app,screens,memory,failure,refuse,store,screen,exit,combos,drafts,address,go,demo,sharing,theme,sheet,run,act,redraw,load,encode}) {
  function library(boards) {
    const appearanceSelect=select('Appearance',[['system','System'],['light','Light'],['dark','Dark']],app.appearance,theme)
    const team=store.team,owner=app.info.role==='owner',create=!team||owner||app.info.role==='edit'
    const empty=!team&&!demo()&&!boards.length
    const list=box('library',row(el('h1','grow',NAME),exit&&button('Back to the website',exit),el('label','row','Theme',appearanceSelect),store.contact?.(),
      store.guest&&button('Sign in',()=>store.guest(sheet)),
      team&&button(app.info.name,()=>team.account(sheet,connect,run)),
      team&&owner&&button('People',()=>team.people(sheet,run)),
      !team&&!demo()&&button('Connect an AI',()=>connect()),demo()&&!store.guest&&button('Start again',()=>{
      const {body,close}=sheet('Start again')
      body.append(para('This puts the sample back and drops the changes you made here.'),
        primary('Put the sample back',()=>{store.reset();drafts.clear();combos.clear();sharing.clear();close();load(address('#/'))}),button('Keep my changes',close))
    }),create&&primary('New board',()=>rename()),
      empty&&button('Look at sample boards',()=>location.assign('/?demo'))),
      store.guest?store.intro(sheet):para(team?'Signed in as '+app.info.email:demo()?'Sample boards. Your changes last until you reload.':'Your files are in '+app.info.libraryPath))
    if(demo()&&!store.guest&&app.info.guide) {
      const action=phone()?'Tap':'Click'
      const guide=app.info.guide.replace(/^(?:Click|Tap) any version/,action+' any version')
        .replace('Select a card, then open it with another click or tap.',
        action+' any version to select it, then '+action.toLowerCase()+' again to open it.')
      list.append(para(guide))
    }
    if(team?.demoServer) list.append(para(team.warning))
    if(empty) list.append(para('A board keeps every version of one project together so you can compare them and choose a favourite.'))
    else if(!boards.length) list.append(para(!create?'No boards shared with you yet.':'Create a board to start collecting versions.'))
    const tiles=box('tiles')
    for(const b of boards) {
      if(team?.demoServer&&b.removed) {tiles.append(box('tile broken',para(b.title)));continue}
      if(b.broken) {
        tiles.append(box('tile broken',box('tile-body',el('h3','',b.title),para('Can’t read this board’s history. Nothing was changed. Look at events.jsonl in its folder.'))))
        continue
      }
      const tile=button('',()=>go('#/b/'+encode(b.id)),'tile',b.title)
      tile.append(thumbnail(b.thumb,i=>store.fileUrl(b.id,i,b.thumbVersion)),box('tile-body',el('h3','',b.title),
        row(el('span','grow',b.versions+' version'+(b.versions===1?'':'s')),el('span','',b.waiting+' to review')),
        compact(date(b.updatedAt))))
      tiles.append(team?.demoServer?box('stack',tile,team.download(b.id,run)):tile)
    }
    list.append(tiles)
    screen.replaceChildren(box('scroll',list))
  }
  function rename(existing=false) {
    if(store.guest) return store.guest(sheet)
    const {body,close}=sheet(existing?'Rename board':'New board')
    const was=app.board?.title
    const name=field('Board name',existing?app.board.title:'')
    const save=()=>run(async()=>{
      const args={title:name.input.value}
      if(existing) {
        const result=await act('board.rename',store.team?{...args,was}:args)
        if(result) {close();redraw()}
      } else go('#/b/'+encode((await store.act(null,'board.create',args)).id))
    })
    body.append(name.wrap,primary(existing?'Save':'Create board',save))
    name.input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing) save()}
    name.input.select()
  }
  function connect(refresh) {
    if(demo()) return
    const {body,d}=sheet(store.team?'Your own AI key':'Connect an AI','ai-settings')
    let input
    d.addEventListener('close',()=>{
      if(input) input.value=''
      refresh?.()
    })
    async function draw(selected='openrouter',message='') {
      const data=await store.ai()
      if(!d.open) return
      const providers=screens.providers(data)
      const provider=select('Service',providers.map(p=>[p.id,p.name]),selected,show)
      const settings=box('stack'),status=para(message)
      status.role='status'
      const limit=Object.assign(el('input'),{type:'number',min:'0',step:'0.01',value:String(data.limit)})
      body.replaceChildren(status,el('label','stack','Service',provider),settings,
        compact('Spent this month: '+screens.money(data.spend)+
          (data.held?', including '+screens.money(data.held)+' held for requests still running':'')),
        ...(store.team?[compact('Monthly limit: '+screens.money(data.limit))]:[
          el('label','','Monthly limit in US dollars',limit),
          compact('At the limit, new AI requests stop until next month or until you raise the limit.'),
          button('Save limit',()=>run(async()=>{
            if(!limit.value||!limit.checkValidity()) refuse('Enter a limit of zero or more in dollars and cents.')
            await store.setLimit(limit.valueAsNumber)
            await draw(provider.value,'Monthly limit saved.')
          }))]))
      if(store.team) {
        body.prepend(para('Whoever runs this server could reach keys stored on it.'),compact('This server uses sample results. Use a sample key.'))
      }
      function show(id,replacing=false) {
        if(input) input.value=''
        const p=providers.find(item=>item.id===id)
        settings.replaceChildren()
        if(!store.team) {
          settings.append(compact(p.where==='Memory until the app closes'?
            'Your key stays in memory until the app closes.':
            'Your key is kept in this computer\u2019s password store ('+p.where+').'))
        }
        if(p.saved) {
          const where=p.where==='Memory until the app closes'?'Kept in memory until the app closes.':'Kept in '+p.where+'.'
          settings.append(para('Key ending in '+p.last4+'. '+where))
          if(p.error) settings.append(para(p.error))
          if(p.models.length) settings.append(screens.models(p))
          if(!replacing) settings.append(button('Replace key',()=>show(id,true)))
          settings.append(button('Remove',()=>run(async()=>{
            await store.removeKey(id)
            await draw(id,"Key removed from this app. To switch the key off everywhere, also delete it on "+(id==='openrouter'?'OpenRouter':'Anthropic')+"'s site.")
          })))
          if(!replacing) return
        }
        input=Object.assign(el('input'),{type:'password',autocomplete:'new-password',spellcheck:false,autocapitalize:'off'})
        input.setAttribute('data-1p-ignore','true')
        input.setAttribute('data-lpignore','true')
        const key=input
        settings.append(el('label','',p.name+' key',key),primary('Save key',()=>run(async()=>{
          const saving=store.saveKey(id,key.value.trim())
          key.value=''
          try {await saving}
          catch(e) {await draw(id);throw e}
          memory.set('studio-ai',id)
          await draw(id,'Key saved.')
        })))
        if(replacing) key.focus()
      }
      show(provider.value)
      if(message) {provider.focus();body.scrollTop=0}
    }
    draw().catch(failure)
  }
  return {library,rename,connect}
}
