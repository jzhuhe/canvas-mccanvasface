import {el,box,button,phone,thumbnail} from './ui.js'
import {ancestors,reviewState} from './core.js'
import {tileItems} from './media.js'

export function layout(board,width,height,gap,jobs={}) {
  const nodes=[...board.versions],order=new Map()
  for(const r of board.requests) {
    const job=jobs[r.id],results=job?.versionIds||r.resultIds||[]
    for(const id of results) order.set(id,r.createdAt)
    if(!['waiting','working','failed'].includes(job?.state||r.status)) continue
    const count=r.count||1
    for(let slot=results.length;slot<count;slot++) {
      nodes.push({...r,slot,request:r,id:slot===results.length?r.id:r.id+':'+slot})
    }
  }
  // Keep each group together when simultaneous requests finish out of order.
  const time=v=>order.get(v.id)||v.createdAt||''
  nodes.sort((a,b)=>a.round-b.round||time(a).localeCompare(time(b)))
  // Each separate starting point gets a row of its own, one under the other. A very tall board starts a second column.
  const narrow=phone(),space=narrow?18:28,limit=(narrow?14:10)*(height+space)
  const positions=new Map(),edges=[],columns=[]
  for(const group of families(nodes)) {
    const block=arrange(group,width,height,gap,space)
    let column=columns.at(-1)
    if(!column||column.tall&&column.tall+block.tall>limit) columns.push(column={tall:0,wide:0,blocks:[]})
    column.blocks.push(block)
    column.tall+=block.tall+space*2
    column.wide=Math.max(column.wide,block.wide)
  }
  let left=0,bottom=0
  for(const {blocks,wide} of columns) {
    let top=0
    for(const block of blocks) {
      for(const n of block.placed) {n.x+=left;n.y+=top}
      for(const entry of block.positions) positions.set(...entry)
      edges.push(...block.edges)
      top+=block.tall+space*2
    }
    bottom=Math.max(bottom,top-space*2)
    left+=wide+gap*2
  }
  return {positions,edges,left:0,right:Math.max(0,left-gap*2),bottom}
}

function families(nodes) {
  const group=new Map()
  for(const n of nodes) {
    const joined=new Set((n.parents||n.from).map(id=>group.get(id)))
    const own=[...joined].flat().concat(n)
    for(const member of own) group.set(member.id,own)
  }
  // Keep the order people started them in, and the order of cards inside each one.
  return [...new Set(nodes.map(n=>group.get(n.id)))].map(own=>nodes.filter(n=>own.includes(n)))
}

// The board reads left to right: a version sits in the column after the one it came from, however late it was made.
// Cards spread out, and come together again when they are combined.
// Reserve a narrow slot in each skipped column so long lines never cross a card. x is the middle of a card, y is its top.
function arrange(nodes,width,height,gap,space) {
  const rounds=[],positions=new Map(),edges=[],put=n=>(rounds[n.round]??=[]).push(n)
  // A dropped version stays on the board, but smaller, unless something came from it.
  const used=new Set(nodes.flatMap(v=>v.parents||v.from))
  for(const v of nodes) {
    const scale=v.status==='dropped'&&!used.has(v.id)?.55:1
    const round=1+Math.max(0,...(v.parents||v.from).map(id=>positions.get(id).round))
    const n={v,scale,round,size:height*scale,parents:[]}
    put(n)
    positions.set(v.id,n)
    for(const id of v.parents||v.from) {
      let parent=positions.get(id)
      for(let round=parent.round+1;round<n.round;round++) {
        const slot={round,scale:1,size:4,parents:[parent]}
        put(slot)
        edges.push({parent,child:slot,id,to:v.id})
        parent=slot
      }
      n.parents.push(parent)
      edges.push({parent,child:n,id,to:v.id})
    }
  }
  let top=Infinity,low=-Infinity,last=1
  rounds.forEach((column,round)=>{
    last=round
    column.forEach((n,i)=>{
      n.x=(round-1)*(width+gap)+width*n.scale/2
      n.target=n.parents.length?n.parents.reduce((sum,p)=>sum+p.middle,0)/n.parents.length:(i-(column.length-1)/2)*(height+space)
    })
    column.sort((a,b)=>a.target-b.target)
    // Pool neighbours until each group can sit at its mean without overlap.
    const groups=[]
    let cursor=0
    for(const n of column) {
      n.offset=cursor+n.size/2
      cursor+=n.size+space
      groups.push({nodes:[n],mean:n.target-n.offset})
      while(groups.length>1 && groups.at(-2).mean>groups.at(-1).mean) {
        const b=groups.pop(),a=groups.pop()
        groups.push({nodes:a.nodes.concat(b.nodes),mean:(a.mean*a.nodes.length+b.mean*b.nodes.length)/(a.nodes.length+b.nodes.length)})
      }
    }
    for(const g of groups) for(const n of g.nodes) {
      n.middle=g.mean+n.offset
      top=Math.min(top,n.middle-n.size/2)
      low=Math.max(low,n.middle+n.size/2)
    }
  })
  const placed=rounds.flat()
  for(const n of placed) n.y=n.middle-(n.v?n.size:height)/2-top
  return {positions,edges,placed,wide:last*(width+gap)-gap,tall:low-top}
}

