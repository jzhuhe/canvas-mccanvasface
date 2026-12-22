import * as core from '../core.js'
import {appendFiles} from '../media.js'
import {el,box,button,field,valid,thumbnail,row,primary,compact} from '../ui.js'

export function createAddScreen({app,screens,store,drafts,url,home,failure,sheet,closeAll,run,act,render}) {
  function finish(id) {
    screens.clear()
    app.view.reveal=id
    if(app.map) {closeAll();render()}
    else home()
  }
  function addVersion(make,done) {
    return run(async()=>{
      const args=make()
      if(store.team&&args.items.some(i=>i.kind==='page'&&i.file)) {
        const items=await store.team.reviewFiles(sheet,args.items)
        if(!items) return
        args.items=items
      }
      const result=await act('version.add',args,done)
      if(result) finish(result.made)
    })
  }
  function edit(v,files,pasted) {
    closeAll()
    const {body,d}=sheet(v?'Branch from '+v.label:'Add a new starting version','editor',()=>changed(),true)
    const key=app.board.id+'/edit/'+(v?.id||'new'),draft=drafts.get(key)
    const name=field('Title',draft?.title),summary=field('Summary',draft?.summary,true)
    name.input.placeholder='Give it a name, or leave this empty'
    const list=box('stack')
    const fresh=()=>v?core.copyItems(v):[]
    const items=draft?.items||fresh()
    const plain=list=>JSON.stringify(list.map(({id,...item})=>item)),untouched=plain(fresh())
    const changed=()=>!!(name.input.value||summary.input.value||plain(items)!==untouched)
    const keep=()=>changed()?drafts.set(key,{title:name.input.value,summary:summary.input.value,items}):drafts.delete(key)
    d.addEventListener('input',keep)
    let loading=0
    const save=primary('Save version',()=>{
      if(items.some(i=>i.kind==='link'&&!valid(i.url))) return failure({user:true,message:'Use a link starting with http:// or https://.'})
      let sent
      addVersion(()=>{
        sent=JSON.stringify(drafts.get(key))
        return {title:name.input.value,summary:summary.input.value,parents:v?[v.id]:[],items}
      },()=>drafts.saved(key,sent))
    })
    function draw() {
      list.replaceChildren()
      for(const item of items) {
        const part=field('Part name',item.part,false,value=>item.part=value)
        const section=box('part-editor',part.wrap)
        if(['link','text'].includes(item.kind)) {
          const text=item.kind==='text',key=text?'text':'url'
          const f=field(text?'Text':'Link',item[key],text,value=>{
            item[key]=value
            item.from=null
            delete item.file
          })
          if(!text) f.input.type='url'
          section.append(f.wrap)
        } else if(store.team&&item.file&&!item.from) section.append(compact(item.name))
        else section.append(thumbnail(item,url,items),compact(item.name||item.kind))
        if(store.team&&item.kind==='page'&&!item.from) {
          for(const file of item.include||[]) section.append(compact(file.name))
          section.append(button('Add files for this page',()=>pick(null,item)))
        }
        section.append(row(button('Replace',()=>pick(item)),button('Remove',()=>{
          items.splice(items.indexOf(item),1);draw()
        })))
        list.append(section)
      }
      keep()
    }
    async function upload(input,old,page) {
      if(!input?.length) return
      loading++
      save.disabled=true
      save.textContent='Adding files…'
      try {
        let added=await store.addFiles(app.board.id,input)
        if(page) {
          page.include??=[]
          page.include.push(...added.map(({file,name})=>({file,name})))
          draw()
          return
        }
        if(store.team&&added.some(i=>i.kind==='page')) {
          const companions=added.filter(i=>i.kind!=='page').map(({file,name})=>({file,name}))
          added=added.filter(i=>i.kind==='page')
          for(const entry of added) entry.include=companions.slice()
        }
        if(old&&items.includes(old)) items.splice(items.indexOf(old),1,{...added[0],part:old.part})
        else appendFiles(items,added)
        draw()
      } catch(e) {failure(e)}
      finally {if(!--loading) {save.disabled=false;save.textContent='Save version'}}
    }
    function pick(old,page) {
      const picker=Object.assign(el('input'),{type:'file',multiple:!old})
      picker.onchange=()=>upload(picker.files,old,page)
      picker.click()
    }
    function add(kind,value='') {
      items.push({kind,part:kind==='link'?'Link':'Text',id:core.newId('i'),[kind==='link'?'url':'text']:value})
      draw()
      list.lastChild.querySelector('textarea,input[type=url]').focus()
    }
    if(draft) {
      const kept=row(el('span','grow','This is what you had not saved last time.'),button('Start fresh',()=>{
        items.splice(0,items.length,...fresh())
        name.input.value=summary.input.value=''
        kept.remove()
        draw()
        name.input.focus()
      }))
      body.append(kept)
    }
    body.append(name.wrap,summary.wrap,list,compact(store.team?.demoServer?'Web pages, pictures, video, sound, PDFs, CSV, code and text up to 10 MB each.':'Web pages, pictures, video, sound, PDFs, spreadsheets, code and text. Any other file up to 100 MB is kept as a download.'),row(button('Add files',()=>pick()),button('Add text',()=>add('text')),!store.team?.demoServer&&button('Add link',()=>add('link'))))
    d.append(el('footer','',save))
    d.ondragover=e=>e.preventDefault()
    d.ondrop=e=>{e.preventDefault();e.stopPropagation();upload(Array.from(e.dataTransfer.files))}
    d.onpaste=e=>{if(e.clipboardData.files.length){e.preventDefault();upload(Array.from(e.clipboardData.files))}}
    draw()
    if(files) upload(files)
    if(pasted&&!files?.length) add(!store.team?.demoServer&&valid(pasted)?'link':'text',pasted)
  }
  return {finish,addVersion,edit}
}
