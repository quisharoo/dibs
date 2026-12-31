import { createHash } from 'node:crypto';

/**
 * The one stylesheet every hub page shares. It is served inline and allowed
 * by its hash, so pages carry no style attributes and load nothing else.
 */
export const style = `:root{
  color-scheme:light dark;
  --band:#f7f6f4;--page:#fff;--panel:#f6f6f5;--ink:#1f1f1f;--muted:#646464;--line:#e7e5e2;--edge:#8e8b86;
  --green:#1a7836;--dot:#3fa66b;--wait:#d4a72c;--urgent:#935100;--idle:#d4d4d4;--pill:#dcf5dc;--pill-ink:#1a5e2a;--red:#cf222e;--bad:#fff0f0;--focus:#0969da;
  --gutter:clamp(16px,5vw,20px);--inset:16px;--group:24px;--section:32px;
  --gap:12px;--tight:8px;--dot-size:10px;--target:44px;--control:48px;
  --rule:1px solid var(--line);--outline:1px solid var(--edge);
  --radius:8px;--panel-radius:12px
}
@media (prefers-color-scheme:dark){:root{
  --band:#1b1b1b;--page:#121212;--panel:#1c1c1c;--ink:#ededed;--muted:#a1a1a1;--line:#333;--edge:#787878;
  --green:#227b35;--dot:#3fb950;--wait:#d29922;--urgent:#ffc36a;--idle:#555;--pill:#1d3a24;--pill-ink:#7ee2a0;--red:#ff7b72;--bad:#2d1617;--focus:#58a6ff
}}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--page);color:var(--ink);font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-wrap:anywhere}
.skip{position:absolute;inset:auto auto auto var(--gutter);transform:translateY(-150%);background:var(--page);padding:var(--gap);z-index:2}
.skip:focus{top:var(--tight);transform:none}
.band{background:var(--band);border-bottom:var(--rule)}
.band>div,main{max-width:34rem;margin:0 auto;padding-inline:max(var(--gutter),env(safe-area-inset-left)) max(var(--gutter),env(safe-area-inset-right))}
.band>div{min-height:56px;display:flex;flex-wrap:wrap;align-items:center;gap:var(--tight)}
.brand{font-weight:650;color:var(--ink);text-decoration:none}
a.brand,.back,.band nav a{min-height:var(--target);display:inline-flex;align-items:center}
.band nav{margin-left:auto;display:flex;flex-wrap:wrap;gap:4px}
.band nav a{color:var(--muted);text-decoration:none;padding:0 var(--tight);border-radius:var(--radius)}
.band nav a[aria-current]{color:var(--ink);font-weight:600;background:var(--page);box-shadow:inset 0 0 0 1px var(--line)}
main{padding-block:var(--inset) 48px}
a{color:var(--ink)}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
p{margin:0 0 var(--gap)}
.back{color:var(--muted);text-decoration:none;font-size:15px}
.over{color:var(--muted);font-size:15px;margin:var(--tight) 0 4px}
h1{font-size:28px;line-height:1.2;letter-spacing:-.01em;margin:0 0 var(--tight);font-weight:700}
h2{font-size:15px;font-weight:600;color:var(--muted);margin:var(--section) 0 var(--tight);display:flex;align-items:center;gap:var(--tight)}
.meta{color:var(--muted);margin:0}
.lede{color:var(--muted)}
.pill{display:inline-block;font-size:13px;font-weight:500;line-height:1;padding:4px 8px;border:1px solid transparent;border-radius:4px;background:var(--pill);color:var(--pill-ink);white-space:nowrap}
.pill.gray{background:var(--panel);color:var(--muted);border-color:var(--line)}
code{font:.88em ui-monospace,"SF Mono",Menlo,monospace}
.nowrap{white-space:nowrap}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}

.card,.code,.notice{border:var(--rule);border-radius:var(--panel-radius);padding:var(--inset);margin-top:var(--group)}
.code,.notice,.ask{background:var(--panel)}
.code p{margin:0;font-size:15px;color:var(--muted)}
.code .label{font-weight:600;color:var(--ink);margin-bottom:var(--gap)}
.cells{display:flex;align-items:center;gap:3px;margin:0 0 var(--gap)}
.cells span{flex:1 1 0;max-width:40px;aspect-ratio:3/4;display:grid;place-items:center;background:var(--page);border:var(--rule);border-radius:6px;font:600 clamp(17px,5.4vw,26px) ui-monospace,"SF Mono",Menlo,monospace}
.cells i{flex:none;width:12px;text-align:center;color:var(--muted);font-style:normal}
.warn{font-size:15px;margin:var(--gap) 0 0}
.notice.bad{background:var(--bad);border-color:var(--red)}
.notice p,.card>p:last-child{margin-bottom:0}
.card+.card{margin-top:var(--gap)}
.card h2{margin:0 0 var(--tight);font-size:19px;color:var(--ink);font-weight:650}
.card ol,ol.steps{margin:0;padding-left:var(--group)}
ol.steps{margin:var(--inset) 0}
ol.steps li+li,.card ol li+li{margin-top:var(--gap)}
details.card{padding-block:0}
details.card[open]{padding-bottom:var(--inset)}
details.card>summary{display:flex;align-items:center;gap:var(--gap);margin-inline:calc(-1 * var(--inset));padding:var(--inset);border-radius:var(--panel-radius)}
details.card>summary h2{margin:0;flex:1}
details.card>summary::after{content:"+";color:var(--muted);font-size:24px;line-height:1}
details.card[open]>summary::after{content:"\\2212"}
.ask{white-space:pre-wrap;border:var(--rule);border-radius:var(--radius);padding:var(--gap)}
#invite{font-size:15px}
p[role=status]{font-size:15px;color:var(--muted);margin:0}
button+p[role=status]:not(:empty){margin-top:var(--tight)}
.card p[role=status]+p{margin-top:var(--gap)}

.rows{list-style:none;padding:0;margin:0;border-top:var(--rule)}
.meta+.rows{margin-top:var(--gap)}
form>.rows:first-child{margin-top:var(--group)}
.rows>li,.rows>p,details.row{border-bottom:var(--rule)}
.rows>li,.rows>p,details.row>summary{padding-block:var(--inset)}
.rows>li{display:flex;gap:var(--gap);align-items:flex-start}
.rows>li.empty{color:var(--muted);display:block}
.dot{flex:none;width:var(--dot-size);height:var(--dot-size);border-radius:50%;background:var(--dot);margin-top:.5em}
.dot.wait{background:var(--wait)}
.dot.idle{background:var(--idle)}
.grow{flex:1 1 auto;min-width:0}
.grow>p{margin:0}
.grow code{display:inline-block;max-width:100%}
.title{font-weight:650;text-decoration:none}
.side{display:flex;flex-wrap:wrap;align-items:center;gap:var(--tight);flex:none}
.side form{display:contents}
@media (max-width:479px){
  .rows>li:has(>.side){display:grid;grid-template-columns:auto minmax(0,1fr)}
  .side{grid-column:2}
}
summary{cursor:pointer;min-height:var(--target)}
details.card>summary,details.row>summary{list-style:none}
details.card>summary::-webkit-details-marker,details.row>summary::-webkit-details-marker{display:none}
details.row>summary{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px var(--gap)}
.row .t{font-weight:650;display:flex;flex-wrap:wrap;align-items:center;gap:var(--tight)}
.row .t:has(.dot){gap:var(--gap)}
.row .t .dot{margin-top:0}
.row .s{color:var(--muted);font-size:15px;grid-column:1}
.row .t:has(.dot)+.s{padding-left:calc(var(--dot-size) + var(--gap))}
.row .n,.row .more{grid-row:1/span 2;grid-column:2;align-self:center;color:var(--muted);padding-inline:4px}
.row .n{font-size:15px;display:flex;align-items:center;gap:var(--gap)}
.row .n::after{content:"";width:8px;height:8px;border-right:2px solid var(--muted);border-bottom:2px solid var(--muted);transform:translateY(-3px) rotate(45deg);transition:transform .15s}
details.row[open] .n::after{transform:translateY(2px) rotate(-135deg)}
.row .more{font-size:20px;letter-spacing:2px}
.row .body,.boxes{padding:0 0 var(--inset)}
.boxes{margin:0;list-style:none}
.boxes label,.confirm{display:flex;align-items:center;gap:var(--gap);min-height:var(--target);cursor:pointer}
input[type=checkbox]{width:20px;height:20px;margin:0;accent-color:var(--green);flex:none}
.confirm{font-size:15px}
.presets{display:grid;gap:var(--tight);margin-top:var(--gap)}
.presets+.note{margin-bottom:var(--gap)}
.presets[hidden]{display:none}
.presets button{padding-inline:var(--tight)}
.presets button[aria-pressed=true]{border-color:var(--green);box-shadow:inset 0 0 0 1px var(--green)}
.note{font-size:15px;color:var(--muted);margin:var(--tight) 0 0}

.body .meta+.meta{margin-top:var(--tight)}
.actions{display:flex;flex-direction:column;gap:var(--tight);margin-top:var(--group)}
label.field{display:block;font-weight:600;margin:var(--group) 0 var(--tight)}
button,.btn,.field input,.field textarea{font:inherit;color:var(--ink);background:var(--panel);border:var(--outline);border-radius:var(--radius);min-height:var(--control);padding:var(--tight) var(--gap)}
.field input,.field textarea{display:block;width:100%;margin-top:var(--tight);background:var(--page)}
button,.btn{font-weight:600;padding-inline:var(--inset);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;text-align:center;text-decoration:none;max-width:100%}
button[hidden]{display:none}
button,.btn,summary,.option,[data-inbox] a{touch-action:manipulation}
button:active,a.btn:active,summary:active,.option:active{box-shadow:inset 0 0 0 2px currentColor;filter:brightness(.91)}
[aria-busy=true]{cursor:progress}
button[aria-busy=true],.btn[aria-busy=true]{background:var(--panel);color:var(--muted);border:var(--outline)}
.feedback:not([hidden]){position:sticky;z-index:1;bottom:max(var(--gap),env(safe-area-inset-bottom));display:flex;align-items:center;gap:var(--tight);max-width:min(32rem,100% - 2 * var(--gutter));margin:var(--gap) auto;padding:var(--tight) var(--gap);border:var(--rule);border-radius:var(--panel-radius);background:var(--pill);color:var(--pill-ink);box-shadow:0 2px 12px #0002}
.feedback.bad{background:var(--bad);border-color:var(--red);color:var(--ink)}
.feedback p[role=status]{flex:1;min-width:0;color:inherit;max-height:30vh;overflow:auto}
.feedback button{color:inherit;background:transparent;border-color:transparent;text-decoration:underline}
.go{background:var(--green);color:#fff;border-color:transparent}
.textbtn{background:none;border-color:transparent;color:var(--red);font-weight:500}
.small{min-height:var(--target);padding-inline:var(--gap);font-size:15px}
.block,.card>button{width:100%}
.facts{list-style:none;padding:0;margin:var(--group) 0 0;font-size:14px;color:var(--muted)}
.facts li{display:flex;gap:var(--tight)}
.facts li+li{margin-top:4px}
.facts li::before{content:"\\2022"}
.done{display:flex;flex-direction:column;align-items:flex-start;gap:var(--gap)}
.check{width:48px;height:48px;border-radius:50%;background:var(--dot);display:grid;place-items:center}
.check::after{content:"";width:12px;height:22px;border-right:3px solid #fff;border-bottom:3px solid #fff;transform:translate(0,-3px) rotate(45deg)}
dl.kv{display:grid;grid-template-columns:max-content 1fr;gap:4px var(--inset);margin:0 0 var(--gap);font-size:15px}
dl.kv dt{color:var(--muted)}
dl.kv dd{margin:0;min-width:0}
.heading{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--gap);margin-bottom:var(--gap)}
.heading h1{margin:0}
.heading a{flex:none}
p.receipt{background:var(--pill);color:var(--pill-ink);padding:var(--gap) var(--inset);border-radius:var(--radius);margin-bottom:var(--inset)}
.jump,.group{display:flex;align-items:center;gap:0 var(--inset);flex-wrap:wrap;border-bottom:var(--rule)}
.jump a,.group a{display:inline-flex;align-items:center;min-height:var(--target);font-size:15px;text-underline-offset:3px}
.jump a{color:var(--pill-ink);font-weight:600}
.heading:has(+.jump){margin-bottom:0}
.jump:has(+.receipt),.jump:has(+.notice){margin-bottom:var(--gap)}
.queue{scroll-margin:var(--inset)}
.group{justify-content:space-between;min-height:var(--target);margin-top:var(--group)}
.heading+.queue .group,.jump+.queue .group{margin-top:var(--tight)}
.group h2{color:var(--ink);font-size:19px;margin:0}
.group a{color:var(--muted)}
.requests{list-style:none;padding:0;margin:0}
.request{scroll-margin:var(--inset)}
.request .t{grid-column:1;grid-row:2}
.request .s{grid-row:1}
.request .impact{grid-column:1;grid-row:3;color:var(--muted);font-size:15px}
.request:has(.impact) .n{grid-row:1/span 3}
main>.requests .request .s{color:var(--urgent);font-weight:600}
.request[open] .t{font-size:19px}
.request[open] .s{color:var(--pill-ink)}
.request[open]>summary{padding-bottom:var(--tight)}
.request .body p{margin-bottom:var(--gap)}
.request .body>p:first-child{margin:0}
.request .body>.note{margin-block:var(--tight) var(--gap)}
.request .body{padding-bottom:var(--gap)}
.request .n,.progress .n,.attention .n{gap:0}
.evidence,.reply{color:var(--muted);font-size:15px}
.evidence summary,.reply summary{padding-block:11px}
.reply{margin-top:4px}
.reply form{font-size:17px;color:var(--ink)}
.reply .field{margin-top:0}
.choices{margin-top:var(--inset)}
.choices:has(fieldset:invalid) .go{background:var(--panel);color:var(--muted);border-color:var(--edge)}
.body:has(.reply[open]) .choices{display:none}
.reply:not([open]) .close-reply,.reply[open] .open-reply{display:none}
.choices fieldset{margin:0 0 var(--gap);padding:0;min-width:0;border:0}
.option{display:flex;align-items:flex-start;gap:var(--gap);padding:var(--gap);border:var(--rule);border-radius:var(--panel-radius);cursor:pointer}
.option+.option{margin-top:var(--tight)}
.option:hover{border-color:var(--edge)}
.option:has(:checked){background:var(--panel);border-color:var(--green);box-shadow:inset 0 0 0 1px var(--green)}
.option input{flex:none;width:20px;height:20px;margin:3px 0 0;accent-color:var(--green)}
.outcome{display:block;color:var(--muted);font-size:15px;margin-top:4px}
.option .pill{vertical-align:middle}
.attention .t:not(:has(+.s)){grid-row:1/span 2}
.attention .rows>li:last-child{border-bottom:0}
details.progress>summary{padding-block:var(--gap)}
.progress .s{grid-row:1/span 2}
.progress .rows>li{padding-block:var(--tight)}
@media (hover:hover){
  button:hover,.btn:hover{border-color:var(--ink)}
  .go:hover{filter:brightness(.92);border-color:transparent}
  .textbtn:hover{border-color:currentColor}
  a:not(.btn):hover,summary:hover .t,.progress>summary:hover .s,.reply summary:hover,.evidence summary:hover,summary:hover h2{text-decoration:underline}
}
@media (min-width:720px){
  :root{--gutter:32px}
  body{background:var(--band)}
  .band{border-bottom:0}
  .band>div{border-inline:1px solid transparent}
  main{background:var(--page);border:var(--rule);border-radius:var(--panel-radius);padding-block:var(--gutter);margin-block:var(--inset) 48px}
  .actions{flex-direction:row-reverse;flex-wrap:wrap;gap:var(--gap)}
  .actions .block{width:auto}
  .presets{grid-template-columns:repeat(3,1fr)}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}`;
