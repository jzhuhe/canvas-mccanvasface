import {compareCode} from '../media-view.js'
import {media} from '../media.js'
import * as core from '../core.js'
import {el,box,button,toggle,select,phone,thumbnail,row,title,primary,compact} from '../ui.js'

export function createCompareScreen({store,canEdit,app,screens,screen,combos,find,url,back,sheet}) {
  function groups(versions) {
    const rows=new Map()
    for(const v of versions) for(const item of v.items) {
      if(!rows.has(item.part)) rows.set(item.part,[])
      rows.get(item.part).push({v,item,pick:{versionId:v.id,itemId:item.id}})
    }
    return rows
  }
  let compareSide=0
  function compare(versions) {
    const top=box('pair selectors'),switcher=row(),work=box('scroll compare')
    work.addEventListener('play',event=>{
      for(const player of work.querySelectorAll('audio,video')) if(player!==event.target) player.pause()
    },true)
    const ids=versions.map(v=>v.id),picks=[]
    screen.append(el('header','',back(),title('Compare'),store.contact?.(),canEdit()&&primary('Combine these',()=>screens.together('combine',ids))),top,switcher,work)
    versions.forEach((v,k)=>{
      const selector=select(k?'Right version':'Left version',app.board.versions.map(x=>[x.id,x.label+' '+x.title]),v.id,id=>{
        if(id===ids[1-k]) ids[1-k]=ids[k]
        ids[k]=id
        compareSide=k
        screens.together('compare',ids)
      })
      const pick=canEdit()&&button((v.status==='picked'?'Unpick ':'Pick ')+v.label,()=>screens.setStatus([v.id],v.status==='picked'?'open':'picked'))
      top.append(box('row',selector,!phone()&&pick,store.team&&store.team.credit(v.by)))
      if(canEdit()) picks.push(pick)
    })
    for(const [part,entries] of groups(versions)) {
      const pair=box('pair'),codePairs=[]
      const sides=versions.map(v=>entries.filter(e=>e.v===v).map(e=>e.item))
      for(let k=0;k<2;k++) {
        const column=box('stack')
        if(!sides[k].length) column.append(compact('No matching part'))
        sides[k].forEach((item,n)=>{
          const other=sides[1-k][n]
          if([item,other].every(i=>i?.kind==='file'&&media(i).view==='code')) {
            codePairs[n]??=compareCode(sides.map(side=>side[n]),url)
            column.append(codePairs[n][k])
          } else if(item.kind==='text'&&other?.kind==='text') {
            const diff=box('diff')
            const plain=t=>String(t).replace(/^#{1,4} |\*\*|`/gm,'')
            for(const word of core.diffWords(plain(sides[0][n].text),plain(sides[1][n].text))) {
              if(word.type==='same') diff.append(word.text)
              else if(word.type===(k?'added':'removed')) diff.append(el(k?'ins':'del','',word.text))
            }
            column.append(diff)
          } else column.append(screens.content(item))
        })
        pair.append(column)
      }
      work.append(el('article','part',title(part),pair))
    }
    function show(side) {
      compareSide=side
      switcher.className='row switch'
      switcher.replaceChildren(...versions.map((v,k)=>toggle('Show '+v.label,k===side,()=>show(k))))
      if(canEdit()) switcher.append(picks[side])
      work.querySelectorAll('.pair').forEach(pair=>[...pair.children].forEach((node,k)=>{
        node.inert=k!==side
        node.style.visibility=k===side?'visible':'hidden'
      }))
      // The other side can be shorter. Never leave the screen empty.
      const top=work.getBoundingClientRect().top
      const end=node=>node?.lastElementChild?.getBoundingClientRect().bottom??-Infinity
      const here=[...work.querySelectorAll('.pair')].find(p=>Math.max(...[...p.children].map(end))>top+80)
      if(here&&end(here.children[side])<top+10) here.closest('.part').scrollIntoView()
    }
    if(phone()) show(compareSide)
    else switcher.remove()
  }
  function combine(versions) {
    const rows=groups(versions),choices=[]
    const chooser=box('scroll chooser'),preview=box('scroll result'),tabs=row()
    function switchTab(show) {
      chooser.hidden=show;preview.hidden=!show
      tabs.replaceChildren(toggle('Choose',!show,()=>switchTab(false)),toggle('Preview',show,()=>switchTab(true)))
    }
    if(phone()) switchTab(false)
    screen.append(el('header','',back(),title('Combine'),store.contact?.(),tabs),box('combine',chooser,preview))
    const parents=versions.map(v=>v.id)
    function update() {
      const pos=preview.scrollTop
      preview.replaceChildren(title('Preview'))
      for(const {part,picks} of choices) for(const p of picks) {
        const v=find(p.versionId),item=v.items.find(i=>i.id===p.itemId)
        preview.append(el('article','part',el('h3','',part+' from '+v.label),screens.content(item)))
      }
      preview.scrollTop=pos
    }
    const comboKey=app.board.id+'/'+parents.join('/')
    if(!combos.has(comboKey)) combos.set(comboKey,new Map())
    const chosen=combos.get(comboKey)
    for(const [part,entries] of rows) {
      const options=box('options')
      const choice={part,picks:[]}
      choices.push(choice)
      const buttons=[]
      function option(label,picks,thumb,name) {
        const n=buttons.length
        if(n===(chosen.get(part)||0)) choice.picks=picks
        const b=button('',()=>{
          choice.picks=picks
          chosen.set(part,n)
          buttons.forEach(btn=>btn.ariaPressed=String(btn===b))
          update()
        },'option',name)
        if(thumb) b.append(thumb)
        b.append(el('strong','',label))
        b.ariaPressed=String(n===(chosen.get(part)||0))
        buttons.push(b)
        options.append(b)
      }
      for(const v of versions) {
        const own=entries.filter(e=>e.v===v)
        if(own.length) option(v.label,own.map(e=>e.pick),thumbnail(own[0].item,url,v.items),part+' from '+v.label)
      }
      const texts=entries.every(e=>e.item.kind==='text')?entries:[]
      if(texts.length>1) {
        const label=texts.length===2?'Both':'All'
        option(label,texts.map(e=>e.pick),null,label+' '+part)
        buttons.at(-1).classList.add('wide')
      }
      chooser.append(el('article','part',title(part),options))
    }
    update()
    screen.append(el('footer','',primary('Save combined version',()=>screens.addVersion(()=>({parents,items:core.combineItems(app.board,choices),
      title:core.resultTitle(app.board,'Combined '+versions.map(v=>v.label).join(' and '))}))),
      button('Refine',()=>screens.ask(sheet('Refine together').body,versions,choices))))
  }
  return {compare,combine}
}
