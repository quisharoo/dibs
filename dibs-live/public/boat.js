// Only the selected task reads its existing notes and PR.
import { crew, leadText, nextFor, problemsOf } from './problems.js';

export const isLive = (b, now = Date.now()) =>
  b.lane === 'working' && !b.expired && b.lease > now;
// A failure someone is fixing stays a life ring, so it never shows twice.
export const isFailing = (b) => !!b.failing && b.lane !== 'done';
export const needsYou = (b) => b.lane !== 'done' && b.asks.length > 0;
/** One task on its own, in the words the failures list uses. */
const alone = (b) => problemsOf([b])[0];

/** The first thing to do about a request, in one line. */
export const nextStep = (r) =>
  r.options.length
    ? 'Choose: ' + r.options.map((o) => o.label).join(' or ')
    : r.steps[0]
      ? 'Next: ' + r.steps[0]
      : 'Read it and answer in Dibs.';

// Text from a task, with only its https addresses made into links.
function linked(text) {
  return text
    .split(/(https:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)])/)
    .map((part, i) => {
      if (!(i % 2)) return part;
      const a = document.createElement('a');
      a.href = a.textContent = part;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      return a;
    });
}

// Failures share the one life ring and closures are stars. The rest are boats.
const isBoat = (b) => b.lane !== 'done' && !isFailing(b);
export function requestRow(r, open) {
  const row = document.createElement('button'),
    step = document.createElement('small');
  row.type = 'button';
  row.textContent = r.title;
  const time = [r.due, r.when].filter(Boolean).join(' · ');
  if (time) {
    const when = document.createElement('small');
    when.className = 'when';
    when.textContent = time;
    row.append(when);
  }
  step.className = 'step';
  step.textContent = nextStep(r);
  row.append(step);
  row.onclick = open;
  return row;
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
    message = '',
    shown = null;
  const card = {
    get selected() {
      return selected;
    },
    needsLayout: true,
    layout,
    open,
    close,
    refresh,
    showRequest
  };
  find('.leave').onclick = () => close(true);
  find('.closed').onclick = () => showLog('closed');
  find('.claimed').onclick = () => showLog('claimed');
  find('.ring').onclick = () => showLog('failing');
  find('.more').onclick = () => showLog('requests');
  find('.how').onclick = () =>
    showRequest(world.beads.get(selected)?.asks[0]?.id);
  log.addEventListener('close', () => (shown = null));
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
          ? 'Failing'
          : crew(b.who)) +
        ' · ' +
        b.id
    );
    add('h3', b.title);
    if (isFailing(b)) add('p', nextFor(alone(b), health()));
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
  const health = () => ({ fresh, checks: world.link.checks });
  const answerAt = (id) =>
    world.ownerPage?.startsWith('https://')
      ? world.ownerPage + '#' + encodeURIComponent(id)
      : null;
  /** What the dialog shows, so that it can be drawn again when that changes. */
  function show(key, draw) {
    shown = { key, draw, was: key() };
  }
  function present() {
    entries.scrollTop = 0;
    if (!log.open) log.showModal();
  }
  function listRequests() {
    const { requests } = world;
    show(() => JSON.stringify(world.requests), listRequests);
    find('#log-title').textContent = 'Needs you';
    entries.replaceChildren(
      ...requests.map((r) =>
        requestRow(r, () => {
          showRequest(r.id, true);
          entries.querySelector('.back').focus();
        })
      )
    );
    if (!requests.length) {
      const none = document.createElement('p');
      none.className = 'lead';
      none.textContent = 'Nothing needs you.';
      entries.append(none);
    }
    present();
  }
  /** Everything needed to act on one request, and the link that answers it. */
  function showRequest(id, listed = false) {
    const r = world.requests.find((x) => x.id === id);
    if (selected) close(false);
    show(
      () => JSON.stringify(world.requests.find((x) => x.id === id)),
      () => showRequest(id, listed)
    );
    find('#log-title').textContent =
      r?.kind === 'task' ? 'Task for you' : 'Decision for you';
    const page = document.createElement('article');
    const add = (tag, content, parent = page) => {
      const el = document.createElement(tag);
      el.append(...[content].flat());
      parent.append(el);
      return el;
    };
    if (listed) {
      const back = add('button', 'All requests');
      back.className = 'back';
      back.onclick = () => {
        listRequests();
        (
          entries.querySelector('button') ?? log.querySelector('button')
        ).focus();
      };
    }
    entries.replaceChildren(page);
    if (!r) {
      add('p', 'This request is answered or withdrawn.');
      return present();
    }
    const time = [r.due, r.when].filter(Boolean).join(' · ');
    if (time) add('small', linked(time)).className = 'when';
    add('h3', r.title);
    if (r.why) add('p', linked(r.why));
    if (r.steps.length) {
      add('h4', 'Steps');
      const list = add('ol', []);
      for (const s of r.steps) add('li', linked(s), list);
    }
    if (r.options.length) {
      add('h4', 'Choices');
      const list = add('ul', []);
      for (const o of r.options) {
        const item = add('li', [], list);
        add('b', o.label + (o.recommended ? ' (recommended)' : ''), item);
        if (o.outcome) item.append(' ', ...linked(o.outcome));
      }
    }
    if (r.done) {
      add('h4', 'Done when');
      add('p', linked(r.done));
    }
    if (!r.kind) add('p', 'The steps are in Dibs.');
    if (r.work) {
      add('h4', 'Waiting on this');
      add('p', r.work);
    }
    const href = answerAt(id);
    if (href) {
      const a = add(
        'a',
        r.kind === 'task' ? 'Mark done in Dibs ↗' : 'Answer in Dibs ↗'
      );
      a.className = 'answer';
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    } else add('p', 'Answer it on the Dibs owner page.');
    present();
  }
  const failures = () => [...world.beads.values()].filter(isFailing);
  // Redraw on any change to what these pages say, including the checks stopping.
  const told = (problems) =>
    JSON.stringify([
      leadText(problems, health()),
      problems.map((p) => [
        p.title,
        p.what,
        nextFor(p, health()),
        p.tasks.map((b) => [b.id, b.title])
      ])
    ]);
  function text(tag, content, className = '') {
    const el = document.createElement(tag);
    el.textContent = content;
    el.className = className;
    return el;
  }
  function listProblems() {
    show(() => told(problemsOf(failures())), listProblems);
    const problems = problemsOf(failures());
    find('#log-title').textContent =
      'Failing now' + (problems.length ? ' · ' + problems.length : '');
    entries.replaceChildren(
      text('p', leadText(problems, health()), 'lead'),
      ...problems.map((p) => {
        const row = text('button', p.title);
        row.append(
          text('small', p.what, 'what'),
          text('small', nextFor(p, health()), 'after')
        );
        row.onclick = () => {
          if (p.tasks.length > 1) {
            showProblem(p.key);
            entries.querySelector('.back').focus();
            return;
          }
          log.close();
          open(p.tasks[0].id);
        };
        return row;
      })
    );
    present();
  }
  /** One problem that several tasks report, with a way into each of them. */
  function showProblem(key) {
    const current = () => problemsOf(failures()).filter((p) => p.key === key);
    show(
      () => told(current()),
      () => showProblem(key)
    );
    const [p] = current();
    find('#log-title').textContent = 'Failing now';
    const back = text('button', 'All failures', 'back');
    back.onclick = () => {
      listProblems();
      (entries.querySelector('button') ?? log.querySelector('button')).focus();
    };
    const page = document.createElement('article');
    page.append(back);
    entries.replaceChildren(page);
    if (!p) page.append(text('p', 'This is no longer failing.'));
    else {
      page.append(
        text('h3', p.title),
        text('p', p.what),
        text('p', nextFor(p, health())),
        text(
          'h4',
          `Reported by ${p.tasks.length} task${p.tasks.length > 1 ? 's' : ''}`
        )
      );
      entries.append(
        ...p.tasks.map((b) => {
          const row = text('button', b.title);
          const one = alone(b);
          row.append(
            text('small', one.what, 'what'),
            text('small', nextFor(one, health()), 'after')
          );
          row.onclick = () => {
            log.close();
            open(b.id);
          };
          return row;
        })
      );
    }
    present();
  }
  /** Follow a change made elsewhere while the dialog is open. */
  function follow() {
    if (!shown || !log.open || shown.key() === shown.was) return;
    const controls = () => [...entries.querySelectorAll('button, a')];
    const at = controls().indexOf(document.activeElement);
    const top = entries.scrollTop;
    shown.draw();
    entries.scrollTop = top;
    if (at >= 0)
      (
        controls()[at] ??
        controls().at(-1) ??
        log.querySelector('button')
      ).focus({
        preventScroll: true
      });
  }
  function showLog(kind) {
    if (selected) close(false);
    shown = null;
    if (kind === 'requests') return listRequests();
    if (kind === 'failing') return listProblems();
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
      ]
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
    present();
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
      points.filter((p) => isBoat(p.item)).map((p) => p.item.id)
    );
    for (const [id, b] of buttons)
      if (!ids.has(id)) {
        b.remove();
        buttons.delete(id);
      }
    for (const { item, x, y, r } of points) {
      const done = item.lane === 'done';
      if (isBoat(item)) {
        const b = buttons.get(item.id) || button(item.id);
        b.setAttribute(
          'aria-label',
          (needsYou(item) ? 'Needs you: ' : 'Inspect ') + item.title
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
    const b =
      buttons.get(selected) ||
      find(panel.classList.contains('failing') ? '.ring' : '.closed');
    clear();
    selected = null;
    panel.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    panel.hidden = true;
    root.classList.remove('focused');
    card.needsLayout = true;
    card.draw();
    if (restore) b?.focus({ preventScroll: true });
  }

  function offerAnswer(ask) {
    const href = ask && answerAt(ask.id);
    gate.hidden = !href;
    if (href) gate.href = href;
    find('.how').hidden = !(ask && world.requests.some((r) => r.id === ask.id));
  }

  function renderFailure(bead) {
    const { reason, error, link, linkLabel } = detail?.failure || {};
    const loading = !!request && !detail;
    panel.setAttribute('aria-busy', String(!!request));
    panel.classList.add('failing');
    panel.classList.toggle('initial', loading);
    note.classList.toggle('loading', loading);
    find('.crew').textContent = 'Failing · ' + bead.repo;
    const problem = alone(bead);
    find('#boat-title').textContent = problem.title;
    pull.hidden = true;
    for (const section of ['.checks', '.files']) find(section).hidden = true;
    const lines = loading
      ? ['Loading details']
      : [
          message,
          bead.fault && problem.what,
          // The plain line already says all of a job's or a PR's reason.
          bead.fault && /^(workflow|pr):/.test(problem.key) ? '' : reason,
          error,
          'Task: ' + bead.title
        ];
    note.textContent = [...new Set(lines.filter(Boolean))].join('\n');
    note.hidden = !note.textContent;
    step.hidden = false;
    const next = nextFor(problem, health());
    find('.next b').textContent = 'Next:';
    find('.next span').textContent = next.slice('Next: '.length);
    const ask = fresh && bead.asks[0];
    offerAnswer(ask);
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
    offerAnswer(ask);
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
    follow();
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
