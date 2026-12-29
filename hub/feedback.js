// Static browser code. Each page permits only its own script by hash. Keep
// user input out of scripts, including the strings used to assemble them.
/* global document, window, HTMLButtonElement, HTMLFormElement, HTMLInputElement, HTMLElement, Element, DOMParser */
import { createHash } from 'node:crypto';

/**
 * Native submissions and scripted controls share a single pending action.
 * A submit button can carry the actual choice (including view-only access).
 * Disabling it during submit would silently drop that value from the POST.
 */
function controls() {
  /** @type {HTMLElement | undefined} */
  let active;
  const status = document.createElement('span');
  status.className = 'sr';
  status.setAttribute('role', 'status');
  document.body.append(status);
  let label = '';
  /**
   * @param {HTMLElement} button
   * @param {string} message
   */
  function start(button, message) {
    if (active) return false;
    active = button;
    label = button.textContent ?? '';
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-disabled', 'true');
    button.textContent = message;
    status.textContent = message;
    return true;
  }
  function finish() {
    if (!active) return;
    active.removeAttribute('aria-busy');
    active.removeAttribute('aria-disabled');
    active.textContent = label;
    active = undefined;
    status.textContent = '';
  }
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) finish();
  });
  document.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof Element)) return;
      const target = event.target.closest('button,a');
      if (!(target instanceof HTMLElement)) return;
      if (
        (active && target.matches('button,a.btn,[data-inbox] a')) ||
        target.getAttribute('aria-disabled') === 'true'
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (
        target.matches('a.btn[href^="/"]') &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey
      ) {
        start(target, 'Opening…');
      }
    },
    true
  );
  document.addEventListener('submit', (event) => {
    if (event.defaultPrevented) return;
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const button = event.submitter ?? form.querySelector('button');
    if (active) event.preventDefault();
    else if (button)
      start(
        button,
        button.dataset.pending || form.dataset.pending || 'Working…'
      );
  });

  /** @param {HTMLButtonElement} button */
  const boxes = (button) =>
    Array.from(button.form?.elements ?? []).filter(
      (box) =>
        box instanceof HTMLInputElement &&
        box.type === 'checkbox' &&
        box.name === button.dataset.field
    );
  /** Show which preset, if any, matches the ticked tools exactly. */
  function sync() {
    for (const button of document.querySelectorAll('button[data-preset]')) {
      if (!(button instanceof HTMLButtonElement)) continue;
      const tools = (button.dataset.preset ?? '').split(' ');
      const match = boxes(button).every(
        (box) =>
          box instanceof HTMLInputElement &&
          box.checked === tools.includes(box.value)
      );
      button.setAttribute('aria-pressed', String(match));
      button.parentElement?.removeAttribute('hidden');
    }
  }
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('button[data-preset]');
    if (!(button instanceof HTMLButtonElement)) return;
    const tools = (button.dataset.preset ?? '').split(' ');
    for (const box of boxes(button))
      if (box instanceof HTMLInputElement)
        box.checked = tools.includes(box.value);
    sync();
  });
  document.addEventListener('change', sync);
  window.addEventListener('pageshow', sync);
  return { start, finish };
}

/**
 * The POST acknowledges only committed work. A separate replaceable GET
 * reruns the server's one ordering and rendering path.
 *
 * @param {ReturnType<typeof controls>} action
 */