export function requestFrame(positions,request,width,height,w,h) {
  const group=[...positions.values()].filter(n=>n.v.request===request||request.from.includes(n.v.id))
  const xs=group.map(n=>n.x),ys=group.map(n=>n.y)
  const l=Math.min(...xs)-w/2,r=Math.max(...xs)+w/2,t=Math.min(...ys),b=Math.max(...ys)+h
  const z=Math.min(1,(width-32)/(r-l),(height-32)/(b-t))
  return {x:(width-(l+r)*z)/2,y:(height-(t+b)*z)/2,z}
}

function cardCover(all,url) {
  const items=tileItems(all)
  if(items.length<2) return thumbnail(items[0],url,all)
  const pictures=items.slice(0,6).map(item=>thumbnail(item,url,all))
  const mosaic=el('span','thumb mosaic',pictures)
  if(items.length>6) mosaic.append(el('small','more-parts','+'+(items.length-6)))
  return mosaic
}

export function canvas({team,board,jobs,view,url,choose,open,clear,waiting,selectBar,tools,preview,host}) {
  const small=phone(), w=small?168:232,h=small?146:180,gap=small?46:84
  const {positions,edges,left,right,bottom}=layout(board,w,h,gap,jobs)
  const world=box('world'), area=box('canvas',world)
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
  svg.setAttribute('aria-hidden','true')
  world.append(svg)
  const cards=new Map()
  const hidden=v=>view.hide && v?.status==='dropped'
  for(const {v,x,y,scale} of positions.values()) {
    if(hidden(v)) continue
    let card
    if(v.items) {
      const status=v.id===board.mainId?'Main':v.status==='picked'?'Picked':v.status==='dropped'?'Dropped':''
      const unread=reviewState(v).state!=='reviewed'
      const from=v.origin||v.hiddenParent?"From a version that isn't shared":
        v.parents.length>1?'From '+v.parents.map(id=>positions.get(id).v.label).join(' and '):''
      const note=v.notes.length?v.notes.length+' '+(v.notes.length===1?'note':'notes'):''
      const sample=v.by==='Sample result'?v.by:''
      const decision=status==='Main'?board.mainBy:status==='Picked'?v.statusBy:null
      const name=[v.label,v.title,status,team&&v.by,team&&decision,unread?'Not reviewed':'',note,from,sample].filter(Boolean).join(' ')
      card=preview?box('card '+v.status):button('',e=>choose(v,e.shiftKey),'card '+v.status,name)
      card.dataset.id=v.id
      card.onkeydown=e=>{
        if(e.key==='Enter'&&!preview) { e.preventDefault(); open(v) }
      }
      card.ondblclick=()=>{if(!preview) open(v)}
      const cover=cardCover(v.items,url)
      if(sample) cover.append(el('small','sample',sample))
      const hiddenFrom=v.origin||v.hiddenParent
      card.append(cover,
        box('caption',box('row',el('b','',v.label),unread&&el('span','dot'),status&&el('span','tag '+status,status),
          el('span','grow'),el('small','',note)),
          el('strong','truncate',v.title),team&&box('credits',team.credit(v.by),decision&&team.credit(decision,status+' by '),
            !hiddenFrom&&from&&el('small','truncate',from)),
          (!team||hiddenFrom)&&el('small',hiddenFrom?'hidden-parent':'truncate',from)))
      cards.set(v.id,card)
    } else {
      card=waiting(v.request,v.slot)
      card.dataset.id=v.id
    }
    Object.assign(card.style,{left:(x-w*scale/2)+'px',top:y+'px',width:w+'px',height:h+'px',...(scale<1&&{scale:String(scale),transformOrigin:'0 0'})})
    world.append(card)
  }
  for(const edge of edges) {
    const {parent:p,child:c,id,to}=edge
    if(hidden(positions.get(id).v)||hidden(positions.get(to).v)) continue
    const path=document.createElementNS(svg.namespaceURI,'path')
    // Out of the right side of one card, into the left side of the next, and straight on through a skipped round.
    const x1=p.x+w*p.scale/2,x2=c.x-w*c.scale/2,mid=(x1+x2)/2,y1=p.y+h*p.scale/2,y2=c.y+h*c.scale/2
    path.setAttribute('d',`M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`+(c.v?'l-6,-3.5m6,3.5l-6,3.5':'h'+w))
    svg.append(path)
    edge.path=path
  }
  const bar=box('dock'),actions=box('dock actions')
  host.append(area,bar,actions)
  function paint() {
    const ids=view.selected,lit=new Set(ids)
    const up=new Set(ids),down=new Set(ids)
    for(const id of ids) for(const p of ancestors(board,id)) {lit.add(p);up.add(p)}
    for(const {v} of positions.values()) if((v.parents||v.from).some(id=>down.has(id))) {
      lit.add(v.id);down.add(v.id)
    }
    for(const [id,card] of cards) {
      if(!preview) card.ariaPressed=String(ids.includes(id))
      card.classList.toggle('related',lit.has(id))
      card.classList.toggle('dim',!!ids.length&&!lit.has(id))
    }
    for(const {path,id,to} of edges) if(path) {
      const on=up.has(to)||down.has(id)
      path.classList.toggle('on',on)
      if(on) svg.append(path)
    }
    actions.replaceChildren(...selectBar())
    bar.hidden=small && actions.childElementCount>0
  }
  const pct=el('span','pct')
  const hint=el('small','board-hint',small?'Tap a card, then tap it again to open it. Drag to move, pinch to zoom.':
    'Click a card, then click it again to open it. Drag to move, pinch or Ctrl+scroll to zoom.')
  hint.hidden=!view.hint
  host.before(hint)
  let {x,y,z}=view
  let width,height
  function measure() {
    width=area.clientWidth
    height=Math.max(60,area.clientHeight-68)
  }
  measure()
  function apply() {
    world.style.transform=`translate3d(${x}px,${y}px,0) scale(${z})`
    const percent=Math.round(z*100)+'%'
    if(pct.textContent!==percent) pct.textContent=percent
    world.classList.toggle('far',z<.7)
    world.style.setProperty('--line',Math.max(1.6,1.3/z)+'px') // lines stay visible from far away
    // Below half size use the full-size controls in Request details.
    world.classList.toggle('tiny',z<.5)
    world.style.setProperty('--waiting-height',Math.max(44,Math.ceil(44/z))+'px')
    Object.assign(view,{x,y,z})
  }
  function fit(initial=false) {
    hint.hidden=true
    measure()
    z=Math.min(1,(width-32)/Math.max(1,right-left),(height-30)/Math.max(1,bottom))
    view.hint=initial&&positions.size>0&&w*z<120
    if(view.hint) {
      hint.hidden=false
      measure()
      z=.8
    }
    x=Math.max(16,(width-(right-left)*z)/2)-left*z
    y=Math.max(15,(height-bottom*z)/2)
    if(view.hint&&bottom*z>height-30) {
      const first=[...positions.values()].find(n=>!hidden(n.v))
      if(first) y=Math.min(y,height/2-(first.y+first.size/2)*z)
    }
    apply()
  }
  function zoom(factor,a,b,dx=0,dy=0) {
    if(a==null) {measure();a=width/2;b=height/2}
    const next=Math.min(4,Math.max(.025,z*factor))
    x=a-(a-x)*next/z+dx
    y=b-(b-y)*next/z+dy
    z=next
    apply()
  }
  bar.append(...tools(),box('zoom',button('−',()=>zoom(.8),'','Zoom out'),pct,button('+',()=>zoom(1.25),'','Zoom in')),button('Fit',()=>fit()))
  // The first card on an empty board would otherwise sit where the empty view left it, off centre.
  const wasEmpty=view.empty
  view.empty=!positions.size
  if(z&&!wasEmpty) apply()
  else fit(!preview)
  paint()
  function reveal(id,force=false) {
    measure()
    const p=positions.get(id)
    if(!p) return
    if(p.v.request&&!force) {
      const frame=requestFrame(positions,p.v.request,width,height,w,h)
      x=frame.x;y=frame.y;z=frame.z
      return apply()
    }
    const cx=x+p.x*z,cy=y+(p.y+h/2)*z
    if(force||cx<w*z/2||cx>width-w*z/2||cy<h*z/2||cy>height-h*z/2) {
      x=width/2-p.x*z;y=height/2-(p.y+h/2)*z
      apply()
    }
  }
  area.addEventListener('focusin',e=>{
    if(e.target.matches(':focus-visible')) reveal(e.target.closest('[data-id]')?.dataset.id)
  })
  area.addEventListener('wheel',e=>{
    e.preventDefault()
    const rect=area.getBoundingClientRect()
    zoom(Math.exp(-Math.max(-100,Math.min(100,e.deltaY*(e.deltaMode?16:1)))*.003),e.clientX-rect.left,e.clientY-rect.top)
  },{passive:false})
  const points=new Map()
  let moved=false,timer,origin
  const gesture=()=>{
    const [a,b=a]=points.values()
    return {a:(a.clientX+b.clientX)/2,b:(a.clientY+b.clientY)/2,d:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)||1}
  }
  area.onpointerdown=e=>{
    if(e.button!==0||e.target.closest('.waiting button')) return
    clearTimeout(timer)
    points.set(e.pointerId,e)
    if(points.size>1) {moved=true;return}
    moved=false
    origin=e
    const id=e.target.closest('.card')?.dataset.id
    if(id&&e.pointerType!=='mouse'&&!preview) timer=setTimeout(()=>{
      moved=true;choose(positions.get(id).v,true)
    },500)
  }
  area.onpointermove=e=>{
    if(!points.has(e.pointerId)) return
    if(!moved&&Math.hypot(e.clientX-origin.clientX,e.clientY-origin.clientY)<6) return
    clearTimeout(timer)
    moved=true
    if(!area.hasPointerCapture(e.pointerId)) area.setPointerCapture(e.pointerId)
    const old=gesture()
    points.set(e.pointerId,e)
    const now=gesture()
    if(points.size===1) {
      x+=now.a-old.a;y+=now.b-old.b
      apply()
    } else {
      const rect=area.getBoundingClientRect()
      zoom(now.d/old.d,old.a-rect.left,old.b-rect.top,now.a-old.a,now.b-old.b)
    }
  }
  area.onpointerup=area.onpointercancel=e=>{clearTimeout(timer);points.delete(e.pointerId)}
  area.oncontextmenu=e=>e.preventDefault()
  area.addEventListener('click',e=>{
    if(moved&&e.detail&&!e.target.closest('.waiting button')) {e.stopPropagation();return}
    if(!e.target.closest('button,.waiting')) clear()
  },true)
  return {paint,reveal,fit,area,cards}
}
