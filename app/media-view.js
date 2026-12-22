import {media,csvReader} from './media.js'
import {diffWords} from './core.js'
import {el,box,compact,row} from './ui.js'

const sizeText=n=>n<1024?n+' bytes':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB'

async function read(src) {
  const response=await (src.read?src.read():fetch(src))
  if(!response.ok) throw Error()
  return response
}

async function code(src) {
  const stream=(await read(src)).body.pipeThrough(new TextDecoderStream())
  const reader=stream.getReader()
  let text='',lines=0,cr=false
  try {
    while(true) {
      const {done,value}=await reader.read()
      if(done) return {text}
      const chunk=(cr?value.replace(/^\n/,''):value).replace(/\r\n?/g,'\n')
      cr=value.endsWith('\r')
      for(let i=chunk.indexOf('\n');i>=0;i=chunk.indexOf('\n',i+1)) {
        if(++lines===2000) return {text:text+chunk.slice(0,i),limited:true}
      }
      text+=chunk
    }
  } finally {await reader.cancel()}
}

function numbered(panel,words,side,limited) {
  const pre=el('pre','source')
  let line=el('span')
  pre.append(line)
  for(const {type,text} of words) {
    if(type!=='same'&&type!==(side?'added':'removed')) continue
    text.split('\n').forEach((part,index)=>{
      if(index) {line=el('span');pre.append(line)}
      if(part) line.append(type==='same'?part:el(side?'ins':'del','',part))
    })
  }
  panel.append(pre)
  if(limited) panel.append(compact('Showing the first 2,000 lines.'))
}

async function table(panel,src) {
  const parser=csvReader()
  const reader=(await read(src)).body.pipeThrough(new TextDecoderStream()).getReader()
  while(true) {
    const {done,value}=await reader.read()
    if(done) break
    parser.write(value)
  }
  const {rows,count}=parser.end()
  const grid=el('table')
  rows.forEach((cells,i)=>grid.append(el('tr','',cells.map(value=>el(i?'td':'th','',value)))))
  panel.append(compact(count.toLocaleString()+(count===1?' row':' rows')+(count>200?' · Showing the first 200.':'')),box('sheet-grid',grid))
}

const failed=panel=>panel.append(compact('Could not show this file. Download it to open it.'))

// A page shown inside another site, like a shared preview of the demo, may not download files or open a PDF.
const inside=()=>globalThis.window&&window.self!==window.top

function filePanel(item,src) {
  const name=item.name||item.file?.split('/').pop()||item.part
  const download=Object.assign(el('a','','Download'),{download:name})
  if(src.bind) src.link(download,true)
  else download.href=src
  return box('stack media',row(el('strong','grow',name),!inside()&&download))
}

// Shared first and last lines need no word comparison, especially near the 2,000-line limit.
export function codeDiff(left,right) {
  const x=left.split(/(?<=\n)/),y=right.split(/(?<=\n)/)
  let first=0,last=0
  const shorter=Math.min(x.length,y.length)
  while(first<shorter&&x[first]===y[first]) first++
  while(first+last<shorter&&x.at(-1-last)===y.at(-1-last)) last++
  const middle=lines=>lines.slice(first,lines.length-last).join('')
  const l=middle(x),r=middle(y)
  const changes=!l||!r||l.length+r.length>500000?[{type:'removed',text:l},{type:'added',text:r}]:diffWords(l,r)
  return [{type:'same',text:x.slice(0,first).join('')},...changes,{type:'same',text:x.slice(x.length-last).join('')}]
}

export function compareCode(items,url) {
  const panels=items.map(item=>filePanel(item,url(item)))
  Promise.allSettled(items.map(item=>code(url(item)))).then(results=>{
    const [a,b]=results.map(r=>r.value)
    const words=a&&b&&codeDiff(a.text,b.text)
    results.forEach(({value},k)=>{
      if(value) numbered(panels[k],words||[{type:'same',text:value.text}],k,value.limited)
      else failed(panels[k])
    })
  })
  return panels
}

export function fileView(item,src,cover) {
  const {view,label}=media(item)
  const panel=filePanel(item,src)
  if(view==='audio'||view==='video') {
    const player=Object.assign(el(view),{controls:true,preload:'metadata',playsInline:true})
    player.onerror=()=>failed(panel)
    if(src.bind) src.bind(player,{failed:player.onerror})
    else player.src=src
    panel.append(player)
  } else if(view==='pdf'&&inside()) {
    if(cover) panel.append(cover)
    panel.append(row(el('span','page-icon'),compact('PDFs can’t open inside this preview. In the app, they open right here.')))
  } else if(view==='pdf') {
    const open=Object.assign(el('a','','Open in a new tab'),{target:'_blank',rel:'noopener noreferrer'})
    if(src.bind) src.link(open)
    else open.href=src
    panel.append(row(cover&&navigator.pdfViewerEnabled?box('pdf-cover',cover):el('span','page-icon'),open))
    if(navigator.pdfViewerEnabled) {
      const frame=Object.assign(el('iframe','pdf'),{title:item.name||item.part})
      if(src.bind) src.bind(frame,{failed:()=>failed(panel)})
      else frame.src=src
      panel.append(frame)
    } else if(cover) panel.append(cover)
  } else if(view==='csv') {
    table(panel,src).catch(()=>failed(panel))
  } else if(view==='code') {
    code(src).then(({text,limited})=>numbered(panel,[{type:'same',text}],0,limited)).catch(()=>failed(panel))
  } else {
    const size=compact(label)
    const show=n=>size.textContent=label+' · '+sizeText(n)
    if(item.size!=null) show(item.size)
    else (src.read?src.read({headers:{Range:'bytes=0-0'}}):fetch(src,{headers:{Range:'bytes=0-0'}})).then(r=>{
      const total=r.headers.get('Content-Range')?.split('/').pop()||r.headers.get('Content-Length')
      r.body?.cancel()
      if(total) show(Number(total))
    }).catch(()=>{})
    panel.append(size,compact('Save it as a PDF to see it here.'))
  }
  return panel
}

