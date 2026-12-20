// Drafts. The window keeps its own copy, which a reload leaves alone. When it closes they go to the shared copy,
// where the next window to open picks them up. So two open windows never see or lose each other's writing.
const DRAFT='studio-draft-'
const reach=(where,fn)=>{try {return fn(window[where])} catch {return undefined}}
const own=fn=>reach('sessionStorage',fn),shared=fn=>reach('localStorage',fn)
const ownDrafts=()=>own(s=>Object.keys(s).filter(k=>k.startsWith(DRAFT)).map(k=>[k,s.getItem(k)]))||[]
const WINDOW='@'+(own(s=>{const id=s.getItem('studio-window')||Math.random().toString(36).slice(2);s.setItem('studio-window',id);return id})||'one')
const takeBack=()=>shared(s=>Object.keys(s).filter(k=>k.startsWith(DRAFT)&&k.endsWith(WINDOW)).forEach(k=>s.removeItem(k)))

export function createDrafts(demo,failure,on) {
  // What is typed and not saved yet. The browser keeps it, so a reload loses nothing. The demo keeps it until a reload.
  const held=new Map()
  takeBack()
  const drafts={
    get(key) {
      const name=DRAFT+key
      let found=held.get(key)
      if(!found&&!demo()) {
        found=own(s=>s.getItem(name))
        if(!found) {
          // One left by a closed window. The others stay for the next time.
          const left=shared(s=>Object.keys(s).filter(k=>k.startsWith(name+'@')).sort()[0])
          found=left&&shared(s=>s.getItem(left))
          if(found&&own(s=>{s.setItem(name,found);return true})) shared(s=>s.removeItem(left))
        }
      }
      try {return JSON.parse(found)??undefined} catch {return undefined}
    },
    set(key,value) {
      const text=JSON.stringify(value),name=DRAFT+key
      if(held.get(key)===text) return
      held.set(key,text)
      if(demo()||own(s=>{s.setItem(name,text);return true})) return
      own(s=>s.removeItem(name)) // an older copy must not come back in place of this
      failure({user:true,message:'The browser has no room to keep a copy of this. Save it before you reload or close the page.'})
    },
    delete(key) {held.delete(key);if(!demo()) own(s=>s.removeItem(DRAFT+key))},
    // Saved: forget it, unless more was typed while it was saving.
    saved(key,sent) {if(JSON.stringify(drafts.get(key))===sent) drafts.delete(key)},
    clear:()=>held.clear(),
  }
  on(window,'pagehide',()=>{for(const [name,text] of ownDrafts()) shared(s=>s.setItem(name+WINDOW,text))})
  on(window,'pageshow',e=>{if(e.persisted) takeBack()})
  return drafts
}
