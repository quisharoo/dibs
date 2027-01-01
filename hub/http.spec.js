import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { format } from 'node:util';
import { logSafe } from './http.js';

const http = new URL('http.js', import.meta.url).href;

test('a stop lets the request in flight finish, then exits (hub-ioq4p)', async () => {
  // A gateway whose one route answers after 300 ms, as a slow write would.
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import express from 'express';
       import { createGatewayServer } from ${JSON.stringify(http)};
       const app = express();
       app.get('/slow', (_q, r) => setTimeout(() => r.send('done'), 300));
       const server = createGatewayServer(app).listen(0, '127.0.0.1', () =>
         console.log(server.address().port));`
    ],
    { cwd: new URL('.', import.meta.url), stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const [chunk] = await once(child.stdout, 'data');
  const port = Number(String(chunk).trim());
  const reply = fetch(`http://127.0.0.1:${port}/slow`);
  await new Promise((resolve) => setTimeout(resolve, 50));
  child.kill('SIGTERM');
  const response = await reply;
  assert.equal(await response.text(), 'done');
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
});

test('a logged path or reason cannot add fields or lines', () => {
  assert.equal(logSafe('/mcp'), '/mcp');
  assert.equal(logSafe('a b\nstatus=200'), 'a_b_status_200');
  assert.equal(logSafe('x'.repeat(500)).length, 160);
});

test('every 401 is logged with whether a bearer came (hub-d3xqb)', async (t) => {
  const { createGatewayApp, createGatewayServer } = await import('./http.js');
  const app = createGatewayApp();
  app.use((_request, response) => response.sendStatus(401));
  const server = createGatewayServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  /** @type {string[]} */
  const lines = [];
  t.mock.method(console, 'info', (/** @type {unknown[]} */ ...args) => {
    lines.push(format(...args));
  });
  const address = /** @type {import('node:net').AddressInfo} */ (
    server.address()
  );
  const base = `http://127.0.0.1:${address.port}/context`;
  await fetch(base);
  await fetch(base, { headers: { Authorization: 'Bearer nope' } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(
    lines.some((line) => line.endsWith(' reason=no_bearer')),
    lines.join('\n')
  );
  assert.ok(
    lines.some((line) => line.endsWith(' reason=bearer_rejected')),
    lines.join('\n')
  );
});

test('a caller that leaves before the reply is logged as aborted, once', async (t) => {
  const { createGatewayApp, createGatewayServer } = await import('./http.js');
  const app = createGatewayApp();
  app.get('/stuck', () => {});
  app.get('/quick', (_request, response) => response.sendStatus(204));
  const server = createGatewayServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  /** @type {string[]} */
  const lines = [];
  t.mock.method(console, 'info', (/** @type {unknown[]} */ ...args) => {
    lines.push(format(...args));
  });
  const address = /** @type {import('node:net').AddressInfo} */ (
    server.address()
  );
  const base = `http://127.0.0.1:${address.port}`;
  await assert.rejects(
    fetch(base + '/stuck', { signal: AbortSignal.timeout(50) })
  );
  await fetch(base + '/quick');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[0], /path=\/stuck status=none aborted_ms=\d+\.\d\d$/);
  assert.equal(lines[1], 'request method=GET path=/quick status=204');
});

test('rate-limit refusals are logged once per client and bounded in a flood (hub-gief4)', async (t) => {
  const { createGatewayApp, createGatewayServer } = await import('./http.js');
  /** @type {string[]} */
  const lines = [];
  t.mock.method(console, 'info', (/** @type {unknown[]} */ ...args) => {
    lines.push(format(...args));
  });
  /** @param {Parameters<typeof createGatewayApp>[0]} limits */
  const start = async (limits) => {
    const app = createGatewayApp(limits);
    app.use((_request, response) => response.sendStatus(204));
    const server = createGatewayServer(app).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const address = /** @type {import('node:net').AddressInfo} */ (
      server.address()
    );
    return async (
      /** @type {string} */ token,
      path = '/context?code=private'
    ) => {
      const reply = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        headers: { Authorization: 'Bearer ' + token }
      });
      await reply.text();
      return reply.status;
    };
  };
  const refusals = () => lines.filter((line) => line.includes('status=429'));

  // The refusals start well after the window's origin and still log once each.
  let now = performance.now() + 1e6;
  t.mock.method(performance, 'now', () => now);
  const one = await start({ client_rate: 1 });
  assert.equal(await one('secret-a'), 204);
  for (let i = 0; i < 3; i++) assert.equal(await one('secret-a'), 429);
  assert.deepEqual(refusals(), [
    'request method=GET path=/context status=429 reason=client_rate'
  ]);
  now += 60001;
  assert.equal(await one('secret-a'), 204);
  assert.equal(await one('secret-a'), 429);
  assert.equal(refusals().length, 2, 'a new window logs again');
  assert.doesNotMatch(lines.join('\n'), /secret|private|127\.0\.0\.1|token/);

  lines.length = 0;
  const flood = await start({ listener_rate: 1 });
  await flood('first');
  for (let i = 0; i < 30; i++) assert.equal(await flood('client-' + i), 429);
  assert.equal(refusals().length, 20);
  assert(refusals().every((line) => line.endsWith('reason=listener_rate')));

  lines.length = 0;
  const enroll = await start({});
  for (let i = 0; i < 10; i++) await enroll('joiner', '/enroll');
  assert.equal(await enroll('joiner', '/enroll'), 429);
  assert.deepEqual(refusals(), [
    'request method=GET path=/enroll status=429 reason=enrollment_rate'
  ]);
});
