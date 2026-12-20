import {startStudio} from './main.js'
import {NAME} from './config.js'
import {createHttpStore} from './store-http.js'
import {box,button,compact,el,field,para,primary,row,select} from './ui.js'
import {ticketSource} from './tickets.js'

document.title=NAME
const warning='This is a free demo and can stop at any time. Keep your own copy.'
const root=document.querySelector('#app')
const params=new URL(import.meta.url).searchParams
const demoServer=params.has('demo')
const codeHint=params.has('email')?'Enter the newest code from your email.':'Enter the newest code from the local outbox.'
const team={demoServer,warning,askButton,balance,report,download,people,account,share,signedOut,checkAccess,credit,looking,resolveClash,reviewFiles}
const store=createHttpStore(team)
const {request,send}=store
const roles=[['view','View'],['comment','Comment'],['edit','Edit']]
const changes=new BroadcastChannel('team-session')
let stop,user
changes.onmessage=()=>location.reload()
window.addEventListener('pageshow',e=>{if(e.persisted) location.reload()})

function signedOut() {
  if(!user) return
  stop?.()
  user=null
  history.replaceState(null,'',location.pathname)
  location.reload()
}

async function checkAccess(id) {
  // A closed stream can mean the owner changed what this window may see.
  try {
    await store.info()
    if(demoServer) {
      const response=await fetch('/api/boards/'+encodeURIComponent(id))
      if(response.ok) {
        const {board}=await response.json()
        if(!board.versions.some(v=>v.title==='Removed by the demo')) return
      } else if(![403,404,410].includes(response.status)) return
    }
    if(location.hash.split('/')[1]===id) {
      stop?.()
      location.reload()
    }
  } catch {}
}

store.fileUrl=(id,item,versionId)=>{
  if(!versionId&&!item.from) return ''
  const ticket=data=>send('/api/boards/'+encodeURIComponent(id)+'/ticket','POST',data)
  return ticketSource(picture=>ticket({
    file:item.file,versionId:versionId||item.from.versionId,itemId:versionId?item.id:item.from.itemId,picture
  }),renew=>ticket({renew}),demoServer)
}

function policy(text,file=text) {
  return Object.assign(el('a','',text),{href:'./'+file+'.html',target:'_blank',rel:'noopener noreferrer'})
}

function signIn(email='',signup) {
  const name=field('Name')
  const terms=Object.assign(el('input'),{type:'checkbox',required:true})
  const details=()=>signup||{name:name.input.value,terms:terms.checked}
  const input=Object.assign(el('input'),email?
    {required:true,autocomplete:'one-time-code',inputMode:'numeric'}:
    {required:true,autocomplete:'email',type:'email'})
  const error=Object.assign(para(''),{role:'alert'})
  const submit=primary(email?'Sign in':'Send code')
  submit.type='submit'
  const form=el('form','stack sign-in',el('h1','',NAME),el('h2','','Sign in'),
    demoServer?compact(email?codeHint:'Sign up or sign in for $5 of AI in total.'):
    email?para('If '+email+' was invited, the code is in the local team outbox.'):compact('Use your team address at example.com.'),
    el('label','',email?'Code':'Email',input),demoServer&&!email&&name.wrap,
    demoServer&&!email&&el('label','file-choice',terms,el('span','','I agree to the ',policy('terms'),' and have read the ',policy('privacy notice','privacy'),'. Only use work you can share with the AI service.')),
    demoServer&&compact(warning),error,submit,
    email&&button('Send another code',async()=>{
      if(submit.disabled) return
      submit.disabled=true
      try {
        await send('/api/auth/email-otp/send-verification-otp','POST',{email,...(demoServer&&details())})
        input.value=''
        error.textContent=demoServer?codeHint:'If you were invited, use the newest code in the local team outbox.'
        input.focus()
      } catch(e) {error.textContent=e.user?e.message:'Could not send a code. Try again.'}
      finally {submit.disabled=false}
    }),
    email&&button('Use another email',()=>signIn()))
  form.onsubmit=async e=>{
    e.preventDefault()
    if(submit.disabled) return
    submit.disabled=true
    try {
      const value=input.value.trim()
      if(!email) {
        await send('/api/auth/email-otp/send-verification-otp','POST',{email:value,...(demoServer&&details())})
        signIn(value,details())
      } else {
        await send('/api/auth/sign-in/email-otp','POST',{email,otp:value})
        changes.postMessage('signed in')
        location.reload()
      }
    } catch(e) {
      error.textContent=e.user?e.message:'Could not sign in. Try again.'
      if(demoServer&&e.message==='The demo is full') {
        terms.checked=false
        form.replaceChildren(el('h1','',e.message),para(email),el('label','file-choice',terms,'Email me once when there is space.'),error,submit,button('Back',()=>signIn()))
        error.textContent=''
        submit.textContent='Join the waiting list'
        form.onsubmit=async event=>{
          event.preventDefault()
          try {
            await send('/api/auth/waitlist','POST',{email,consent:terms.checked})
            form.replaceChildren(para('You’re on the waiting list.'),button('Back',()=>signIn()))
          } catch(err) {error.textContent=err.message}
        }
      } else input.select()
      submit.disabled=false
    }
  }
  root.replaceChildren(box('screen',box('scroll',form)))
  input.focus()
}

