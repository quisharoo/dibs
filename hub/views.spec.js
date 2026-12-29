import assert from 'node:assert/strict';
import { test } from 'node:test';
import { briefPage, compactIssue, sectionPage } from './views.js';

/** @param {object} issue */
const compact = (issue) =>
  /** @type {Record<string,any>} */ (compactIssue(issue, 0));

test('a description ending mid-character reports the actual excerpt length', () => {
  const text = 'a'.repeat(1499);
  const view = compact({ description: text + '🌎' });
  assert.equal(view.description, text);
  assert.deepEqual(view.truncated.description, {
    shown: 'start',
    characters: 1499,
    total_characters: 1501
  });
});

test('the latest notes fit the budget even when the tail starts inside a character', () => {
  const tail = 'n'.repeat(1499);
  const view = compact({ notes: 'first🌎' + tail });
  assert.equal(view.notes, tail);
  assert.equal(view.truncated.notes.characters, tail.length);
});

test('an exact fit does not advertise missing text or comments', () => {
  const description = '🌎'.repeat(750);
  const comments = [{ id: 'one', text: '🌎'.repeat(300) }];
  assert.deepEqual(compact({ description, comments }), {
    description,
    recent_comments: comments
  });
});

test('a shortened comment preserves attribution and counts only visible cuts', () => {
  const text = 'c'.repeat(599);
  const comment = { author: 'worker', text: text + '🌎', id: 'last' };
  const view = compact({
    comments: [{ ...comment, id: 'first' }, { id: 'a' }, { id: 'b' }, comment]
  });
  assert.deepEqual(view.recent_comments[0], {
    ...comment,
    text,
    total_characters: 601
  });
  assert.deepEqual(view.truncated.comments, {
    shown: 3,
    shortened: 1,
    total: 4
  });
});

test('overflowing dependencies point to a supported read instead of a nonexistent section', () => {
  const dependencies = Array.from({ length: 21 }, (_, id) => ({ id }));
  const view = compact({ dependencies });
  assert.match(view.read_more, /view "full"/);
  assert.doesNotMatch(view.read_more, /section/);
  assert.deepEqual(view.truncated.dependencies, {
    shown: 20,
    total: 21,
    read: 'view full'
  });
});

test('dependency ordering is stable within status groups and leaves the full issue intact', () => {
  const dependencies = [
    { id: 1, status: 'closed' },
    { id: 2, status: 'blocked' },
    { id: 3, status: 'open' }
  ];
  const issue = { dependencies, comments: [{ id: 'a' }, { id: 'b' }] };
  const original = structuredClone(issue);
  assert.deepEqual(compact(issue).dependencies, [
    dependencies[1],
    dependencies[2],
    dependencies[0]
  ]);
  assert.deepEqual(issue, original);
});

test('brief lists preserve deferral and closure dates but never inherit stale claim state', () => {
  const fields = {
    id: 'a',
    status: 'closed',
    closed_at: 'today',
    defer_until: 'yesterday'
  };
  assert.deepEqual(
    briefPage({
      items: [{ ...fields, claim: 'active', lease_expires_at: '2099-01-01' }],
      next_cursor: 'page'
    }),
    { items: [fields], next_cursor: 'page' }
  );
});

test('compact claims expire at the exact boundary, even with a timezone offset', () => {
  const issue = {
    status: 'in_progress',
    lease_expires_at: '1970-01-01T01:00:00+01:00'
  };
  assert.equal(compact(issue).claim, 'expired');
});

test('comment history strips unrelated metadata without dropping attribution or revision', () => {
  const comment = {
    id: 'a',
    author: 'worker',
    text: 'hi',
    created_at: 'today'
  };
  const issue = {
    id: 'hub-a',
    revision: '3',
    comments: [{ ...comment, metadata: { internal: true } }]
  };
  assert.deepEqual(sectionPage(issue, 'comments', undefined, Error), {
    id: 'hub-a',
    revision: '3',
    section: 'comments',
    order: 'newest first',
    total: 1,
    comments: [comment]
  });
});

test('a comment page fills exactly before resuming with the oldest unread comment', () => {
  const comments = [
    { id: 'a', text: 'a' },
    { id: 'b', text: 'b'.repeat(4000) },
    { id: 'c', text: 'c'.repeat(4000) }
  ];
  const first = sectionPage({ comments }, 'comments', undefined, Error);
  assert.deepEqual(first, {
    section: 'comments',
    order: 'newest first',
    total: 3,
    comments: [comments[2], comments[1]],
    next_cursor: 'b'
  });
});

test('an unaddressable comment boundary offers the full history instead of losing later pages', () => {
  const comments = [{ id: 'a', text: 'a' }, { text: 'b'.repeat(8000) }];
  assert.throws(
    () => sectionPage({ comments }, 'comments', undefined, Error),
    /view "full"/
  );
});

test('a repeated comment ID cannot send the caller back to the same page', () => {
  const long = { id: 'same', text: 'c'.repeat(8000) };
  assert.throws(
    () =>
      sectionPage(
        { comments: [{ id: 'a', text: 'a' }, long, long] },
        'comments',
        'same',
        Error
      ),
    /view "full"/
  );
});

const notes = 'n'.repeat(7999) + '🌎x';
/** @param {string} [cursor] */
const read = (cursor) =>
  /** @type {{text:string,start:number,next_cursor:string}} */ (
    sectionPage({ notes }, 'notes', cursor, Error)
  );

test('a section page break carries the entire character onto the next page', () => {
  const first = read();
  const last = read(first.next_cursor);
  assert.equal(last.start, 7999);
  assert.equal(last.text, '🌎x');
  assert.equal(first.text + last.text, notes);
});

test('text continuations cannot start inside a surrogate pair', () => {
  const [, version] = read().next_cursor.split('.');
  assert.throws(() => read('8000.' + version), /Start again/);
});

test('damaged section cursors cannot silently restart or ignore trailing components', () => {
  const { next_cursor } = read();
  assert.throws(() => read(next_cursor + '.extra'), /Start again/);
  assert.throws(() => read('0.' + next_cursor.split('.')[1]), /Start again/);
});
