export const NAME = 'Canvas McCanvasFace'

// Takes out of a saved page the tags that would knock on another address before the app's rules are asked.
// Two words are changed wherever they stand, so no clever markup can hide them: "prerender" on its own gets an invisible mark
// in the middle (file names that hold it stay as they are), and the attribute that builds a shadow root waits for the guard below, which builds it instead.
function calm(html) {
  return String(html)
    .replace(/&#(?:x0*([0-9a-f]{2})(?![0-9a-f])|0*([0-9]{2,3})(?![0-9]));?/gi,(all,hex,dec)=>{
      const letter=String.fromCharCode(hex?parseInt(hex,16):+dec)
      return /[a-z]/i.test(letter)?letter:all
    })
    .replace(/(?<![\w.\/-])(pre)(render)(?![\w.\/-])/gi,'$1\u200c$2').replace(/shadowrootmode/gi,'data-studio-root').replace(/<script\b[^]*?<\/script\s*>|<(iframe|frame|embed|meta)\b[^>]*>/gi,(tag,name)=>{
    if(!name) return tag // a page's own code is left as it is
    if(/meta/i.test(name)) return /url\s*=\s*["']?\s*(https?:)?\/\//i.test(tag)?tag.replace(/http-equiv/i,'data-was'):tag
    return tag.replace(/\ssrc(\s*=\s*["']?\s*(https?:)?\/\/)/i,' data-src$1')
  })
}
// Runs inside a saved page before anything of its own. The rules sent with the page already stop pictures, requests,
// forms and redirects. Browsers let three things past those rules, so this stops them: calls (WebRTC), pages loaded
// ahead of time (prerender), and links, which would otherwise leave an error in place of the page.
function guard(calm) {
  const own='<script data-studio>('+guard+')('+calm+')</'+'script>'
  for(const name of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport']) delete window[name]
  // Frames written by the page get the same treatment before they start.
  const frame=f=>{
    const inner=f.getAttribute('srcdoc')
    if(inner!==null&&!inner.startsWith(own)) f.setAttribute('srcdoc',own+calm(inner))
    if(/^\s*javascript:/i.test(f.getAttribute('src'))) f.setAttribute('src','about:blank')
  }
  // Build the shadow roots the page wrote in its markup, once their frames are safe.
  const roots=node=>{
    if(document.readyState==='loading') return
    for(const t of node.querySelectorAll('template[data-studio-root]')) {
      const host=t.parentElement,mode=/^closed$/i.test(t.getAttribute('data-studio-root'))?'closed':'open'
      t.removeAttribute('data-studio-root')
      t.content.querySelectorAll('iframe').forEach(frame)
      try {const root=host.attachShadow({mode});t.remove();root.append(t.content);roots(root)} catch {}
    }
  }
  document.addEventListener('DOMContentLoaded',()=>roots(document))
  const watch=node=>new MutationObserver(()=>{node.querySelectorAll('iframe').forEach(frame);roots(node)})
    .observe(node,{childList:true,subtree:true,attributes:true,attributeFilter:['src','srcdoc']})
  watch(document)
  const change=(type,name,make)=>{
    const was=Object.getOwnPropertyDescriptor(type.prototype,name)
    if(was?.value) type.prototype[name]=make(was.value)
    else if(was?.set) Object.defineProperty(type.prototype,name,{...was,set:make(was.set)})
  }
  for(const type of [Element,ShadowRoot]) for(const name of ['innerHTML','outerHTML','insertAdjacentHTML','setHTMLUnsafe'])
    change(type,name,set=>function(...a) {
      const html=a.pop()
      a.push(html===null&&/^(inner|outer)/.test(name)?'':calm(html)) // clearing with null stays clearing
      return set.apply(this,a)
    })
  for(const name of ['write','writeln']) change(Document,name,set=>function(...a) {return set.call(this,calm(a.join('')))})
  const none=x=>typeof x==='string'?x.replace(/prerender/gi,'none'):x
  const rel=a=>{if(/^rel$/i.test(a?.name)&&/prerender/i.test(a.value)) a.value=none(a.value);return a}
  for(const [type,name] of [[Element,'setAttributeNode'],[Element,'setAttributeNodeNS'],[NamedNodeMap,'setNamedItem'],[NamedNodeMap,'setNamedItemNS']])
    change(type,name,set=>function(a) {return set.call(this,rel(a))})
  for(const [type,name] of [[Attr,'value'],[Node,'nodeValue'],[Node,'textContent']])
    change(type,name,set=>function(to) {return set.call(this,this instanceof Attr&&/^rel$/i.test(this.name)?none(String(to)):to)})
  change(HTMLLinkElement,'rel',set=>function(to) {return set.call(this,none(String(to)))})
  for(const [name,at] of [['setAttribute',0],['setAttributeNS',1]]) change(Element,name,set=>function(...a) {
    if(this instanceof HTMLLinkElement&&/^rel$/i.test(a[at])) a[at+1]=none(String(a[at+1]))
    return set.apply(this,a)
  })
  // Only the words of a link's rel, not class names.
  const rels=new WeakSet(),list=Object.getOwnPropertyDescriptor(HTMLLinkElement.prototype,'relList')
  if(list?.get) Object.defineProperty(HTMLLinkElement.prototype,'relList',{...list,get() {const all=list.get.call(this);rels.add(all);return all}})
  for(const name of ['add','replace','toggle','value']) change(DOMTokenList,name,set=>function(...a) {
    return set.apply(this,rels.has(this)?a.map(none):a)
  })
  change(Element,'attachShadow',make=>function(...a) {const root=make.apply(this,a);watch(root);return root})
  document.addEventListener('click',e=>{
    const a=e.composedPath().find(n=>n.href&&/^a(rea)?$/i.test(n.localName))
    const to=String(a?.href?.baseVal??a?.href??'')
    if(!/^https?:/i.test(to)||new URL(to).origin===new URL(location.href).origin) return
    e.preventDefault()
    parent.postMessage('studio-link','*')
  },true)
  const here=()=>parent.postMessage('studio-here','*')
  addEventListener('message',e=>{if(e.data==='studio-ask') here()})
  here()
}
// The bytes of a saved page in, the page the app shows out. The doctype stays first, so it is laid out as its maker meant.
export function guarded(bytes,rules='') {
  const [a,b]=new Uint8Array(bytes.buffer??bytes,bytes.byteOffset??0,Math.min(2,bytes.byteLength))
  const html=new TextDecoder(a===255&&b===254?'utf-16le':a===254&&b===255?'utf-16be':'utf-8').decode(bytes)
  const start=html.match(/^\s*(<!--[^]*?-->\s*)*<!doctype[^>]*>/i)?.[0]||''
  return start+rules+'<script data-studio>('+guard+')('+calm+')</script>'+calm(html.slice(start.length))
}
