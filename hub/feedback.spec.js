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
    querySelectorAll() {
      return [];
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

test('a preset ticks exactly its tools in its own space, and unmarks once changed', () => {
  class Input {
    type = 'checkbox';
    checked = false;
    /** @param {string} name - @param {string} value */
    constructor(name, value) {
      this.name = name;
      this.value = value;
    }
  }
  const boxes = ['show', 'claim', 'create'].map((t) => new Input('work', t));
  const other = new Input('errands', 'claim');
  other.checked = true;
  class Button {
    group = {
      hidden: true,
      /** @param {string} name */
      removeAttribute: (name) => assert.equal(name, 'hidden')
    };
    pressed = '';
    form = { elements: [...boxes, other] };
    parentElement = this.group;
    /** @param {string} preset */
    constructor(preset) {
      this.dataset = { preset, field: 'work' };
    }
    /** @param {string} name - @param {string} value */
    setAttribute(name, value) {
      assert.equal(name, 'aria-pressed');
      this.pressed = value;
    }
    /** @param {string} selector */
    closest(selector) {
      return selector === 'button[data-preset]' ? this : null;
    }
  }
  const read = new Button('show');
  const work = new Button('show claim');
  const document = Object.assign(new EventTarget(), {
    body: { append() {} },
    createElement: () => ({ setAttribute() {} }),
    querySelectorAll: () => [read, work]
  });
  runInNewContext(formScript, {
    window: new EventTarget(),
    document,
    Element: Button,
    HTMLElement: class {},
    HTMLButtonElement: Button,
    HTMLInputElement: Input
  });
  const press = (/** @type {Button} */ target) => {
    const event = new Event('click');
    Object.defineProperty(event, 'target', { value: target });
    document.dispatchEvent(event);
  };
  const ticked = () => boxes.filter((b) => b.checked).map((b) => b.value);

  boxes[2].checked = true;
  press(work);
  assert.deepEqual(ticked(), ['show', 'claim'], 'an extra tool is unticked');
  assert.deepEqual([read.pressed, work.pressed], ['false', 'true']);
  press(read);
  assert.deepEqual(ticked(), ['show']);
  assert.equal(other.checked, true, 'another space is left alone');

  boxes[2].checked = true;
  document.dispatchEvent(new Event('change'));
  assert.deepEqual([read.pressed, work.pressed], ['false', 'false']);
});
