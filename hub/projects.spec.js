import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  UnknownProject,
  resolveFilters,
  resolveLabels,
  resolveProject
} from './projects.js';

const policy = {
  retired_labels: {
    'repo:first': 'repo:middle',
    'repo:middle': 'repo:latest',
    'repo:prior': 'repo:other'
  },
  project_repos: {
    'repo:first': ['team/app'],
    'repo:latest': ['team/app', 'team/current']
  }
};

test('a repository listed under old and new names resolves to a single project', () => {
  assert.equal(resolveProject(policy, 'team/app'), 'repo:latest');
});

test('multi-hop renames cover every generation while keeping unrelated required labels', () => {
  assert.deepEqual(resolveFilters(policy, { label: ['repo:middle', 'ops'] }), {
    filters: {
      label: ['ops'],
      label_any: ['repo:latest', 'repo:first', 'repo:middle']
    },
    unmatched: []
  });
});

test('a repeated required project in label_any does not lose its former names', () => {
  const result = resolveFilters(policy, {
    label: ['repo:latest'],
    label_any: ['team/app', 'repo:first']
  });
  assert.deepEqual(result.filters.label_any, [
    'repo:latest',
    'repo:first',
    'repo:middle'
  ]);
  assert.equal(result.filters.label, undefined);
  assert.deepEqual(result.unmatched, []);
});

test('only one of two required renamed projects can consume the alternative filter', () => {
  const result = resolveFilters(policy, {
    label: ['repo:other', 'repo:first']
  });
  assert.deepEqual(result, {
    filters: {
      label: ['repo:latest'],
      label_any: ['repo:other', 'repo:prior']
    },
    unmatched: ['repo:first', 'repo:middle']
  });
});

test('an any-of search expands several projects without mutating filters reused for paging', () => {
  const filters = {
    label_any: ['repo:prior', 'team/app', 'repo:first'],
    cursor: 'page'
  };
  const before = structuredClone(filters);
  assert.deepEqual(resolveFilters(policy, filters).filters, {
    label_any: [
      'repo:other',
      'repo:prior',
      'repo:latest',
      'repo:first',
      'repo:middle'
    ],
    cursor: 'page'
  });
  assert.deepEqual(filters, before);
});

test('renames stop at non-project replacements and never turn a project into a dispatch label', () => {
  const retired_labels = {
    'repo:one': 'repo:two',
    'repo:two': 'dispatch',
    dispatch: 'repo:three'
  };
  assert.deepEqual(
    resolveLabels({ retired_labels }, ['repo:one', 'dispatch']),
    ['repo:two', 'dispatch']
  );
});

test('cyclic retirements terminate without conflating distinct projects', () => {
  const retired_labels = { 'repo:a': 'repo:b', 'repo:b': 'repo:a' };
  assert.deepEqual(
    resolveFilters({ retired_labels }, { label: ['repo:a', 'repo:b'] }),
    {
      filters: { label: ['repo:a', 'repo:b'] },
      unmatched: []
    }
  );
});

test('a write preserves free labels in order and collapses renamed repository duplicates', () => {
  assert.deepEqual(
    resolveLabels(policy, [
      'triage',
      'team/current',
      'repo:first',
      'ops',
      'team/app',
      'triage'
    ]),
    ['triage', 'repo:latest', 'ops']
  );
});

test('a long project directory reports how many suggestions were omitted', () => {
  const project_repos = Object.fromEntries(
    Array.from({ length: 23 }, (_, i) => ['repo:p' + i, ['team/p' + i]])
  );
  assert.throws(
    () => resolveProject({ project_repos }, 'team/unknown'),
    (e) =>
      e instanceof UnknownProject &&
      e.message.includes('repo:p19 and 3 more') &&
      !e.message.includes('repo:p20')
  );
});

test('a same-name hint uses the canonical project even when the link is under an old label', () => {
  assert.throws(
    () => resolveProject(policy, 'other/LATEST'),
    /Did you mean repo:latest/
  );
});