// Same uncompressed ZIP records as team/download.mjs, using browser byte arrays.
function archive() {
  const parts=[],directory=[],table=new Uint32Array(256)
  for(let i=0;i<256;i++) {
    let n=i
    for(let bit=0;bit<8;bit++) n=(n>>>1)^((n&1)?0xedb88320:0)
    table[i]=n
  }
  let offset=0
  function add(path,bytes) {
    const name=new TextEncoder().encode(path)
    if(offset+30+name.length+bytes.length>0xffffffff||name.length>65535||directory.length>=131070)
      throw Object.assign(Error('This version is too large for one ZIP.'),{user:true})
    let crc=-1
    for(const byte of bytes) crc=table[(crc^byte)&255]^(crc>>>8)
    const header=new DataView(new ArrayBuffer(30))
    header.setUint32(0,0x04034b50,true)
    header.setUint16(4,20,true)
    header.setUint16(6,0x800,true)
    header.setUint16(12,33,true)
    header.setUint32(14,~crc,true)
    header.setUint32(18,bytes.length,true)
    header.setUint32(22,bytes.length,true)
    header.setUint16(26,name.length,true)
    const record=new DataView(new ArrayBuffer(46))
    record.setUint32(0,0x02014b50,true)
    record.setUint16(4,20,true)
    new Uint8Array(record.buffer).set(new Uint8Array(header.buffer,4),6)
    record.setUint32(42,offset,true)
    parts.push(header,name,bytes)
    directory.push(record,name)
    offset+=30+name.length+bytes.length
  }
  function finish() {
    const end=new DataView(new ArrayBuffer(22))
    end.setUint32(0,0x06054b50,true)
    end.setUint16(8,directory.length/2,true)
    end.setUint16(10,directory.length/2,true)
    end.setUint32(12,directory.reduce((n,b)=>n+b.byteLength,0),true)
    end.setUint32(16,offset,true)
    return new Blob([...parts,...directory,end],{type:'application/zip'})
  }
  return {add,finish}
}

export async function versionFiles(v,url,original) {
  const files=[],seen=new Set()
  for(const item of v.items) {
    const src=item.file&&url(item)
    for(const entry of item.include?.length?item.include:[item]) {
      if(entry.file&&seen.has(entry.file)) continue
      if(entry.file) seen.add(entry.file)
      const raw=entry.name||entry.file?.split('/').pop()||item.part
      const path=raw.split('/').map(s=>s.replace(/[\\:*?"<>|\x00-\x1f]/g,'_').replace(/^\.*$/,'_')).join('/')
      const name=entry.file?path:path+(/\.(txt|md)$/i.test(path)?'':'.txt')
      files.push({name,async blob(){
        if(!entry.file) return new Blob([item.text??item.url],{type:'text/plain'})
        if(!src) throw Error()
        const saved=original?.(entry)
        if(saved) return saved
        const response=src.read?await src.read(undefined,entry===item?null:entry.name,true):
          await read(item.kind==='page'&&src.startsWith('/files/')?src+'?download':src)
        if(!response.ok) throw Error()
        return response.blob()
      }})
    }
  }
  try {
    let blob,download
    if(files.length===1) {
      blob=await files[0].blob()
      download=files[0].name.split('/').pop()
    } else {
      const zip=archive(),names=new Set()
      for(const file of files) {
        let name=file.name,n=1
        while(names.has(name.toLowerCase())) name=(++n)+'-'+file.name
        names.add(name.toLowerCase())
        zip.add(name,new Uint8Array(await (await file.blob()).arrayBuffer()))
      }
      blob=zip.finish()
      download=v.label+'.zip'
    }
    return {blob,download}
  } catch(e) {
    if(e.user) throw e
    throw Object.assign(Error('Could not export this version. Reopen it and try again.'),{user:true})
  }
}

export async function exportVersion(v,url,original) {
  const {blob,download}=await versionFiles(v,url,original)
  const href=URL.createObjectURL(blob)
  Object.assign(el('a'),{href,download}).click()
  setTimeout(()=>URL.revokeObjectURL(href),60000)
}
