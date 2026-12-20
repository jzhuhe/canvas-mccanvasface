import {el,box,button,date,primary,para,compact} from '../ui.js'

export function createHistoryScreen({app,store,base,go,home,failure,sheet,run,act,newView,encode}) {
  // opened: how much history there was when this view was opened. Anything after it came from somewhere else.
  function restore(to,opened) {
    if(store.team) return run(async()=>{
      const id=app.board.id
      const {names,confirm,revision}=await store.send('/api/boards/'+encode(id)+'/preview','POST',{to})
      if(app.board?.id!==id||app.path[3]!==to) return
      const {body,close}=sheet('Go back to this point?')
      body.append(para(names.length?'This hides later changes by '+names.join(', ')+'.':'No later changes will be hidden.'),
        primary('Go back',()=>run(async()=>{await act('restore',{to,revision,confirm});app.view=newView();home()})),
        button('Stay here',close))
    })
    const back=revision=>run(async()=>{
      await act('restore',{to,revision})
      app.view=newView()
      home()
    })
    if(app.current.historyLength===opened) return back(app.current.revision)
    const {d,body,close}=sheet('Newer work would be hidden')
    // Drawn again when more arrives, so nothing is hidden that was not listed.
    function draw() {
      const count=app.current.historyLength-opened,seen=app.current.revision
      const since=app.current.recent.slice(-count)
      body.replaceChildren(para('This board changed after you opened this view:'),...since.map(e=>para((e.by==='You'?'':e.by+', ')+e.text)),
        count>5?compact('and '+(count-5)+' more'):'',
        para('Going back hides this too. Nothing is deleted, and Undo brings it back.'),primary('Go back anyway',()=>back(seen)),button('Stay here',close))
    }
    app.confirming=draw
    d.addEventListener('close',()=>{app.confirming=null})
    draw()
  }
  async function historyPanel() {
    const {body}=sheet('History','panel')
    if(app.lost.length) body.append(box('note',para((app.lost.length===1?'1 change':app.lost.length+' changes')+' could not be read, so '+(app.lost.length===1?'it is':'they are')+' left out below:'),
      para(app.lost.slice(0,20).map(l=>'Line '+l.line+(Number.isNaN(Date.parse(l.at))?'':', '+date(l.at))).join('\n')),
      para('These are lines of events.jsonl in this board’s folder. The file was left as it is.')))
    let rows
    try {rows=(await store.history(app.board.id)).reverse()}
    catch(e) {failure(e);return}
    const more=button('Show earlier changes',show)
    function show() {
      more.remove()
      for(const ev of rows.splice(0,100)) {
        const item=button('',()=>go(base()+'/past/'+encode(ev.id)),'list-item')
        item.append(el('span','',ev.text),store.team?store.team.credit(ev.by,date(ev.at)+' · '):compact((ev.by==='You'?'':ev.by+', ')+date(ev.at)))
        body.append(item)
      }
      if(rows.length) body.append(more)
    }
    show()
  }
  return {historyPanel,restore}
}
