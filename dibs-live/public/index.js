import { connect, world } from './world.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}) =>
  Object.assign(document.createElement(tag), props);
const names = await (await fetch('/views')).json();
let unmount;

async function show() {
  const name = names.includes(location.hash.slice(1))
    ? location.hash.slice(1)
    : names.at(-1);
  const view = (await import(`./views/${name}.js`)).default;
  unmount?.();
  $('view').replaceChildren();
  $('tip').hidden = true;
  for (const k of ['ground', 'ink', 'panel'])
    document.documentElement.style.setProperty(`--${k}`, view.theme[k]);
  unmount = view.mount($('view'), world);
  for (const b of $('views').children)
    b.setAttribute('aria-pressed', b.textContent === name);
}
$('views').append(
  ...names.map((n) =>
    el('button', {
      textContent: n,
      onclick: () => {
        location.hash = n;
      }
    })
  )
);
addEventListener('hashchange', show);

$('play').onclick = () =>
  world.replaying ? world.stopReplay() : world.startReplay();
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape') world.select(null);
  if (e.key === 'r') $('play').click();
  if (names[e.key - 1]) location.hash = names[e.key - 1];
});

const clock = (t) =>
  new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function status() {
  const { link, replaying } = world;
  $('time').className = link.ok ? '' : 'bad';
  $('time').textContent = !link.ok
    ? `Not updating: ${link.error}${link.at ? `. Last read ${clock(link.at)}` : ''}`
    : replaying
      ? `Replay ${clock(replaying.t)}${replaying.missed ? `, ${replaying.missed} live moves waiting` : ''}`
      : `Live ${clock(Date.now())}`;
  $('play').textContent = replaying ? 'Back to live' : 'Replay 24h';
}
function repos() {
  $('repos').className = world.filter ? 'on' : '';
  $('repos').replaceChildren(
    ...world.repos().map((r) => {
      const b = el('button', {
        textContent: r,
        onclick: () => world.setFilter(r)
      });
      b.style.setProperty('--c', world.colour(r));
      b.setAttribute('aria-pressed', world.filter === r);
      return b;
    })
  );
}
world.on('status', () => {
  status();
  repos();
});
setInterval(status, 500);

const lanes = {
  open: 'Open',
  working: 'Being worked on',
  you: 'Waiting on you',
  blocked: 'Blocked',
  deferred: 'Deferred',
  done: 'Done'
};
world.on('select', async (id) => {
  const card = $('card');
  const b = world.beads.get(id);
  card.hidden = !b;
  if (!b) return;
  card.style.setProperty('--c', world.colour(b.repo));
  const about = el('p', {
    className: 'about',
    textContent: 'Reading the task…'
  });
  const copy = el('button', { textContent: `Copy ${b.id}` });
  copy.onclick = () =>
    navigator.clipboard.writeText(b.id).then(() => {
      copy.textContent = 'Copied';
    });
  card.replaceChildren(
    el('div', {
      textContent: `${lanes[b.lane]}, P${b.priority} ${b.type}, ${b.repo}`
    }),
    el('h2', { textContent: b.title }),
    ...(b.who
      ? [
          el('p', {
            textContent: `${b.lane === 'done' ? 'Done by' : 'Held by'} ${b.who}${b.expired ? ' (claim expired)' : ''}`
          })
        ]
      : []),
    ...b.asks.map((a) =>
      el('p', { className: 'ask', textContent: a.headline })
    ),
    ...(b.asks.length && world.ownerPage
      ? [el('p')].map((p) => {
          p.append(
            el('a', {
              href: world.ownerPage,
              target: '_blank',
              rel: 'noreferrer',
              textContent: 'Answer in Dibs'
            })
          );
          return p;
        })
      : []),
    about,
    copy,
    el('button', { textContent: 'Close', onclick: () => world.select(null) })
  );
  try {
    const r = await fetch(`/bead/${id}`);
    const full = await r.json();
    if (!r.ok) throw new Error(full.error);
    if (world.selected === id) {
      about.textContent =
        full.close_reason || full.description || 'No description.';
      if (full.latestNote)
        about.before(
          el('p', { textContent: 'Latest worker note\n' + full.latestNote })
        );
    }
  } catch (err) {
    about.textContent = `Couldn't read the details: ${err.message}`;
  }
});

status();
await show();
const requested = new URLSearchParams(location.search).get('bead');
if (requested) {
  const off = world.on('reset', () => {
    off();
    if (world.beads.has(requested)) world.select(requested);
  });
}
connect();