function inbox(action) {
  if (
    !window.fetch ||
    typeof window.AbortSignal?.timeout !== 'function' ||
    !window.SubmitEvent ||
    !('submitter' in window.SubmitEvent.prototype)
  )
    return;
  const panel = document.createElement('aside');
  panel.className = 'feedback';
  panel.hidden = true;
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'small';
  dismiss.textContent = 'Dismiss';
  const refreshLink = () => document.querySelector('[data-inbox] a');
  dismiss.addEventListener('click', () => {
    panel.hidden = true;
    const link = refreshLink();
    if (link instanceof HTMLElement) link.focus();
  });
  panel.append(message, dismiss);
  document.body.append(panel);
  /** @param {string} text */
  function notice(text, error = false) {
    panel.classList.toggle('bad', error);
    panel.hidden = false;
    message.textContent = text;
  }

  let revision = 0;
  /** @param {HTMLElement} container */
  const version = (container) =>
    container.querySelector('input[name=version]')?.getAttribute('value');
  /**
   * Match by id AND version. Never silently move a draft to a changed
   * question. Keep open replies, focus and scroll position across refresh.
   *
   * @param {HTMLElement} current
   * @param {Document} fresh
   */
  function reconcile(current, fresh) {
    const next = fresh.querySelector('main');
    if (
      !next?.querySelector('[data-inbox]') ||
      next.querySelector('[role=alert]')
    )
      throw Error();
    const focus = document.activeElement;
    const refreshing = focus === refreshLink();
    const anchor = Array.from(current.querySelectorAll('.request')).find(
      (row) => row.getBoundingClientRect().bottom > 0
    );
    const top = anchor?.getBoundingClientRect().top;
    const rows = Array.from(current.querySelectorAll('.requests>li[id]'));
    for (const row of rows) {
      if (!(row instanceof HTMLElement)) continue;
      const replacement = fresh.getElementById(row.id);
      if (replacement && version(row) === version(replacement)) continue;
      if (row.querySelector('textarea')?.value.trim()) throw Error('draft');
    }
    for (const row of rows) {
      if (!(row instanceof HTMLElement)) continue;
      const replacement = fresh.getElementById(row.id);
      if (!replacement || version(row) !== version(replacement)) continue;
      const request = row.querySelector('details');
      const updated = replacement.querySelector('details');
      if (!request || !updated) continue;
      if (updated.open && !focus?.closest('.request')) request.open = true;
      const summary = updated.querySelector('summary');
      if (summary)
        request
          .querySelector('summary')
          ?.replaceChildren(...Array.from(summary.childNodes));
      replacement.replaceWith(row);
    }
    for (const selector of [
      '.progress',
      '[data-connections]',
      '[data-reminders]'
    ]) {
      if (current.querySelector(selector)?.hasAttribute('open'))
        next.querySelector(selector)?.setAttribute('open', '');
    }
    current.replaceWith(next);
    if (
      focus instanceof HTMLElement &&
      focus.isConnected &&
      focus !== document.body
    )
      focus.focus({ preventScroll: true });
    else if (refreshing) {
      const link = refreshLink();
      if (link instanceof HTMLElement) link.focus({ preventScroll: true });
    }
    if (anchor?.isConnected && top !== undefined && window.scrollY > 0)
      window.scrollBy(0, anchor.getBoundingClientRect().top - top);
  }

  function stopRefresh() {
    ++revision;
    const link = refreshLink();
    if (!link) return;
    link.textContent = 'Refresh';
    link.removeAttribute('aria-disabled');
    link.removeAttribute('aria-busy');
  }

  async function refresh(saved = '') {
    const current = document.querySelector('main');
    const link = current?.querySelector('[data-inbox] a');
    if (!current || !link) return;
    const mine = ++revision;
    link.textContent = 'Updating…';
    link.setAttribute('aria-disabled', 'true');
    link.setAttribute('aria-busy', 'true');
    try {
      const reply = await fetch('/admin', {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
      });
      if (!reply.ok) throw Error();
      const page = new DOMParser().parseFromString(
        await reply.text(),
        'text/html'
      );
      if (mine !== revision) return;
      reconcile(current, page);
      if (!saved) notice('Inbox updated.');
    } catch (error) {
      if (mine !== revision) return;
      const note =
        error instanceof Error && error.message === 'draft'
          ? 'A request changed. Copy your draft before reloading.'
          : 'Inbox update failed. Refresh to check the latest requests.';
      notice([saved, note].filter(Boolean).join(' '), true);
    } finally {
      if (mine === revision) stopRefresh();
    }
  }

  document.addEventListener('click', (event) => {
    if (
      !(event.target instanceof Element) ||
      !event.target.matches('[data-inbox] a') ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    void refresh();
  });
  document.addEventListener(
    'submit',
    async (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
      const button = event.submitter ?? form.querySelector('button');
      if (!(button instanceof HTMLButtonElement)) return;
      event.preventDefault();
      const params = new URLSearchParams();
      new FormData(form).forEach((value, key) =>
        params.append(key, String(value))
      );
      if (button.name) params.append(button.name, button.value);
      const deny = params.get('action') === 'deny';
      if (!action.start(button, deny ? 'Updating…' : 'Sending…')) return;
      stopRefresh();
      const row = form.closest('li');
      if (row) row.inert = true;
      panel.hidden = true;
      let saved = '';
      try {
        const reply = await fetch('/admin', {
          method: 'POST',
          headers: { Accept: 'application/json' },
          body: params,
          redirect: 'error',
          signal: AbortSignal.timeout(30000)
        });
        if (reply.status === 409 || reply.status === 410) {
          notice(
            'This request changed or is already being handled. Refresh before trying again.',
            true
          );
          return;
        }
        if (reply.status === 403) {
          notice('Access expired. Reload the page to sign in again.', true);
          return;
        }
        if (!reply.ok) throw Error();
        const result = await reply.json();
        if (typeof result.confirmation !== 'string' || !result.confirmation)
          throw Error();
        saved = result.confirmation;
        row?.remove();
        notice(saved);
      } catch {
        notice(
          'Could not confirm the result. Refresh to check before trying again.',
          true
        );
      } finally {
        if (row) row.inert = false;
        action.finish();
      }
      if (saved) void refresh(saved);
    },
    true
  );
}

export const formScript = `const action = (${controls})();\n`;
export const formScriptHash = createHash('sha256')
  .update(formScript)
  .digest('base64');
export const inboxScript = formScript + `(${inbox})(action);`;
export const inboxScriptHash = createHash('sha256')
  .update(inboxScript)
  .digest('base64');
