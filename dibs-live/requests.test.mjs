import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXAMPLES, parseGate } from '../hub/human-gate.js';
import { request } from './requests.mjs';

const item = { id: 'hub-1', headline: 'Title from the hub' };
const gate = (reason) => ({
  description:
    'Ad-hoc gate blocking hub-2\n\nReason: ' +
    (typeof reason === 'string' ? reason : JSON.stringify(reason))
});

test('every format the hub accepts shows its steps, time and choices (principle 5)', () => {
  for (const example of EXAMPLES)
    assert.ok(parseGate(gate(example).description).data);
  const [decision, task] = EXAMPLES.map((e) => request(item, gate(e), 'Work'));
  assert.equal(task.kind, 'task');
  assert.equal(task.work, 'Work');
  assert.equal(task.when, 'Laptop, about 2 minutes');
  assert.deepEqual(task.steps, ['Open Settings → Account → Sign in.']);
  assert.equal(task.done, 'Your name appears in Settings.');
  assert.equal(decision.kind, 'decision');
  assert.equal(decision.why, 'Access ends on Friday.');
  assert.deepEqual(decision.steps, []);
  assert.deepEqual(
    decision.options.map((o) => [o.label, o.recommended]),
    [
      ['Cancel', true],
      ['Renew', false]
    ]
  );
  const steps = { ...EXAMPLES[0], you_do: ['Open Linear.'] };
  assert.deepEqual(request(item, gate(steps)).steps, ['Open Linear.']);
});

test('a plain, malformed or unread reason still shows the request', () => {
  for (const g of [
    undefined,
    {},
    { description: null },
    gate('Please look at this.'),
    gate('{"kind":"task","steps":["cut off'),
    gate('[1]'),
    gate('null'),
    gate({ what: 7, when_where: {}, steps: 'one', options: [null, 3, {}] })
  ]) {
    const got = request(item, g);
    assert.equal(got.title, item.headline);
    assert.equal(got.when, null);
    assert.deepEqual(got.steps, []);
    assert.deepEqual(got.options, []);
  }
  assert.equal(request({ id: 'x' }).title, 'A decision is waiting.');
});
