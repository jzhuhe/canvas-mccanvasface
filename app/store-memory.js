import {append, upgrade, checkNote, newId, makeEvent, resultTitle} from './core.js'
import {jobsFor, transition, waiting} from './jobs.js'
import {prepared, saved, summary, revisionArgs} from './prepare.js'
import {media} from './media.js'
import {guarded} from './config.js'

// Pages added to the demo stay offline, like saved pages in the app.
const offline = '<meta http-equiv="Content-Security-Policy" content="default-src data: blob: \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'; frame-src \'none\'">'

export function createMemoryStore(sample) {
  const boards = new Map(), listeners = new Map(), timers = new Map()
  const originals = new Map()
  const files = new Map(Object.entries(sample.files || {}))
  function reset() {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    boards.clear()
    originals.clear()
    for (const events of [...(sample.more || []), sample.events].filter(list=>list?.length)) boards.set(events[0].args.id, {events:upgrade(events),entries:[]})
    for (const [key,url] of files) if (url.startsWith('blob:')) {
      URL.revokeObjectURL(url)
      files.delete(key)
    }
  }
  reset()
  function data(id) {
    if (!boards.has(id)) throw Object.assign(new Error('This board is no longer here.'), {user:true})
    const {events,entries}=boards.get(id)
    return {id,events,entries,jobs:jobsFor(events,entries),revision:events.length+entries.length}
  }
  const load=(id,since)=>prepared(data(id),{since})
  function act(id,op,args={},since,by='You') {
    const creating=op==='board.create'
    const previous=creating?{events:[],entries:[],jobs:{}}:data(id)
    const ev=makeEvent(op,revisionArgs(previous.events,previous.revision,op,args),{by})
    checkNote(previous.events,ev)
    const entries=previous.entries.slice()
    const a=ev.args
    if(op==='request.add') entries.push(waiting(ev))
    if(op==='request.cancel'||(op==='version.add'&&a.requestId)) {
      let job=previous.jobs[a.requestId||a.id]
      function change(action,options={}) {
        job=transition(job,action,{by,...options},{id:newId('j'),at:ev.at})
        entries.push(job)
      }
      if(op==='request.cancel') change('stop')
      else {
        if(job?.state==='waiting') change('claim')
        const versionIds=[...(job?.versionIds||[]),a.id]
        const count=load(id).board.requests.find(r=>r.id===a.requestId)?.count
        change(versionIds.length>=count?'finish':'progress',{versionIds,count})
        a.attempt=job.attempt
      }
    }
    const events=append(previous.events,ev)
    id ??= a.id
    if(creating&&boards.has(id)) throw Object.assign(new Error('This board already exists.'),{user:true})
    boards.set(id,{events,entries})
    const result=saved(data(id),since)
    if(op==='request.add'&&(sample.branch||sample.results?.[id])) schedule(id,a.id,result.board)
    return result
  }
  // Only a new request is answered. One that Undo brings back stays as it is.
  function schedule(id, requestId, board, wait=2400) {
    for (const r of board.requests) {
      if (r.id !== requestId || timers.has(r.id)) continue
      timers.set(r.id, setTimeout(() => {
        timers.delete(r.id)
        const {board,jobs}=load(id)
        const pending = board.requests.find(x => x.id === r.id)
        if (pending?.status !== 'waiting'||!['waiting','working'].includes(jobs[r.id]?.state)) return
        const n=jobs[r.id].versionIds.length
        if(n<r.count) {
          // A board can bring its own prepared results, or one set for each part it holds.
          const own = sample.results?.[id]
          const parts = r.from.flatMap(from=>board.versions.find(v=>v.id===from)?.items.map(i=>i.part)||[])
          const ready = own?.parts ? own.parts[parts.find(part=>own.parts[part])] : own || sample
          if(!ready) {
            const {entries}=boards.get(id),stamp=()=>({id:newId('j'),at:new Date().toISOString()})
            const claimed=transition(jobs[r.id],'claim',{by:'Sample result'},stamp())
            entries.push(claimed,transition(claimed,'fail',{by:'Sample result',
              error:'The demo has no sample answer for this kind of file. In the app, the AI works on web pages, drawings and text.'},stamp()))
            listeners.get(id)?.forEach(fn=>fn())
            return
          }
          const result = r.type === 'combine' ? ready.blend : ready.branch[n % ready.branch.length]
          act(id,'version.add',{
            ...result, requestId:r.id,
            summary:[result.summary,sample.guide].filter(Boolean).join(' '),
            title:resultTitle(board,result.title,r.type==='combine'&&r.count>1)
          },undefined,'Sample result')
        }
        if(n+1<r.count) schedule(id, requestId, board, 360)
        listeners.get(id)?.forEach(fn=>fn())
      },wait))
    }
  }
  return {
    reset, load, people:sample.people, start:sample.start,
    info:()=>({mode:'demo',guide:sample.guide}),
    preparing:id=>timers.has(id),
    original:item=>originals.get(item.file),
    fileUrl:(id,item)=>files.get(item.file) || '',
    subscribe(id,fn) {
      if (!listeners.has(id)) listeners.set(id,new Set())
      listeners.get(id).add(fn)
      return ()=>listeners.get(id).delete(fn)
    },
    listBoards:()=>Array.from(boards.keys(),id=>summary(data(id))).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)),
    history:id=>prepared(data(id),{history:true}),
    at:(id,at)=>prepared(data(id),{at}),
    act,
    async addFiles(id,input) {
      load(id)
      return Promise.all(Array.from(input,async f=>{
        const {name,type}=f
        if (f.size>100*1024*1024) throw Object.assign(new Error('Choose a file under 100 MB.'),{user:true})
        const file=newId('f')+'/'+name
        const kind=/\.html?$/i.test(name)?'page':/\.(md|txt)$/i.test(name)?'text':
          /\.url$/i.test(name)?'link':type.startsWith('image/')||/\.(png|svg|webp|gif|jpe?g|avif)$/i.test(name)?'image':'file'
        const item={id:newId('i'),name,type,kind,file,part:/^index\.html?$/i.test(name)?'Home':name.replace(/\.[^.]+$/,'')}
        const preview=media(item)
        if(kind==='file') item.size=f.size
        if(kind==='text') item.text=await f.text()
        if(kind==='link') item.url=(await f.text()).match(/https?:\/\/[^\s]+/i)?.[0] || ''
        // Keep a copy: a File stops being readable once it is edited on disk, which is how the next version is made.
        const bytes=await f.arrayBuffer()
        let blob=new Blob([bytes],{type:f.type})
        if(kind==='page') {
          originals.set(file,blob)
          blob=new Blob([guarded(bytes,offline)],{type:'text/html;charset=utf-8'})
        }
        if(kind==='file') {
          const mime=['pdf','audio','video'].includes(preview.view)?preview.mime:
            ['csv','code'].includes(preview.view)?'text/plain':'application/octet-stream'
          blob=new Blob([bytes],{type:mime})
        }
        files.set(file,URL.createObjectURL(blob))
        return item
      }))
    }
  }
}
