import { append, combineItems, makeEvent, replay } from './core.js';

// All artwork and copy below belong to the fictional sample. No external resources.
const files = {};
const cup = `
  <ellipse cx="0" cy="78" rx="137" ry="18" fill="currentColor"/>
  <path d="M80 -27 C168 -61 147 39 75 33" fill="none" stroke="#fff8de" stroke-width="18"/>
  <path d="M-98 -42 Q-95 72 0 76 Q96 72 98 -42Z" fill="#fff8de"/>
  <ellipse cy="-42" rx="98" ry="27" fill="#fff8de"/>
  <ellipse cy="-40" rx="86" ry="20" fill="#401d15"/>
  <path d="M-55 -40 Q12 -61 57 -39 Q0 -51 -55 -40" fill="#db9862"/>
  <path d="M-86 -17 Q-66 40 -19 59 Q-77 47 -86 -17" fill="#eeb384"/>`;

function landscape(sky, hill, field, edge, sunX) {
  return `<rect width="800" height="400" fill="${sky}"/>
    <circle cx="${sunX}" cy="147" r="91" fill="#ff602e"/>
    <path d="M0 227 Q180 96 356 205 T800 162 V400H0Z" fill="${hill}"/>
    <path d="M0 247 Q352 358 800 164 V400H0Z" fill="${field}"/>
    <path d="M0 295 Q245 203 800 357 V400H0Z" fill="${edge}"/>
    <g fill="${edge}">
      ${[27,54,713,748,773].map((x,k)=>`<ellipse cx="${x}" cy="177" rx="11" ry="${51+k*7}"/>`).join('')}
    </g>
    <text x="400" y="134" text-anchor="middle" font-family="Georgia,serif" letter-spacing="-7" font-size="120" fill="${edge}">Daybreak</text>
    <g transform="translate(400 275) scale(.85)" color="${edge}">${cup}</g>`;
}

function poster(bg, ink, tile, flip = false) {
  return `<rect width="800" height="400" fill="${bg}"/>
    <g transform="translate(${flip ? 425 : 45} 0)" fill="${ink}" font-family="Arial,sans-serif" font-size="154" font-weight="900" letter-spacing="-11">
      <text y="169">Day</text><text y="297" font-size="128">break</text>
      <text y="350" font-size="30" letter-spacing="1">Coffee bar</text>
    </g>
    <g transform="translate(${flip ? 199 : 597} 206)">
      <path fill="${tile}" d="M-167 163V-1a167 167 0 0 1 334 0v164Z"/>
      <g color="${ink}" transform="translate(0 40) rotate(-8)">${cup}</g>
      <path d="M-50 -51 q-25 -17 0 -40 t0 -40 M0 -51 q-25 -17 0 -40 t0 -40 M50 -51 q-25 -17 0 -40 t0 -40"
        fill="none" stroke="#fff8de" stroke-width="8" stroke-linecap="round"/>
    </g>`;
}

function moka(bg, ink, spot) {
  return `<rect width="800" height="400" fill="${bg}"/>
    <circle cx="400" cy="204" r="166" fill="${spot}"/>
    <g transform="translate(400 204) rotate(12)" fill="${ink}">
      <path d="M-100 -89H80L53 21H-56L-80 -56Z M-57 30H53L78 116H-81Z M-78 -96L0 -119L78 -96Z"/>
      <rect x="-14" y="-135" width="28" height="18" rx="6"/>
      <path d="M74 -81H121L113 4" stroke="${ink}" stroke-width="20" fill="none"/>
      <path fill="${bg}" d="M-45 -81H-10V14H-33Z M-35 39H-10V107H-49Z"/>
    </g>
    <g fill="${ink}" font-family="Georgia,serif" font-size="73" font-style="italic">
      <text x="41" y="93">Day</text><text x="591" y="352">break</text>
    </g>`;
}