function credit(name,action='',short=false) {
  const initial=el('span','initial',Array.from(name)[0].toUpperCase())
  let hue=0
  for(const c of name) hue=(hue*31+c.codePointAt(0))%360
  initial.style.backgroundColor='hsl('+hue+' 48% 34%)'
  initial.ariaHidden='true'
  const label=action+name
  const line=el('span','credit',initial,!short&&el('span','truncate',label))
  line.title=line.ariaLabel=label
  return line
}

function looking(id,sheet) {
  if(demoServer) return document.createDocumentFragment()
  let names=[],panel
  const list=button('',()=>{
    panel=sheet('Looking now').body
    panel.append(...names.map(n=>credit(n)))
  },'looking','Looking now')
  list.hidden=true
  async function poll() {
    try {names=await request('/api/boards/'+encodeURIComponent(id)+'/looking')}
    catch {names=[]}
    if(!list.isConnected) return
    if(panel?.isConnected) panel.replaceChildren(...names.map(n=>credit(n)))
    list.hidden=!names.length
    list.title=names.join(', ')
    list.replaceChildren(...names.slice(0,3).map(n=>credit(n,'',true)))
    if(names.length>3) list.append('+'+(names.length-3))
    setTimeout(poll,3000)
  }
  poll()
  return list
}

function resolveClash(sheet,op,args,{by,current,value},find) {
  const main=op==='main.set'
  const what=main?(current?by+' just made '+value+' the main version.':by+' cleared the main version.'):
    by+' renamed '+(op==='board.rename'?'the board':find(args.id)?.label||'the version')+' to “'+value+'”.'
  const question=main?(args.id?'Change it to '+find(args.id)?.label+'?':'Clear the main version?'):
    'Change it to “'+args.title+'”?'
  return new Promise(resolve=>{
    const {d,body,close}=sheet('Another change')
    d.addEventListener('close',()=>resolve('cancel'))
    body.append(para(what+' '+question),row(primary('Change it',()=>{resolve('change');close()}),
      button('Keep '+by+'’s',()=>{resolve('keep');close()})))
  })
}

