// Only the selected task reads its existing notes and PR.
const CARE = {
  you: () => 'Needs your answer',
  agent: (who) => crew(who) + ' is on it',
  waiting: () => 'Worked on, waiting for the result',
  nobody: () => 'No agent on it yet'
};
export const isLive = (b, now = Date.now()) =>
  b.lane === 'working' && !b.expired && b.lease > now;
// A failure someone is fixing stays a life ring, so it never shows twice.
export const isFailing = (b) => !!b.failing && b.lane !== 'done';
export const needsYou = (b) => b.lane !== 'done' && b.asks.length > 0;
const care = (b) => (CARE[b.care] ?? CARE.nobody)(b.who);

export function crew(who) {
  const [host, agent] = (who || '').split('/');
  const name =
    { codex: 'Codex', claude: 'Claude', dispatch: 'Dispatch' }[agent] || agent;
  return [name, host].filter(Boolean).join(' · ') || 'Claimed in Dibs';
}

function ago(when) {
  const s = Math.max(0, Math.floor((Date.now() - when) / 1000));
  return s < 10
    ? 'just now'
    : (s < 60
        ? s + 's'
        : s < 3600
          ? Math.floor(s / 60) + 'm'
          : s < 86400
            ? Math.floor(s / 3600) + 'h'
            : Math.floor(s / 86400) + 'd') + ' ago';
}

// Measure only when a response changes the content. The final height stays
// automatic so wrapping, rotation and the sheet's scroll limit still work.
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
function reveal(box, change, ...incoming) {
  if (reduced.matches || document.hidden || !box.getClientRects().length)
    return change();
  const from = box.getBoundingClientRect().height;
  const before = incoming.map((el) =>
    el.hidden || !el.isConnected ? null : el.textContent
  );
  box.getAnimations().forEach((a) => a.cancel());
  change();
  const to = box.getBoundingClientRect().height;
  if (Math.abs(to - from) > 1)
    box.animate(
      [
        { height: from + 'px', overflow: 'clip' },
        { height: to + 'px', overflow: 'clip' }
      ],
      { duration: 340, easing: 'cubic-bezier(.25,.75,.3,1)' }
    );
  incoming.forEach((el, i) => {
    if (el.hidden || el.textContent === before[i]) return;
    el.animate([{ opacity: before[i] === null ? 0 : 0.25 }, { opacity: 1 }], {
      duration: 260,
      delay: 55,
      fill: 'backwards',
      easing: 'ease-out'
    });
  });
}

