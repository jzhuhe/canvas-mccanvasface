import {media,readCSV,pdfCover} from './media.js'

export function el(tag,cls='',...children) {
  const node=document.createElement(tag)
  if(cls) node.className=cls
  for(const child of children.flat()) {
    if(child==null || child===false) continue
    if(child instanceof Node) node.append(child)
    else {
      const text=document.createTextNode('')
      text.textContent=String(child)
      node.append(text)
    }
  }
  return node
}
export const box=(cls,...children)=>el('div',cls,...children)
export function button(label,fn,cls='',name) {
  const b=el('button',cls,label)
  b.type='button'
  if(name) { b.ariaLabel=name; b.title=name }
  b.onclick=fn
  return b
}
export function select(name,pairs,value,change) {
  const s=el('select')
  s.ariaLabel=name
  for(const [key,title] of pairs) s.add(new Option(title,key,false,key===value))
  s.onchange=()=>change?.(s.value)
  return s
}
export function toggle(label,on,fn) {
  const b=button(label,fn)
  b.ariaPressed=String(on)
  return b
}
export const phone=()=>matchMedia('(max-width:767px)').matches
export const date=at=>new Date(at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})
let consent=false
export function field(label,value='',multiline=false,update) {
  const input=el(multiline?'textarea':'input')
  input.ariaLabel=label
  input.name=label
  input.autocomplete='off'
  input.value=value
  input.oninput=()=>update?.(input.value)
  const Speech=window.SpeechRecognition || window.webkitSpeechRecognition
  const wrap=box('field',el('label','',label,input))
  if(Speech) {
    let speech
    const hint=el('small','hint')
    hint.role='status'
    const mic=button('',null,'mic','Dictate '+label)
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    const path=document.createElementNS(svg.namespaceURI,'path')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('aria-hidden','true')
    path.setAttribute('d','M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 10v1a7 7 0 0 0 14 0v-1 M12 18v4 M8 22h8')
    svg.append(path)
    mic.append(svg)
    mic.onclick=()=>{
      if(speech) return speech.stop()
      if(!consent) {
        consent=true
        hint.textContent='Your browser may send the sound to its maker to turn it into text. Press the mic again to start.'
        return
      }
      hint.textContent=''
      speech=new Speech()
      speech.onresult=e=>{
        input.value+=(input.value?' ':'')+e.results[0][0].transcript
        input.dispatchEvent(new Event('input',{bubbles:true}))
      }
      speech.onerror=()=>{hint.textContent='Couldn’t hear you. Check the microphone, or type instead.'}
      speech.onend=()=>{speech=null; mic.ariaPressed='false'}
      mic.ariaPressed='true'
      try {speech.start()} catch {speech.onerror();speech.onend()}
    }
    wrap.append(mic,hint)
  }
  return {input,wrap}
}
export function valid(url) {
  try {return /^https?:\/\//i.test(url) && ['http:','https:'].includes(new URL(url).protocol)}
  catch {return false}
}
export function link(label,url) {
  if(!valid(url)) return el('span','',label,' (invalid link)')
  return Object.assign(el('a','',label),{href:url,target:'_blank',rel:'noopener noreferrer'})
}
export function markdown(text) {
  const out=box('markdown')
  let pre
  for(const line of String(text||'').split(/\r?\n/)) {
    if(line.startsWith('```')) {
      if(pre) pre=null
      else {pre=el('pre'); out.append(pre)}
      continue
    }
    if(pre) {pre.append(line+'\n'); continue}
    const hash=line.match(/^(#{1,4}) /)?.[0]
    const row=el(hash?'h'+(hash.length):'p')
    const str=line.slice(hash?.length||0).replace(/^[-*] /,'• ')
    let offset=0
    for(const m of str.matchAll(/\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)|\*([^*]+)\*/g)) {
      row.append(str.slice(offset,m.index),m[3]?link(m[3],m[4]):el(m[1]?'strong':m[2]?'code':'em','',m[1]||m[2]||m[5]))
      offset=m.index+m[0].length
    }
    row.append(str.slice(offset))
    out.append(row)
  }
  return out
}

// SVG image mode disables scripts, navigation and external resource loading.
// Parse in a detached document to avoid starting downloads from saved pages.
const stills=new Map()
// The local server can take a true picture of a saved page. Elsewhere, draw a simple still instead.
async function photo(src) {
  if(!src.startsWith('/files/')) throw Error()
  const res=await fetch(src.replace('/files/','/photos/'))
  if(!res.ok) throw Error()
  return URL.createObjectURL(await res.blob())
}
async function snapshot(src) {
  const res=await (src.read?src.read():fetch(src))
  if(!res.ok) throw Error()
  const html=await res.text()
  const doc=document.implementation.createHTMLDocument()
  const range=doc.createRange()
  range.selectNodeContents(doc.body)
  const fragment=range.createContextualFragment(html)
  fragment.querySelectorAll('script,iframe,object,embed,link,base,meta,audio,video,animate,animateTransform').forEach(n=>n.remove())
  // In a picture, 100vh means the height of the small card. Measure from the 1080 by 540 page instead.
  const fixed=css=>css.replace(/(?<![\w#-])(\d*\.?\d+)[dsl]?v(h|w|min|max)\b/gi,(_,n,side)=>+(n*(/^(w|max)$/i.test(side)?10.8:5.4)).toFixed(3)+'px')
  fragment.querySelectorAll('style').forEach(n=>{n.textContent=fixed(n.textContent)})
  fragment.querySelectorAll('[style]').forEach(n=>n.setAttribute('style',fixed(n.getAttribute('style'))))
  const xml=new XMLSerializer().serializeToString(fragment)
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="540"><rect width="1080" height="540" fill="white"/><foreignObject width="1080" height="540"><html xmlns="http://www.w3.org/1999/xhtml"><body><style>:where(body){margin:0;min-height:540px}</style>'+xml+
    '<style>*{animation:none!important;transition:none!important}</style></body></html></foreignObject></svg>')
}
function wave(canvas,samples) {
  const ctx=canvas.getContext('2d')
  ctx.fillStyle='#788696'
  ctx.clearRect(0,0,240,48)
  for(let i=0;i<60;i++) {
    let peak=0
    if(samples) {
      const step=samples.length/60
      for(let n=Math.floor(i*step);n<(i+1)*step;n++) peak=Math.max(peak,Math.abs(samples[n]))
    } else peak=.2+.6*Math.abs(Math.sin(i*.24)*Math.cos(i*1.2))
    const half=Math.max(1,Math.min(24,peak*32))
    ctx.fillRect(i*4,24-half,2,half*2)
  }
}

function fileCover(frame,item,src) {
  const {view,label}=media(item)
  const face=el('span','file-cover',el('b','',label))
  frame.append(face)
  if(view==='pdf') face.prepend(el('span','page-icon'))
  if(view==='file'||view==='pdf') return
  const canvas=Object.assign(el('canvas'),{width:240,height:48})
  if(view==='audio') {
    face.replaceChildren(el('b','truncate',item.name||item.part),canvas)
    wave(canvas)
    if(item.size>2*1024**2) return
  }
  const range=bytes=>src.read?src.read({headers:{Range:bytes}}):fetch(src,{headers:{Range:bytes}})
  async function load() {
    if(!src) return
    if(view==='video') {
      const still=Object.assign(el('video'),{muted:true,playsInline:true,preload:'metadata'})
      still.addEventListener('loadedmetadata',()=>{still.currentTime=Math.min(.05,still.duration/2)})
      still.onloadeddata=still.onseeked=()=>{
        if(!still.videoWidth||still.readyState<2) return
        still.onloadeddata=still.onseeked=null
        canvas.width=480
        canvas.height=Math.min(960,Math.round(480*still.videoHeight/still.videoWidth))
        canvas.getContext('2d').drawImage(still,0,0,canvas.width,canvas.height)
        canvas.className='still'
        face.replaceChildren(canvas,el('span','play-mark','\u25b6'))
        still.removeAttribute('src')
        still.load()
      }
      if(src.bind) src.bind(still)
      else still.src=src
    } else if(view==='audio') {
      const response=await range('bytes=0-2097151')
      const total=response.headers.get('Content-Range')?.split('/').pop()||response.headers.get('Content-Length')
      if(!response.ok||!total||Number(total)>2*1024**2) {response.body?.cancel();return}
      const context=new OfflineAudioContext(1,1,8000)
      const audio=await context.decodeAudioData(await response.arrayBuffer())
      wave(canvas,audio.getChannelData(0))
    } else {
      const response=await range('bytes=0-2047')
      if(!response.ok) return
      const text=await response.text()
      const lines=view==='csv'?readCSV(text,3).rows.map(r=>r.join('   ')):text.split(/\r\n?|\n/,3)
      face.append(el('span','file-lines',lines.join('\n')))
    }
  }
  const observer=new IntersectionObserver(([entry])=>{
    if(!entry.isIntersecting) return
    observer.disconnect()
    load().catch(()=>{})
  })
  observer.observe(frame)
}

export {cover} from './media.js'
export function thumbnail(item,url,items=[]) {
  const frame=el('span','thumb')
  if(!item) return frame
  if(item.kind==='file') {
    const picture=media(item).view==='pdf'?pdfCover(item,items):items.find(x=>x.kind==='image'&&x.part===item.part)
    if(picture) item=picture
  }
  if(item.kind==='image'||item.kind==='page') {
    const img=Object.assign(el('img'),{alt:'',draggable:false,decoding:'async'})
    const src=url(item)
    const fallback=()=>frame.replaceChildren(el('span','excerpt',item.part))
    img.onerror=fallback
    if(!src) fallback()
    else if(src.bind) {
      fallback()
      const observer=new IntersectionObserver(([entry])=>{
        if(!entry.isIntersecting) return
        observer.disconnect()
        img.onload=()=>frame.replaceChildren(img)
        const picture=item.kind==='page'
        src.bind(img,{picture,failed:()=>picture?snapshot(src).then(data=>{img.src=data}).catch(fallback):fallback()})
      })
      observer.observe(frame)
    }
    else if(item.kind==='image') {img.loading='lazy';img.src=src;frame.append(img)}
    else {
      const observer=new IntersectionObserver(([entry])=>{
        if(!entry.isIntersecting) return
        observer.disconnect()
        if(!stills.has(src)) stills.set(src,photo(src).catch(()=>snapshot(src)))
        stills.get(src).then(data=>{img.src=data;frame.replaceChildren(img)}).catch(fallback)
      })
      observer.observe(frame)
      fallback()
    }
  } else if(item.kind==='file') fileCover(frame,item,url(item))
  else frame.append(el('span','excerpt',String(item.text||item.url||item.name||item.part).replace(/^#{1,4} |\*\*|`/gm,'').slice(0,240)))
  return frame
}

export const row=(...nodes)=>box('row',...nodes)
export const title=text=>el('h2','grow',text)
export const primary=(text,fn)=>button(text,fn,'primary')
export const para=text=>el('p','',text)
export const compact=text=>el('small','',text)
