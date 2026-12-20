import {el,box,button,select,date} from './ui.js'

const roles=['view','comment','edit']
const permissions=prefix=>roles.map(role=>[role,prefix+role])
const heading=text=>el('h3','',text)
const row=(...children)=>box('row',...children)
const status=()=>Object.assign(el('p'),{role:'status'})

// A link past its date no longer works, so it reads as off.
function expire(state) {
  const end=new Date(state.started)
  end.setDate(end.getDate()+Number(state.days))
  if(state.access!=='off'&&state.days!=='0'&&end<new Date()) Object.assign(state,{access:'off',address:''})
}

export function share(board,settings,people0,sheet,preview,team,run) {
  if(team) return team.share(board,sheet,run)
  if(!settings.has(board.id)) settings.set(board.id,{
    people:new Map(Object.entries(people0||{})),access:'off',days:'30',dropped:false,notes:false,generation:0
  })
  const state=settings.get(board.id),{people}=state
  expire(state)
  const {body,close}=sheet('Share '+board.title,'panel share')
  const summary=status(),list=box('stack')
  function describe() {
    const names=['You']
    for(const email of people.keys()) {
      const first=email.split(/[.@_+-]/)[0]
      names.push(first?first[0].toUpperCase()+first.slice(1):email)
    }
    if(state.access!=='off') names.push('anyone with the link')
    summary.textContent=names.length===1?'Only you':names.slice(0,-1).join(', ')+' and '+names.at(-1)
  }

  const email=Object.assign(el('input'),{type:'email',autocomplete:'off',required:true,spellcheck:false})
  const error=Object.assign(box('share-error'),{role:'alert'})
  email.ariaDescribedByElements=[error]
  const permission=select('Permission',permissions('Can '),'view')
  function showPeople() {
    list.replaceChildren(row(el('strong','grow','You'),el('span','','Owner')))
    for(const [address,role] of people) {
      const change=select('Permission for '+address,permissions('Can '),role,value=>people.set(address,value))
      const remove=button('Remove',()=>{
        people.delete(address)
        showPeople()
        email.focus()
        clearError()
      },'','Remove '+address)
      list.append(box('person',el('span','',address),change,remove))
    }
    describe()
  }
  function clearError() {email.ariaInvalid='false';error.textContent=''}
  email.oninput=clearError
  function add() {
    const address=email.value.trim().toLowerCase()
    if(!email.validity.valid||!/@.+\./.test(address)||/^\.|\.\.|\.@/.test(address))
      error.textContent='Enter an email address like maya@example.com.'
    else if(people.has(address)) error.textContent='This person is already on the list.'
    else {
      people.set(address,permission.value)
      email.value=''
      showPeople()
    }
    email.ariaInvalid=String(!!error.textContent)
    email.focus()
  }
  email.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing) {e.preventDefault();add()}}
  showPeople()

  const link=select('Link',[['off','Off'],...permissions('Anyone can ')],state.access,changeLink)
  const details=box('stack'),message=status()
  function changeLink(value) {
    message.textContent=''
    if(value==='off') {
      state.address=''
      message.textContent='The old link is dead. Turning it on again makes a new one.'
      link.focus()
    } else if(state.access==='off') {
      const slug=board.title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'board'
      state.address='boards.example/b/'+slug+'-'+Math.random().toString(36).slice(2,6)+(++state.generation)
      state.started=Date.now()
    }
    state.access=value
    link.value=value
    showLink()
    describe()
  }
  function showLink() {
    details.replaceChildren()
    if(state.access==='off') return
    const address=Object.assign(el('input','sample-address grow'),{readOnly:true,value:state.address,ariaLabel:'Sample link'})
    const copy=button('Copy link',async()=>{
      try {
        await navigator.clipboard.writeText(address.value)
        if(address.isConnected) message.textContent='Copied. This is a sample link.'
      } catch {
        if(!address.isConnected) return
        address.select()
        message.textContent='Select Copy to copy this sample link.'
      }
    })
    const until=status()
    function expires(days) {
      state.days=days
      const end=new Date(state.started)
      end.setDate(end.getDate()+Number(days))
      until.textContent=days==='0'?'Never expires':'Expires '+end.toLocaleDateString('en-US',{dateStyle:'medium'})
    }
    const duration=select('Expires',[['1','1 day'],['7','7 days'],['30','30 days'],['0','Never']],state.days,expires)
    expires(state.days)
    details.append(row(address,copy),row(el('label','row','Expires',duration),until),
      button('Turn off link',()=>changeLink('off'),'plain'))
  }
  showLink()
  function visibility(label,key) {
    const control=button(label,()=>{
      state[key]=!state[key]
      control.ariaChecked=String(state[key])
    })
    control.role='switch'
    control.ariaChecked=String(state[key])
    return control
  }
  body.append(el('strong','','Preview. Nothing is sent and no link works yet.'),
    heading('Who can open it'),summary,heading('Add people'),
    box('field',el('label','','Email',email),error),row(permission,button('Add',add,'primary')),
    el('small','','View: look and compare. Comment: also leave notes. Edit: also add, branch and combine.'),
    list,heading('Link'),link,details,message,heading('What people with the link can see'),
    visibility('Show dropped versions','dropped'),visibility('Show notes','notes'),
    button('See it as a viewer',()=>{close();preview(state)},'primary'),
    el('small','','Boards stay on your computer until you share them.'))
}

// Filter once for the canvas, version navigation and both sides of Compare.
export function sharedBoard(board,state) {
  const visible=board.versions.filter(v=>state.dropped||v.status!=='dropped')
  const ids=new Set(visible.map(v=>v.id))
  const hidden=board.versions.filter(v=>!ids.has(v.id))
  const words=text=>' '+text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').replace(/(\d) (?=[a-z]\b)/g,'$1').trim()+' '
  // A label or a longer name anywhere gives a version away. A one-word name, such as Cat, only does as a whole title.
  const tells=text=>hidden.some(v=>words(text).includes(words(v.label))||words(text)===words(v.title)||
    words(v.title).trim().includes(' ')&&words(text).includes(words(v.title)))
  return {...board,requests:[],versions:visible.map(v=>{
    const parents=v.parents.filter(id=>ids.has(id))
    // Words that name a hidden version are left out too.
    return {...v,parents,hiddenParent:parents.length!==v.parents.length,notes:state.notes?v.notes.filter(n=>!tells(n.text)):[],
      hiddenNotes:state.notes&&v.notes.some(n=>tells(n.text)),reviewed:v.items.map(i=>i.id),
      title:tells(v.title)?'Version '+v.label:v.title,summary:tells(v.summary)?'':v.summary}
  })}
}

export function sharedNotes(v,team) {
  const list=box('stack',heading('Notes'))
  if(v.hiddenNotes) list.append(el('small','','Some notes are about a version that isn’t shared.'))
  else if(!v.notes.length) list.append(el('small','','No notes'))
  for(const n of v.notes) {
    const item=v.items.find(i=>i.id===n.itemId)
    list.append(box('note',team&&team.credit(n.by),el('small','',(item?item.part+', ':'')+(team?'':n.by+', ')+date(n.at)),el('p','',n.text)))
  }
  return list
}