function reviewFiles(sheet,items) {
  const {d,body,close}=sheet(demoServer?'Files to include':'Files to share')
  const selected=new Map()
  body.append(para(demoServer?'Choose the files this page needs. Only you can open this board.':'People who can open this version can also open the checked files. Leave out anything private.'))
  function choice(name) {
    const check=Object.assign(el('input'),{type:'checkbox',checked:true})
    body.append(el('label','file-choice',check,name))
    return check
  }
  for(const item of items) {
    if(!item.file) continue
    const entry=choice(item.name)
    const files=(item.include||[]).filter(i=>i.file!==item.file).map(i=>({file:i.file,check:choice(i.name)}))
    entry.onchange=()=>files.forEach(f=>f.check.disabled=!entry.checked)
    selected.set(item,{entry,files})
  }
  return new Promise(resolve=>{
    d.addEventListener('close',()=>resolve(null))
    const error=Object.assign(para(''),{role:'alert'})
    body.append(error)
    d.append(el('footer','',button('Back',close),primary(demoServer?'Save files':'Save and share',()=>{
      const result=[]
      for(const item of items) {
        const selection=selected.get(item)
        if(!selection) result.push(item)
        else if(selection.entry.checked) result.push({...item,include:selection.files.filter(f=>f.check.checked).map(f=>f.file)})
      }
      if(!result.length) {error.textContent='Choose a file or go back to add another part.';return}
      resolve(result)
      close()
    })))
  })
}

function askButton(ask) {
  const control=button('Refine',ask,'primary demo-ask','Refine')
  store.ai().then(({left})=>{
    control.append(el('small','',' $'+left.toFixed(2)))
    control.title='$'+left.toFixed(2)+' left of your $5.'
  }).catch(()=>{})
  return control
}

function balance({left,enabled}) {
  const amount='$'+left.toFixed(2)+' left of your $5.'
  return !left?'Your $5 is used up. Your boards are still here.':enabled?amount:amount+' AI is switched off right now'
}

function report(sheet,board,version) {
  const {body,close}=sheet('Report this version')
  const reason=field('Reason','',true)
  reason.input.maxLength=500
  const error=Object.assign(para(''),{role:'alert'})
  const submit=primary('Send report',async()=>{
    submit.disabled=true
    try {
      await send('/api/report','POST',{board,version,reason:reason.input.value})
      body.replaceChildren(para('Report saved.'),button('Close report',close))
    } catch(e) {error.textContent=e.message;submit.disabled=false}
  })
  body.append(reason.wrap,error,submit)
  reason.input.focus()
}

function download(board,run) {
  return button('Download board',()=>run(async()=>{
    const response=await fetch('/api/boards/'+encodeURIComponent(board)+'/download')
    if(!response.ok) throw Object.assign(Error((await response.json()).error),{user:true})
    const href=URL.createObjectURL(await response.blob())
    Object.assign(el('a'),{href,download:'board.zip'}).click()
    setTimeout(()=>URL.revokeObjectURL(href),60000)
  }))
}

function erase(sheet) {
  const {body,close}=sheet('Delete my account')
  const email=field('Type your email')
  const error=Object.assign(para(''),{role:'alert'})
  const submit=primary('Delete permanently',async()=>{
    submit.disabled=true
    try {
      await send('/api/account','DELETE',{email:email.input.value})
      changes.postMessage('deleted')
      signedOut()
    } catch(e) {error.textContent=e.message;submit.disabled=false}
  })
  body.append(para('This stops running requests and permanently removes your boards, files, requests, reports, sign-ins, name and email. Download any boards you want first.'),
    para('The demo keeps anonymous charges, including money set aside, and the count of places used.'),
    para(user.original||user.email),email.wrap,error,button('Cancel',close),submit)
  email.input.focus()
}

function account(sheet,connect,run) {
  const {body,close}=sheet(user.name)
  if(demoServer) {
    const status=para('')
    body.append(status,compact(warning),button('Delete my account',()=>{close();erase(sheet)}))
    run(async()=>{status.textContent=balance(await store.ai())})
  }
  else body.append(button('Your own AI key',()=>{close();connect()}))
  body.append(para(user.email),
    button('Sign out',()=>run(async()=>{
      await send('/api/auth/sign-out','POST',{})
      changes.postMessage('signed out')
      signedOut()
    })))
}