// Only called with literals in this module. The linked menu works inside a sandbox.
function page(art, line, color, layout) {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Daybreak Coffee Bar</title>
    <style>
      *{box-sizing:border-box}
      body{margin:0;color:${color};background:#fffaf1;font:17px/1.5 ${layout === 'split' ? 'Arial,sans-serif' : 'Georgia,serif'}}
      nav,section,summary,li{display:flex;align-items:center;justify-content:space-between;gap:12px}
      nav{min-height:60px;padding:0 5%;border-bottom:1px solid}
      a{color:inherit;padding:10px 0}
      main{max-width:1400px;margin:auto}
      section{flex-direction:${layout === 'split' ? 'row' : 'column'};text-align:${layout === 'split' ? 'left' : 'center'}}
      svg{display:block;width:100%;min-width:0;flex:1}
      article{padding:4%;max-width:${layout === 'split' ? '40%' : '640px'}}
      h1{font-size:clamp(30px,4.3vw,68px);font-weight:500;line-height:1.04;margin:0;text-wrap:balance}
      p{margin-bottom:0}
      details{border-top:1px solid;margin:0 5%}
      summary{font-size:24px;cursor:pointer;padding:16px 0}
      summary:after{content:'+'}details[open] summary:after{content:'−'}
      ul{padding:0}
      li{padding:12px 0;border-top:1px dotted}
      @media(max-width:680px){section{display:block}article{max-width:100%;padding:28px 5%}}
    </style>
    <nav><b>Daybreak Coffee Bar</b><a href="#menu">Our menu</a></nav>
    <main><section>${art}<article><h1>${line}</h1><p>18 Orchard Lane<br>Every day from 7 am to 4 pm</p></article></section>
    <details id="menu" open><summary>At the bar</summary><ul>
      <li>Espresso <span>$3</span></li><li>Flat white <span>$4</span></li>
      <li>Filter of the day <span>$4</span></li><li>Almond bun <span>$5</span></li>
    </ul></details></main></html>`;
}

function design(id, title, summary, drawing, line, copy, layout = 'wide') {
  function asset(part, kind, name, type, data) {
    const file = id + '/' + name;
    files[file] = 'data:' + type + ';charset=utf-8,' + encodeURIComponent(data);
    return { id: id + '-' + kind, part, kind, file, name, type };
  }
  const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400" role="img" aria-label="Daybreak Coffee Bar">${drawing}</svg>`;
  const html = page(art, line, layout === 'split' ? '#321b19' : '#13382f', layout);
  return { title, summary, items: [
    asset('Cover', 'image', 'daybreak.svg', 'image/svg+xml', art),
    asset('Home', 'page', 'index.html', 'text/html', html),
    { id: id + '-text', kind: 'text', part: 'Welcome', text: `## ${line}\n\n${copy}\n\n**18 Orchard Lane**\nOpen every day from 7 am to 4 pm.` },
  ] };
}

let events = [];
function add(op, args) {
  const index = events.length;
  const at = new Date(Date.UTC(2026, 11, 15, 14, index * 7)).toISOString();
  const event = makeEvent(op, args, { at, by: 'Sample' });
  events = append(events, { ...event, id: 'event-' + index });
}
function version(id, parents, ...args) {
  const data = design(id, ...args);
  if (id === 'v2c') data.items.push({
    id: 'v2c-link', part: 'Coffee guide', kind: 'link', url: 'https://example.com/brewing', name: 'How we brew',
  });
  add('version.add', { id, parents, ...data });
}
const status = (id, status) => add('version.status', { id, status });
const note = (id, text) => add('note.add', { id, text, noteId: id + '-note' });

add('board.create', { id: 'coffee', title: 'Coffee bar website' });
version('v1a', [], 'Morning hills', 'A sunrise over the hills behind the coffee bar.',
  landscape('#ffde9a','#eaa54c','#869348','#163e30',584),
  'Coffee at first light', 'We grind the first beans at seven. Pull up a chair by the window.');
version('v1b', [], 'Corner poster', 'A shop window poster with bold type and a steaming cup.',
  poster('#ff6841','#421e1a','#9e3022'),
  'Coffee on the corner', 'We grind the first beans at seven. Take a cup to go or stay for a bun.', 'split');
version('v1c', [], 'Moka pot', 'A single pot on a blue background.',
  moka('#989cff','#142250','#ffe9b5'),
  'One pot at a time', 'Our house blend tastes of roasted hazelnuts and dark chocolate.');
status('v1a', 'picked');
note('v1a', 'Keep the hills. They remind me of the view from the back room.');
add('review.set', { id: 'v1b', on: true });
status('v1c', 'dropped');

version('v2a', ['v1a'], 'Orchard sunrise', 'The sun moves left and the sign is easier to read against the sky.',
  landscape('#ffeab9','#e9a568','#c66332','#52251b',135),
  'Mornings on Orchard Lane', 'Follow the smell of warm almond buns. We bake the first tray at seven.');
version('v2b', ['v1a'], 'Blue skies', 'Cooler colours with an earlier sunrise.',
  landscape('#b9e5ef','#79b8bf','#247f88','#11334b',427),
  'Meet by the window', 'The long table looks out over the orchard. Bring the paper.');
version('v2c', ['v1b'], 'Window seat', 'Move the cup to the left and put opening hours beside it.',
  poster('#ffbd61','#472012','#e65327',true),
  'Stay for a second cup', 'We grind the first beans at seven. The window seat is yours until four.', 'split');
status('v2a','picked');
status('v2b','dropped');
status('v2c','picked');
note('v2c', 'Best layout so far. The opening hours need to stay beside the picture.');

version('v3a', ['v2a'], 'First pour', 'A lighter sky and a shorter welcome.',
  landscape('#f5efcd','#c3bf71','#67904e','#163c2c',650),
  'The first pour is at seven', 'Our filter changes every Tuesday. See what’s on today.');
const choices = [['Cover','v2a'],['Home','v2c'],['Welcome','v2a']].map(([part, versionId]) => {
  const itemId = replay(events).versions.find(v => v.id === versionId).items.find(i => i.part === part).id;
  return { part, picks: [{ versionId, itemId }] };
});
add('version.add', {
  id: 'v3b', parents: ['v2a','v2c'], title: 'Orchard Lane',
  summary: 'The sunrise cover and welcome from 2A with the split home page from 2C.',
  items: combineItems(replay(events), choices).map((item, i) => ({ ...item, id: 'v3b-' + i })),
});
version('v3c', ['v2c'], 'After lunch', 'A cooler poster for the afternoon crowd.',
  poster('#bfccff','#10244e','#354f99'),
  'An afternoon off', 'Take the sunny seat and order a flat white. We close at four.', 'split');
add('review.set', { id: 'v3a', on: true });
add('main.set', { id: 'v3b' });
note('v3b', 'Can we try the hills and opening hours together on one page?');
add('review.set', { id: 'v3c', itemIds: ['v3c-image'], on: true });

version('v4a', ['v3b'], 'Sunrise split', 'Hours beside the hills, with a menu directly underneath.',
  landscape('#ffc5a5','#df875f','#925343','#461e2b',240),
  'Meet on Orchard Lane', 'Come by for a flat white and a warm almond bun.', 'split');
version('v4b', ['v3c'], 'Late shift', 'A dark poster with a cream sign.',
  poster('#182f49','#fff1cb','#d95530',true),
  'One more before four', 'A last batch of almond buns comes out at three.', 'split');

const branch = [
  design('branch-a', 'Spring mornings', 'A new landscape with a clear spring sky.',
    landscape('#d2efef','#92c9a1','#509a74','#133f36',169),
    'Early spring on Orchard Lane', 'The blossom is out. Take your coffee into the courtyard.'),
  design('branch-b', 'House blend', 'A red moka pot and a short tasting note.',
    moka('#ffbfa6','#761e1b','#ffdd64'),
    'Our house blend', 'Try a double espresso for notes of cherry and dark chocolate.', 'split'),
];
const blend = design('blend', 'Coffee at dawn', 'The hills share the page with the opening hours.',
  landscape('#ffddbb','#d9ab68','#578060','#15352e',519),
  'Start the day on Orchard Lane', 'The coffee is ready at seven. Find a sunny seat by the window.', 'split');

export const sample = { events, files, branch, blend,
  guide: 'Select a card, then open it with another click or tap. Drop sets it aside. Refine uses your changes to make new versions. Export downloads the files.' };