export const managePath = '/admin?view=manage';
export const styleHash = createHash('sha256').update(style).digest('base64');

/**
 * Escapes text for an element or a double-quoted attribute.
 *
 * @param {string} value
 */
export function html(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * The shared page. Owner pages name `nav`; public and signed-out pages leave
 * it out, so they link nowhere else on the hub.
 *
 * @param {{title:string,body:string,nav?:{current:'admin'|'manage',member?:boolean,harbour?:string},script?:string}} page
 */
export function layout({ title, body, nav, script }) {
  const link = (
    /** @type {string} */ href,
    /** @type {string} */ text,
    /** @type {boolean} */ current
  ) => `<a href="${href}"${current ? ' aria-current="page"' : ''}>${text}</a>`;
  const header = nav
    ? `<a class="brand" href="/admin">Dibs</a><nav aria-label="Main">${link('/admin', 'Inbox', nav.current === 'admin')}${nav.member ? '' : link(managePath, 'Manage', nav.current === 'manage')}${nav.harbour ? link(html(nav.harbour), 'Harbour', false) : ''}</nav>`
    : '<span class="brand">Dibs</span>';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>${html(title)} · Dibs</title><style>${style}</style>${nav ? '<a class="skip" href="#content">Skip to content</a>' : ''}<header class="band"><div>${header}</div></header><main id="content" tabindex="-1">${body}</main>${script ? `<script>${script}</script>` : ''}`;
}

/**
 * The match code as large separate characters in three groups. Screen
 * readers and copy get the plain 12 characters.
 *
 * @param {string} code
 * @param {string} caption
 */
export function matchCode(code, caption) {
  const cells = [0, 4, 8]
    .map((start) =>
      [...code.slice(start, start + 4)]
        .map((c) => `<span>${html(c)}</span>`)
        .join('')
    )
    .join('<i>–</i>');
  return `<div class="code" role="group" aria-labelledby="code-label"><p class="label" id="code-label">Match code</p><div class="cells" aria-hidden="true">${cells}</div><span class="sr"><strong>${html(code)}</strong></span><p>${caption}</p></div>`;
}

/**
 * A readable UTC time, with the exact instant in the markup.
 *
 * @param {number} ms
 */
export function when(ms) {
  const at = new Date(ms);
  return `<time datetime="${at.toISOString()}">${at.toLocaleString('en-GB', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' })} UTC</time>`;
}

/**
 * @param {number} n
 * @param {string} one - The singular noun.
 */
export function count(n, one) {
  return n + ' ' + one + (n === 1 ? '' : 's');
}
