// Only Tailscale Serve connects to the private loopback listener. Pin its
// hostname and existing owner login. A missing identity always fails closed.
export function allowed(headers, route) {
  return Boolean(
    route.host &&
    route.login &&
    headers.host === route.host &&
    headers['tailscale-user-login'] === route.login &&
    (!headers.origin || headers.origin === 'https://' + route.host)
  );
}

export function visible(b) {
  if (b?.failing && b.lane !== 'done') return true;
  return b?.lane === 'working'
    ? !b.expired && b.lease > Date.now()
    : b?.lane === 'done' && b.closed > Date.now() - 86400000;
}

function card({
  id,
  lane,
  title,
  repo,
  who,
  asks,
  priority,
  type,
  created,
  started,
  closed,
  lease,
  expired,
  failing,
  problem,
  care,
  fault,
  fix,
  until
}) {
  return {
    id,
    lane,
    title,
    repo,
    who,
    asks: asks.map(({ id, headline }) => ({ id, headline })),
    priority,
    type,
    created,
    started,
    closed,
    lease,
    expired,
    failing,
    problem,
    care,
    fault: fault && { title: fault.title, what: fault.what, job: fault.job },
    fix,
    until
  };
}

/** Open requests are for the owner, the only person this feed admits. */
function ask({ id, title, kind, work, when, due, why, steps, done, options }) {
  return {
    id,
    title,
    kind,
    work,
    when,
    due,
    why,
    steps,
    done,
    options: options.map(({ label, outcome, recommended }) => ({
      label,
      outcome,
      recommended
    }))
  };
}

export function privateEvent(name, data) {
  if (name === 'snapshot')
    return {
      ...data,
      beads: data.beads.filter(visible).map(card),
      requests: data.requests.map(ask)
    };
  if (name === 'requests') return data.map(ask);
  if (name === 'delta') {
    const gone = [...data.gone],
      changed = [];
    for (const b of data.changed) {
      if (visible(b)) changed.push(card(b));
      else gone.push(b.id);
    }
    return { ...data, changed, gone };
  }
  return data;
}
