// Presentation only. The saved kind stays 'file', including on older boards.
const formats = {
  mp4:'video/mp4', m4v:'video/mp4', webm:'video/webm', mov:'video/quicktime', ogv:'video/ogg',
  mp3:'audio/mpeg', m4a:'audio/mp4', wav:'audio/wav', aac:'audio/aac', ogg:'audio/ogg',
  oga:'audio/ogg', opus:'audio/ogg', flac:'audio/flac', weba:'audio/webm',
  pdf:'application/pdf', csv:'text/csv'
}
const code = new Set('js mjs cjs ts jsx tsx css scss less json jsonl ndjson py rb sh bash zsh ps1 sql yaml yml xml toml ini go rs java kt swift c h cpp hpp cs php r vue svelte graphql ipynb'.split(' '))
const labels = {video:'Video',audio:'Sound',pdf:'PDF',csv:'CSV spreadsheet',code:'Code'}
const office = {ppt:'PowerPoint',pptx:'PowerPoint',doc:'Word',docx:'Word',xls:'Excel',xlsx:'Excel',zip:'ZIP'}

export function cover(version) {
  const first=version?.items[0]
  if(!first) return
  const images=version.items.filter(i=>i.kind==='image')
  if(first.kind==='file'||first.kind==='page') return images.find(i=>i.part===first.part)||images[0]||first
  return images[0]||first
}

export function mediaType(ext) {
  return Object.hasOwn(formats,ext)?formats[ext]:code.has(ext)?'text/plain':undefined
}

// Keep the original files individually available for review and export.
// Only the grid and card combine a PDF with its matching picture.
export function pdfCover(item,items) {
  if(item.kind!=='file'||media(item).view!=='pdf') return
  const stem=i=>(i.name||i.file?.split('/').pop()||i.part).replace(/\.[^.]+$/,'').toLowerCase()
  return items.find(i=>i.kind==='image'&&stem(i)===stem(item))
}

export function tileItems(items) {
  const covers=new Set(items.map(item=>pdfCover(item,items)))
  return items.filter(item=>!covers.has(item))
}

// Use extensions to distinguish files in the same drop, in either order.
export function appendFiles(items,added) {
  const tiles=new Set(tileItems([...items,...added]))
  const counts=new Map()
  for(const {part} of tiles) counts.set(part,(counts.get(part)||0)+1)
  for(const item of added) {
    if(tiles.has(item)&&counts.get(item.part)>1) {
      item.part=item.name
      let n=1
      while(items.some(i=>i.part===item.part)) item.part=item.name+' '+(++n)
    }
    items.push(item)
  }
}

export function media({name,file,type=''}) {
  const ext=/\.([^./\\]+)$/.exec(name||file||'')?.[1].toLowerCase()
  const known=Object.hasOwn(formats,ext)&&formats[ext]
  const supplied=String(type).split(';')[0].trim().toLowerCase()
  const mime=known==='video/webm'&&supplied==='audio/webm'?supplied:known||supplied
  let view='file'
  if(Object.hasOwn(office,ext)) return {view,label:office[ext]+' file'}
  if(!known&&code.has(ext)) view='code'
  else if(mime==='application/pdf') view='pdf'
  else if(mime==='text/csv'||mime==='application/csv') view='csv'
  else if(/^(audio|video)\/[\w.+-]+$/.test(mime)) view=mime.split('/')[0]
  else if(/^(?:text|application)\/(?:x-)?(?:javascript|typescript|css|json|python|sh|sql|yaml|xml)$/.test(mime)) view='code'
  return {view,label:labels[view]||(ext?ext.toUpperCase()+' file':'File'),mime}
}

export const resultName=name=>/\.(html?|svg|md|txt|csv|js|css|json|py)$/i.test(name)

// Keep counting after the preview fills, without retaining the rest of the file.
export function csvReader(limit=200) {
  const rows=[]
  let row=[],field='',quoted=false,afterQuote=false,cr=false,count=0,pending=false
  function cell() {
    if(count<limit) row.push(field)
    field=''
  }
  function finish() {
    cell()
    if(count++<limit) {rows.push(row);row=[]}
    pending=false
  }
  function write(text) {
    let start=0
    for(const match of text.matchAll(/[",\r\n]/g)) {
      const ch=match[0],i=match.index
      if(i>start) {
        if(count<limit) field+=text.slice(start,i)
        cr=afterQuote=false
      }
      start=i+1
      if(cr&&ch==='\n') {cr=false;continue}
      cr=false
      pending=true
      if(ch==='"') {
        if(afterQuote&&count<limit) field+='"'
        afterQuote=quoted
        quoted=!quoted
      } else {
        afterQuote=false
        if(quoted) {if(count<limit) field+=ch}
        else if(ch===',') cell()
        else {finish();cr=ch==='\r'}
      }
    }
    if(start<text.length) {
      pending=true
      cr=afterQuote=false
      if(count<limit) field+=text.slice(start)
    }
  }
  return {write,end() {
    if(pending) finish()
    return {rows,count}
  }}
}

export function readCSV(text,limit=200) {
  const reader=csvReader(limit)
  reader.write(text)
  return reader.end()
}