function member(p,role,save,limit,remove) {
  const line=box('note team-member',box('identity',el('strong','',p.name),compact(p.email)),role,
    limit&&el('label','','US$/month',limit),remove,save)
  if(save) {
    save.classList.add('save-change')
    const changed=()=>{
      save.hidden=(!limit||limit.valueAsNumber===p.limit)&&(!role.matches('select')||role.value===p.role)
    }
    line.oninput=line.onchange=changed
    changed()
  }
  line.dataset.email=p.email
  return line
}

function pendingRows(list,saved) {
  return new Map([...list.children].filter(row=>row.dataset.email!==saved&&row.querySelector('button.save-change:not([hidden])'))
    .map(row=>[row.dataset.email,row]))
}

function people(sheet,run) {
  const {body}=sheet('People','panel share team-people')
  const name=field('Name'),email=Object.assign(el('input'),{type:'email',required:true})
  const role=select('Role',roles,'view')
  const list=box('stack'),status=Object.assign(para(''),{role:'status'})
  body.append(compact('Use an address at example.com. Share boards separately.'),name.wrap,el('label','','Email',email),row(role,primary('Invite',()=>run(async()=>{
    if(!email.reportValidity()) return
    await send('/api/people','POST',{email:email.value,name:name.input.value,role:role.value})
    name.input.value=email.value=''
    await draw('Invited. They can sign in with a code.')
  }))),status,list)
  async function draw(message,saved) {
    const members=await request('/api/people')
    const pending=pendingRows(list,saved)
    status.textContent=message
    list.replaceChildren()
    for(const p of members.filter(p=>p.role!=='none')) {
      if(pending.has(p.email)) {list.append(pending.get(p.email));continue}
      const path='/api/people/'+encodeURIComponent(p.email)
      const limit=Object.assign(el('input'),{type:'number',required:true,min:'0',step:'0.01',value:p.limit})
      const owner=p.role==='owner'
      const choice=select('Role for '+p.name,roles,p.role)
      const save=button('Save',()=>run(async()=>{
        if(!limit.reportValidity()) return
        if(limit.valueAsNumber!==p.limit) await send('/api/ai/limit','PUT',{email:p.email,limit:limit.valueAsNumber})
        if(!owner&&choice.value!==p.role) await send(path,'PUT',{role:choice.value})
        await draw('Saved changes for '+p.name+'.',p.email)
      }))
      limit.ariaLabel='Monthly AI limit in US dollars for '+p.name
      list.append(member(p,owner?compact('Owner'):choice,save,limit,!owner&&button('Remove',()=>run(async()=>{
        await send(path,'DELETE')
        await draw(p.name+' no longer has access.')
      }))))
    }
  }
  run(()=>draw(''))
}

function share(board,sheet,run) {
  const {body}=sheet('Share '+board.title,'panel share')
  const path='/api/boards/'+encodeURIComponent(board.id)+'/access'
  const status=Object.assign(para(''),{role:'status'}),list=box('stack')
  body.append(para('Choose who can open this board.'),status,list)
  async function draw(message,saved) {
    const people=await request(path)
    const pending=pendingRows(list,saved)
    status.textContent=message
    list.replaceChildren()
    if(!people.some(p=>!p.fixed)) list.append(compact('Ask the team owner to invite people first.'))
    for(const p of people) {
      if(pending.has(p.email)) {list.append(pending.get(p.email));continue}
      const choice=select('Access for '+p.name,[['none','No access'],...roles,['owner','Board owner']],p.role)
      list.append(member(p,p.fixed?compact('Owner'):choice,!p.fixed&&button('Save',()=>run(async()=>{
        await send(path,'PUT',{email:p.email,role:choice.value})
        await draw('Updated access for '+p.name+'.',p.email)
      }))))
    }
  }
  run(()=>draw(''))
}

try {
  root.dataset.theme=localStorage.getItem('studio-appearance')||'system'
} catch {}
try {
  user=await store.info()
  stop=startStudio({store,root,route:location.hash})
} catch {signIn()}
