import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { formScript } from './feedback.js';

// Exercise the exact script served under the page hash. The form stands in
// for the document receiving its bubbled submit. A cancelled event means
// the browser must not send the POST.
test('a pending native submission keeps the permission choice and prevents a second submission until Back', () => {
  class Form extends EventTarget {
    body = { append() {} };
    dataset = {};
    createElement() {
      return { setAttribute() {} };
    }
  }
  const form = new Form();
  const window = new EventTarget();
  runInNewContext(formScript, {
    window,
    document: form,
    HTMLFormElement: Form
  });
  const attributes = new Map();
  const button = {
    textContent: 'Approve view only',
    dataset: { pending: 'Approving view only…' },
    disabled: false,
    name: 'access',
    value: 'view',
    setAttribute: attributes.set.bind(attributes),
    removeAttribute: attributes.delete.bind(attributes)
  };
  const submit = () =>
    form.dispatchEvent(
      Object.assign(new Event('submit', { cancelable: true }), {
        submitter: button
      })
    );
  assert.equal(submit(), true);
  assert.equal(button.textContent, 'Approving view only…');
  assert.equal(attributes.get('aria-busy'), 'true');
  assert.equal(attributes.get('aria-disabled'), 'true');
  assert.equal(button.disabled, false);
  assert.deepEqual([button.name, button.value], ['access', 'view']);
  assert.equal(submit(), false);
  window.dispatchEvent(
    Object.assign(new Event('pageshow'), { persisted: true })
  );
  assert.equal(button.textContent, 'Approve view only');
  assert.equal(attributes.size, 0);
  assert.equal(submit(), true);
});
