import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('start-hub.sh', import.meta.url));
const host = 'dibs.tailnet.example.test';

/**
 * Run the launcher against a fake Docker whose Tailscale reports `status`.
 *
 * @param {import('node:test').TestContext} t
 * @param {object} status
 */
function start(t, status) {
  const dir = mkdtempSync(join(tmpdir(), 'dibs-hub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'status.json'), JSON.stringify(status, null, 2));
  writeFileSync(
    join(dir, 'docker'),
    `#!/bin/bash
echo "$DIBS_HOST|$*" >> "${dir}/calls"
case "$*" in *"tailscale status --json") cat "${dir}/status.json" ;; esac
`,
    { mode: 0o755 }
  );
  const result = spawnSync('bash', [launcher], {
    encoding: 'utf8',
    env: {
      PATH: dir + ':/usr/bin:/bin',
      DOCKER_HOST: 'unix:///tmp/docker.sock',
      DIBS_LOGIN_TIMEOUT: '0'
    }
  });
  return { ...result, calls: readFileSync(join(dir, 'calls'), 'utf8') };
}
// Tailscale lists other machines after this one.
const Peer = {
  a: { DNSName: 'laptop.tailnet.example.test.', HostName: 'laptop' }
};

test('a signed-in hub starts under its own Tailscale name', (t) => {
  const { status, stdout, calls } = start(t, {
    BackendState: 'Running',
    AuthURL: '',
    Self: { DNSName: host + '.' },
    CertDomains: [host],
    Peer
  });
  assert.equal(status, 0);
  assert.match(calls, new RegExp(`^${host}\\|.* up --build --wait hub$`, 'm'));
  assert.ok(stdout.includes(`https://${host}:10000/admin`));
});

test('signing in is a link, and no hub starts before it', (t) => {
  const { status, stdout, calls } = start(t, {
    BackendState: 'NeedsLogin',
    AuthURL: 'https://login.tailscale.com/a/123abc',
    Self: { DNSName: '' },
    CertDomains: null
  });
  assert.equal(status, 1);
  assert.ok(stdout.includes('https://login.tailscale.com/a/123abc'));
  assert.doesNotMatch(calls, / hub$/m);
});

test('a tailnet without HTTPS certificates is told where to turn them on', (t) => {
  const { status, stderr, calls } = start(t, {
    BackendState: 'Running',
    Self: { DNSName: host + '.' },
    CertDomains: null,
    Peer
  });
  assert.equal(status, 1);
  assert.match(stderr, /login\.tailscale\.com\/admin\/dns/);
  assert.doesNotMatch(calls, / hub$/m);
});