export function boatCard(root, world) {
  const find = (s) => root.querySelector(s);
  const panel = find('.boat-card'),
    fleet = find('.fleet'),
    shade = find('.shade');
  const pull = find('.pull'),
    gate = find('.gate'),
    note = find('.excerpt'),
    step = find('.next'),
    source = find('.source');
  const buttons = new Map(),
    log = find('.log'),
    entries = find('.entries');
  let selected = null,
    holder,
    lane,
    request,
    detail,
    lastRead = 0,
    fresh = false,
    message = '';
  const card = {
    get selected() {
      return selected;
    },
    needsLayout: true,
    layout,
    open,
    close,
    refresh
  };
  find('.leave').onclick = () => close(true);
  find('.closed').onclick = () => showLog('closed');
  find('.claimed').onclick = () => showLog('claimed');
  find('.clock').onclick = () => showLog('failing');
  log.querySelector('button').onclick = () => log.close();
  log.onclick = (ev) => {
    if (ev.target === log) log.close();
  };
  const requested = new URLSearchParams(location.search).get('bead');
  if (requested) {
    const off = world.on('status', () => {
      if (
        !world.link.ok ||
        !world.link.at ||
        Date.now() - world.link.at >= 30000
      )
        return;
      off();
      fullTask(requested);
    });
  }
  async function fullTask(id) {
    const b = world.beads.get(id);
    find('#log-title').textContent = 'Task';
    const page = document.createElement('article');
    function add(tag, text, parent = page) {
      const el = document.createElement(tag);
      el.textContent = text;
      parent.append(el);
      return el;
    }
    entries.replaceChildren(page);
    log.showModal();
    log.addEventListener(
      'close',
      () => history.replaceState(null, '', location.pathname),
      { once: true }
    );
    if (!b) {
      add('p', 'This task is no longer in Harbour.');
      return;
    }
    add(
      'small',
      (b.lane === 'done'
        ? 'Closed ' + ago(b.closed)
        : isFailing(b)
          ? care(b)
          : crew(b.who)) +
        ' · ' +
        b.id
    );
    add('h3', b.title);
    const reading = add('p', 'Loading task');
    reading.className = 'loading';
    reading.setAttribute('role', 'status');
    const copy = document.createElement('div');
    try {
      const response = await fetch('/bead/' + encodeURIComponent(id));
      if (!response.ok) throw Error();
      const task = await response.json();
      for (const [label, text] of [
        ['Outcome', task.close_reason],
        ['Latest worker note', task.latestNote],
        ['Task', task.description]
      ]) {
        if (text) {
          add('h4', label, copy);
          add('p', text, copy);
        }
      }
      const link = add('a', 'See in Harbour', copy);
      link.href = '#';
      link.onclick = (ev) => {
        ev.preventDefault();
        log.close();
        open(id);
      };
    } catch {
      add('p', 'The task details are unavailable.', copy);
    }
    if (log.open && page.isConnected)
      reveal(entries, () => reading.replaceWith(copy), copy);
  }
  function showLog(kind) {
    if (selected) close(false);
    const now = Date.now();
    const [title, keep, when, note] = {
      closed: [
        'Closed in the last 24 hours',
        (b) => b.lane === 'done' && b.closed > now - 86400000,
        (b) => b.closed,
        (b) => ago(b.closed)
      ],
      claimed: [
        'Claimed work',
        (b) => isLive(b, now) && !isFailing(b),
        (b) => b.started,
        (b) => (needsYou(b) ? 'Needs your answer · ' : '') + crew(b.who)
      ],
      failing: ['Failing now', isFailing, (b) => b.created, care]
    }[kind];
    const items = [...world.beads.values()].filter(keep);
    items.sort((a, b) => needsYou(b) - needsYou(a) || when(b) - when(a));
    find('#log-title').textContent = title;
    entries.replaceChildren(
      ...items.map((b) => {
        const row = document.createElement('button'),
          meta = document.createElement('small');
        row.textContent = b.title;
        meta.textContent = b.repo + ' · ' + note(b);
        row.append(meta);
        row.onclick = () => {
          log.close();
          open(b.id);
        };
        return row;
      })
    );
    entries.scrollTop = 0;
    log.showModal();
  }

  function button(id) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-haspopup', 'dialog');
    b.onclick = () => (selected === id ? close() : open(id));
    b.onpointerenter = (ev) => {
      if (!selected && ev.pointerType === 'mouse')
        card.inspect(world.beads.get(id));
    };
    b.onpointerleave = () => card.inspect(null);
    b.onfocus = () => {
      if (!selected && b.matches(':focus-visible'))
        card.inspect(world.beads.get(id));
    };
    b.onblur = () => card.inspect(null);
    fleet.append(b);
    buttons.set(id, b);
    return b;
  }

  function layout(points, w, h) {
    card.needsLayout = false;
    const ids = new Set(
      points.filter((p) => p.item.lane !== 'done').map((p) => p.item.id)
    );
    for (const [id, b] of buttons)
      if (!ids.has(id)) {
        b.remove();
        buttons.delete(id);
      }
    for (const { item, x, y, r } of points) {
      const done = item.lane === 'done';
      if (!done) {
        const b = buttons.get(item.id) || button(item.id);
        b.setAttribute(
          'aria-label',
          (isFailing(item)
            ? 'Failing: '
            : needsYou(item)
              ? 'Needs you: '
              : 'Inspect ') + item.title
        );
        b.setAttribute('aria-expanded', String(item.id === selected));
        Object.assign(b.style, {
          left: x + 'px',
          top: y + 'px',
          width: 2 * r + 'px',
          height: 2 * r + 'px'
        });
      }
      if (item.id !== selected) continue;
      panel.classList.toggle('star', done);
      shade.style.setProperty('--x', x + 'px');
      shade.style.setProperty('--y', y + 'px');
      shade.style.setProperty('--r', r + 'px');
      const width = panel.offsetWidth,
        left = Math.max(12, Math.min(w - width - 12, x - width / 2));
      const base = done ? y + 22 : Math.max(110, y - 1.28 * r - 19);
      panel.style.left = left + 'px';
      panel.style.top = done ? base + 'px' : 'auto';
      panel.style.bottom = done ? 'auto' : h - base + 'px';
      panel.style.setProperty('--room', (done ? h - base : base) - 15 + 'px');
      panel.style.setProperty(
        '--arrow',
        Math.max(22, Math.min(width - 22, x - left)) + 'px'
      );
    }
  }

  function open(id) {
    if (!world.beads.has(id)) return;
    if (selected) close();
    card.inspect(null);
    selected = id;
    panel.hidden = false;
    root.classList.add('focused');
    find('.open-task').href = '/?bead=' + encodeURIComponent(id);
    card.needsLayout = true;
    card.draw();
    refresh(fresh);
    find('.boat-body').scrollTop = 0;
    find('.leave').focus({ preventScroll: true });
  }
  function clear() {
    request?.abort();
    request = detail = holder = null;
    lastRead = 0;
    message = '';
  }
  function close(restore = panel.contains(document.activeElement)) {
    if (!selected) return;
    const b = buttons.get(selected) || find('.closed');
    clear();
    selected = null;
    panel.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    panel.hidden = true;
    root.classList.remove('focused');
    card.needsLayout = true;
    card.draw();
    if (restore) b?.focus({ preventScroll: true });
  }

  function renderFailure(bead) {
    const { reason, error, link, linkLabel } = detail?.failure || {};
    const loading = !!request && !detail;
    panel.setAttribute('aria-busy', String(!!request));
    panel.classList.add('failing');
    panel.classList.toggle('initial', loading);
    note.classList.toggle('loading', loading);
    find('.crew').textContent = 'Failing · ' + bead.repo;
    find('#boat-title').textContent = bead.title;
    pull.hidden = true;
    for (const section of ['.checks', '.files']) find(section).hidden = true;
    const lines = loading ? ['Loading details'] : [message, reason, error];
    note.textContent = lines.filter(Boolean).join('\n');
    note.hidden = !note.textContent;
    step.hidden = false;
    find('.next b').textContent = care(bead);
    const ask = fresh && bead.asks[0];
    find('.next span').textContent = ask?.headline || '';
    gate.hidden = !(ask && world.ownerPage?.startsWith('https://'));
    if (!gate.hidden)
      gate.href = world.ownerPage + '#' + encodeURIComponent(ask.id);
    source.hidden = !link;
    if (link) {
      source.href = link;
      source.textContent = linkLabel + ' ↗';
    }
    find('.ages').textContent = 'Reported ' + ago(bead.created);
    find('.ages').hidden = false;
  }

  function render(bead) {
    if (isFailing(bead)) return renderFailure(bead);
    panel.classList.remove('failing');
    source.hidden = true;
    const done = bead.lane === 'done';
    const loading = !!request && !detail;
    panel.setAttribute('aria-busy', String(!!request));
    panel.classList.toggle('initial', loading);
    note.classList.toggle('loading', loading);
    find('.crew').textContent = done ? 'Closed · ' + bead.repo : crew(bead.who);
    find('#boat-title').textContent = bead.title;
    const ask = !done && fresh && bead.asks[0];
    gate.hidden = !(ask && world.ownerPage?.startsWith('https://'));
    if (!gate.hidden)
      gate.href = world.ownerPage + '#' + encodeURIComponent(ask.id);
    const { pr, update, unavailable, claimedAt } = detail || {};
    pull.hidden = !pr;
    for (const section of ['checks', 'files']) {
      const link = find('.' + section);
      link.hidden = !pr;
      if (pr) link.href = pr.url + '/' + section;
      else link.removeAttribute('href');
    }
    if (pr) {
      pull.href = pr.url;
      pull.dataset.tone = pr.tone;
      pull.textContent = 'PR #' + pr.number + ' · ' + pr.label + ' ↗';
    }
    const lines = [];
    if (loading) lines.push('Loading details');
    else if (message) lines.push(message);
    if (done && detail?.outcome) lines.push(detail.outcome);
    else if (update?.text) lines.push(update.text);
    else if (pr?.summary) lines.push('From the PR · ' + pr.summary);
    if (unavailable) lines.push('GitHub status unavailable.');
    if (!done && detail && !pr && !update && !unavailable)
      lines.push('No update recorded since this claim.');
    note.hidden = !lines.length;
    note.textContent = lines.join(' ');
    step.hidden = done || (!detail && !ask);
    const planned = detail?.source !== 'Needs you' && detail?.next;
    find('.next b').textContent = ask
      ? 'Needs you'
      : planned
        ? detail.source
        : 'Up next';
    find('.next span').textContent =
      ask?.headline || planned || 'No next step recorded.';
    const ages = [];
    if (done) ages.push('Closed ' + ago(bead.closed));
    if (claimedAt) ages.push('Claimed ' + ago(claimedAt));
    if (update?.at) ages.push('Note ' + ago(update.at));
    if (pr?.at) ages.push('PR updated ' + ago(pr.at));
    find('.ages').textContent = ages.join(' · ');
    find('.ages').hidden = !ages.length;
  }

  async function read(id) {
    lastRead = Date.now();
    const controller = (request = new AbortController());
    const previous = detail;
    try {
      const response = await fetch('/progress/' + encodeURIComponent(id), {
        signal: controller.signal
      });
      if (!response.ok) throw Error();
      const data = await response.json();
      if (data.who !== holder) throw Error();
      if (controller.signal.aborted) return;
      detail = data;
      message = '';
    } catch {
      if (controller.signal.aborted) return;
      message = previous
        ? 'Couldn’t refresh. Showing the last update.'
        : 'Task updates unavailable. Retrying shortly.';
    }
    request = null;
    const box = find('.details');
    const incoming = previous ? [pull, note, step] : [box];
    reveal(
      box,
      () => refresh(fresh),
      ...incoming,
      find('.checks'),
      find('.files'),
      source
    );
  }

  function refresh(live) {
    fresh = live;
    if (!selected) return;
    const b = world.beads.get(selected);
    if (
      !b ||
      !(b.lane === 'done'
        ? b.closed > Date.now() - 86400000
        : isFailing(b) || isLive(b))
    )
      return close();
    if (!fresh || b.who !== holder || b.lane !== lane) clear();
    lane = b.lane;
    holder = b.who;
    if (!fresh) message = 'Dibs is offline. Showing the last known status.';
    else if (
      !document.hidden &&
      !request &&
      Date.now() - lastRead >= 30000 &&
      !(lane === 'done' && detail && !detail.unavailable)
    ) {
      read(selected);
    }
    render(b);
  }
  document.addEventListener('visibilitychange', () => refresh(fresh));
  return card;
}
