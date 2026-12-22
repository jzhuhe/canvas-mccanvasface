import {el,box,button,field,select,row,primary,para,compact,phone} from '../ui.js'

const money=value=>value>0&&value<1?
  (value<.01?'less than 1 cent':Math.round(value*100)+(Math.round(value*100)===1?' cent':' cents')):
  '$'+value.toFixed(2)
const exact=value=>'$'+value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:9})
const providers=data=>['openrouter','claude'].map(id=>data.ais.find(p=>p.id===id)).filter(Boolean)

export function createAskScreen({app,screens,store,screen,drafts,find,demo,notice,failure,refuse,sheet,closeAll,run,act,redraw,memory}) {
  function models(p,change,selected) {
    const current=selected||memory.get('studio-model-'+p.id)
    const model=select('Model',p.models.map(name=>[name,p.names?.[name]||name]),current,value=>{
      memory.set('studio-model-'+p.id,value)
      memory.set('studio-ai',p.id)
      change?.()
    })
    return el('label','stack','Model',model)
  }
  function source(v) {
    return app.board.requests.find(r=>r.resultIds.includes(v.id)||app.current.jobs[r.id]?.versionIds.includes(v.id))
  }
  function again(v) {
    if(!v.notes.length&&!source(v)&&!app.board.requests.some(r=>r.from.includes(v.id)&&r.resultIds.length)) return null
    return button('Again, with my notes',()=>branch(v,true),'again')
  }
  function feedback(v) {
    const sisters=app.board.versions.filter(s=>s.id!==v.id&&s.round===v.round&&
      s.parents.length===v.parents.length&&s.parents.every(id=>v.parents.includes(id)))
    return ['Start from '+v.label+' '+v.title+'.',
      ...v.notes.map(n=>(v.items.find(i=>i.id===n.itemId)?.part||'Note')+': '+n.text),
      ...sisters.filter(s=>['picked','dropped'].includes(s.status)).map(s=>
        (s.status==='picked'?'Picked ':'Dropped ')+s.label+' '+s.title+
        (s.notes.length?' — '+s.notes.map(n=>n.text).join(' '):''))].join('\n')
  }
  function branch(v,repeat=false) {
    closeAll()
    const {body}=sheet('Refine '+v.label)
    ask(body,[v],null,repeat)
  }
  function exhausted(body,data) {
    if(!store.team?.demoServer||!data.exhausted&&data.left!==0) return false
    body.replaceChildren(store.team.exhausted())
    return true
  }
  function ask(body,versions,keep,repeat=false) {
    const id=app.board.id,from=versions.map(v=>v.id)
    const key=id+'/ask/'+(keep?'blend':repeat?'again':'branch')+'/'+from.join('/')
    const initial=repeat&&versions[0].notes.length?feedback(versions[0]):''
    const draft={text:initial,count:'3',...drafts.get(key)}
    if(repeat&&draft.feedback!==initial) {
      if(draft.feedback!=null&&draft.text.startsWith(draft.feedback)) draft.text=[initial,draft.text.slice(draft.feedback.length)].filter(Boolean).join('\n')
      else if(draft.feedback) {
        const old=new Set(draft.feedback.split('\n')),current=new Set(initial.split('\n'))
        const edited=draft.text.split('\n').filter(line=>!old.has(line)||current.has(line))
        draft.text=[...edited,...[...current].filter(line=>!old.has(line))].join('\n')
      }
      draft.feedback=initial
    }
    let balance,timer,sequence=0,maximum,choice,model,loading=!demo(),generation=0
    const typed=change=>{Object.assign(draft,change);drafts.set(key,draft);quote()}
    const count=select('How many versions',[1,2,3,4,5].map(n=>[String(n),String(n)]),draft.count,value=>typed({count:value}))
    const instructions=field(keep?'Instructions':'What to change',draft.text,true,value=>typed({text:value}))
    const settings=button('Connect an AI',()=>screens.connect(refresh),'quiet')
    const options=box('stack'),cost=compact('')
    cost.role='status'
    const request=()=>({from,type:keep?'combine':'branch',instructions:instructions.input.value.trim(),
      count:Number(count.value),keep:keep||[],...(repeat&&{notesInInstructions:true}),
      ...(choice&&{ai:choice.id,model:model.value})})
    const send=primary('Create versions',()=>run(async()=>{
      const args=request()
      if(!keep&&!args.instructions) refuse('Say what to change first.')
      const sent=JSON.stringify(drafts.get(key)),price=maximum
      if(store.team?.demoServer) {
        const ticket=sequence,data=await store.ai()
        if(!body.isConnected||ticket!==sequence||spent(data)) return
      }
      const result=await act('request.add',args,()=>drafts.saved(key,sent))
      if(args.ai) start(id,result.made,'run',args,price)
      screens.finish(result.made)
    }))
    function spent(data) {
      if(!exhausted(body,data)) return false
      clearTimeout(timer)
      sequence++
      if(!keep) body.append(button('Edit it myself',()=>screens.edit(versions[0])))
      return true
    }
    function quote() {
      clearTimeout(timer)
      const ticket=++sequence
      maximum=undefined
      cost.role='status'
      send.disabled=loading||!!choice||!!store.team
      if(loading) {cost.textContent='Checking connected AIs…';return}
      cost.textContent=choice?(balance?balance+' ':'')+'Checking price…':demo()?'Sample · No charge':'Use your own Claude Code or Codex plan.'
      if(!choice) {
        if(store.team?.demoServer) cost.textContent=balance||'AI is switched off right now'
        return
      }
      timer=setTimeout(async()=>{
        try {
          const data=await store.estimate(id,request())
          if(ticket!==sequence||spent(data)) return
          maximum=data.estimate
          cost.textContent=(balance?balance+' ':'')+prices(data)
          send.disabled=maximum>data.left
        } catch(e) {if(ticket===sequence) {cost.role='alert';cost.textContent=(balance?balance+' ':'')+e.message}}
      },200)
    }
    async function load() {
      const current=++generation
      loading=true
      quote()
      let data
      try {data=await store.ai()}
      catch(e) {data={ais:[]};if(body.isConnected&&current===generation) failure(e)}
      if(!body.isConnected||current!==generation||spent(data)) return
      loading=false
      settings.textContent=providers(data).some(p=>p.saved)?'AI settings':'Connect an AI'
      if(store.team?.demoServer&&data.left!=null) balance=store.team.balance(data)
      const available=providers(data).filter(p=>p.saved&&p.models.length&&(!store.team?.demoServer||data.left>0))
      if(store.team) available.push(...data.ais.filter(p=>p.id==='fake'))
      const preferred=memory.get('studio-ai')??available[0]?.id
      const ai=select('Who makes them',[...available.map(p=>[p.id,p.name]),...(store.team?[]:[['','Claude Code or Codex']])],
        available.some(p=>p.id===preferred)?preferred:store.team?available[0]?.id:'',value=>{memory.set('studio-ai',value);choose()})
      function choose() {
        choice=available.find(p=>p.id===ai.value)
        const focused=document.activeElement===ai
        options.replaceChildren(...(store.team?.demoServer?[]:[el('label','stack','Who makes them',ai)]))
        if(focused) ai.focus()
        if(choice) {
          const label=models(choice,quote)
          model=label.querySelector('select')
          options.append(label)
        }
        quote()
      }
      choose()
    }
    function refresh() {load().catch(failure)}
    body.classList.add('ask')
    if(demo()) body.append(compact('This sample uses prepared results. Your instructions stay in this tab.'))
    body.append(instructions.wrap,el('label','stack','How many versions',count),options)
    body.append(send,cost)
    if(!keep) body.append(button('Edit it myself',()=>screens.edit(versions[0]),'quiet'))
    if(!demo()) {
      if(!store.team?.demoServer) body.append(settings)
      refresh()
    }
    body.closest('dialog').addEventListener('close',()=>{clearTimeout(timer);sequence++})
    quote()
    if(!phone()||!keep) instructions.input.focus()
  }
  function prices({usual,estimate,left}) {
    const cap=Math.ceil(estimate*100)/100
    return 'Usually about '+money(usual)+', never more than '+money(cap)+
      (estimate>left?store.team?.demoServer?'. This exceeds your remaining demo credit.':'. The most this request could cost is more than your monthly limit allows. Choose a cheaper model or raise the limit.':'')
  }
  function start(id,request,action,{ai,model},maximum,expectedAttempt) {
    // Let the stream deliver results. Waiting here would also block Stop.
    store.job(id,request,action,{ai,model,maximum,expectedAttempt}).catch(failure)
  }
  function receipt(v) {
    const r=source(v)
    if(!r) return null
    const job=app.current.jobs[r.id],sent=job?.sent
    const details=el('details','receipt',el('summary','','What was sent'))
    for(const n of sent?.notes||[]) details.append(para(n.text))
    for(const f of sent?.files||[]) details.append(para(find(f.versionId)?.label+' · '+f.part+' · '+f.name+' ('+f.size+' bytes)'))
    for(const f of sent?.leftOut||[]) details.append(para(f.part+' left out. '+f.why))
    const cost=demo()?'Sample · No charge':job?.cost!=null?exact(job.cost)+' for '+r.count+(r.count===1?' version':' versions'):
      job?.state==='working'?'Working':'Cost unavailable'
    return box('stack',store.team&&store.team.credit(r.by,'Asked by '),compact([job?.by||v.by,sent?.model||job?.model,cost].filter(Boolean).join(' · ')),
      para(sent?.instructions||r.instructions||'Combine the selected parts.'),
      sent?details:null)
  }
  function waiting(r,slot) {
    const past=app.path[2]==='past'
    const manage=!past&&(!store.team||r.by===app.info.name)
    const job=app.current.jobs[r.id]
    const failed=!past&&job?.state==='failed'
    const ai=r.ai||job?.sent&&job.tool
    const card=box('waiting')
    const status=el('strong','ai')
    if(!past&&failed) status.textContent='Failed. '+job.error
    else if(!past&&!demo()&&job?.state==='working') status.textContent='Working · '+job.by
    else if(!past&&ai) status.textContent='Waiting'
    else status.dataset.request=r.id
    const sources=r.from.map(id=>find(id))
    const action=(r.type==='branch'?'Branch from ':'Blend ')+sources.map(v=>v.label).join(' and ')
    const prompt=r.instructions||action
    const variety=r.count>1?' Make the versions clearly different from each other.':''
    const copy=()=>button('Copy',async()=>{
      const command=app.info.command||'node studio.mjs'
      const text=demo()?
        ['Sample requests for '+app.board.title,action+'. Make '+r.count+' new version'+(r.count===1?'':'s')+'.'+variety,r.instructions,
          ...r.keep.map(c=>'Keep '+c.part+' from '+c.picks.map(p=>find(p.versionId).label).join(' and ')),
          ...sources.map(v=>[v.label+' '+v.title,v.summary,...(r.notesInInstructions?[]:v.notes.map(n=>n.text))].join('\n'))].join('\n'):
        'Run '+command+' requests '+app.board.id+'. Then run '+command+' take "'+app.board.id+'" "'+r.id+
        '" --by "<tool>" using your name (Claude Code or Codex). Only continue if you took it. '+
        'Use the listed files, choices and notes. For each result run '+command+' add "'+app.board.id+
        '" "<file or folder>" --title "<title>" --request "'+r.id+'" --by "<tool>" with the same name. '+prompt+variety
      try {await navigator.clipboard.writeText(text);notice('Copied for your AI')}
      catch {
        const {body}=sheet('Copy for your AI')
        const f=field('Prompt',text,true)
        body.append(f.wrap);f.input.select()
      }
    })
    const stop=()=>run(async()=>{
      if(demo()||!ai) await act('request.cancel',{id:r.id})
      else await store.job(app.board.id,r.id,'stop')
      closeAll();redraw()
    })
    const retry=()=>run(async()=>{
      const id=app.board.id
      const settings={ai,model:job.model||job.sent?.model||r.model}
      const {body,d}=sheet('Try again')
      const cost=compact('')
      cost.role='status'
      body.append(para(job.error),para(prompt),compact(job.by+' · '+settings.model),cost)
      let data
      const send=primary('Try again',()=>run(async()=>{
        if(store.team?.demoServer&&(exhausted(body,await store.ai())||!d.open)) return
        send.disabled=true
        start(id,r.id,'retry',settings,data.estimate,job.attempt)
        closeAll()
      }))
      async function refresh() {
        send.disabled=true
        cost.textContent='Checking price…'
        try {
          if(store.team?.demoServer&&exhausted(body,await store.ai())) return
          data=await store.retryPrice(id,r.id,settings)
          if(exhausted(body,data)) return
          cost.textContent=prices(data)
          send.disabled=data.estimate>data.left
        } catch(e) {if(d.open) {cost.role='alert';cost.textContent=e.message}}
      }
      body.append(send)
      if(!store.team?.demoServer) body.append(button('AI settings',()=>screens.connect(refresh)))
      await refresh()
    })
    const received=job?.versionIds.length??r.resultIds.length
    const stopLabel=n=>n>1?'Stop all '+n:'Stop'
    const actions=()=>failed?row(button('Try again',retry)):row(!ai&&copy(),button(stopLabel(r.count-received),stop,'stop'))
    const amount=(slot+1)+' of '+r.count+'. '
    const more=button(amount+prompt,()=>{
      const {body,d}=sheet(action)
      const state=para(status.textContent)
      if(store.team) body.append(store.team.credit(r.by))
      body.append(state,para(amount+prompt))
      for(const c of r.keep) body.append(para(c.part+' from '+c.picks.map(p=>find(p.versionId).label).join(' and ')))
      if(manage) {
        const buttons=actions()
        body.append(buttons)
        d.updateJob=jobs=>{
          const next=jobs[r.id]
          if(!next||next.state==='done'||next.state==='stopped'||next.versionIds.length>slot) {
            state.textContent=next?.state==='stopped'?'Stopped':'This version has arrived.'
            buttons.replaceChildren()
          } else if(next.state==='failed'&&!failed) {
            state.textContent='Failed. '+next.error
            buttons.replaceChildren(button('Back to board',closeAll))
          } else if(next.state==='working') {
            state.textContent='Working · '+next.by
            const control=buttons.querySelector('.stop')
            if(control) control.textContent=stopLabel(r.count-next.versionIds.length)
          }
        }
      }
    },'request-text truncate',slot?'Request details '+(slot+1):'Request details')
    if(store.team) card.append(store.team.credit(r.by))
    card.append(status,more)
    if(manage&&slot===received) card.append(actions())
    return card
  }
  function paintWaiting() {
    const recent=at=>Date.now()-Date.parse(at)<120000
    const seen=recent(app.info.aiSeen?.all)||recent(app.info.aiSeen?.boards?.[app.board?.id])
    for(const n of screen.querySelectorAll('.ai[data-request]')) n.textContent=app.path[2]==='past'?'Waiting at this point':
      demo()?(store.preparing(n.dataset.request)?'Preparing sample result':'This sample was already answered once'):seen?'Waiting for your AI':'No AI is listening. Copy this for your AI.'
  }
  return {branch,ask,waiting,paintWaiting,again,receipt,providers,models,money:exact}
}
