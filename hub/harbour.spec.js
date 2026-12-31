import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { enrollment, listenPrivate } from './enroll.js';
import { harbourPage } from './harbour.js';
import { LOOPBACK, createGatewayApp, createGatewayServer } from './http.js';

const ADDRESS = 'https://hub.example.test:4747/';

/** @param {import('node:test').TestContext} t */
async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'harbour-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, file: join(directory, 'dibs-harbour.env') };
}

test('the address is the host Harbour itself is told to answer on', async (t) => {
  const { file } = await scratch(t);
  assert.equal(await harbourPage(file), undefined, 'no Harbour here');
  for (const [text, expected] of [
    ['HARBOUR_HOST=hub.example.test:4747\nHARBOUR_LOGIN=me\n', ADDRESS],
    ['HARBOUR_HOST="hub.example.test:4747"\n', ADDRESS],
    // systemd keeps the last assignment, so Harbour does too.
    ['HARBOUR_HOST=old.test\nHARBOUR_HOST=hub.example.test:4747\n', ADDRESS],
    ['#HARBOUR_HOST=hub.example.test:4747\n', undefined],
    ['HARBOUR_HOST=\nHARBOUR_LOGIN=me\n', undefined],
    // A space or path would add a field to the identity reply.
    ['HARBOUR_HOST=hub.example.test issues.delete\n', undefined]
  ]) {
    await writeFile(file, String(text));
    assert.equal(await harbourPage(file), expected, String(text));
  }
});

test('a hub names Harbour to clients that ask and to its owner, not to members', async (t) => {
  const { directory, file } = await scratch(t);
  const token = randomBytes(32).toString('hex');
  await writeFile(
    join(directory, 'cli.json'),
    JSON.stringify({
      desk: {
        sha256: createHash('sha256').update(token).digest('hex'),
        tools: ['context']
      }
    })
  );
  await writeFile(
    join(directory, 'people.json'),
    JSON.stringify({
      owner: { name: 'olive' },
      members: [{ name: 'mo', tailscale: 'member' }]
    })
  );
  const privateApp = createGatewayApp();
  privateApp.locals.coreVersion = '1.4.0';
  const app = enrollment(
    privateApp,
    directory,
    'workspace',
    { host: 'hub.example.test', owner: 'owner' },
    undefined,
    undefined,
    undefined,
    undefined,
    () => harbourPage(file)
  );
  const server = createGatewayServer(app).listen(0, LOOPBACK);
  await once(server, 'listening');
  const socket = await listenPrivate(privateApp, directory);
  if (!socket.listening) await once(socket, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
    socket.close();
  });
  const address = server.address();
  assert(address && typeof address === 'object');
  /** @param {string} query */
  const identity = async (query) =>
    (
      await fetch(
        `http://${LOOPBACK}:${address.port}/identity?versions=3&owner=1${query}&client=x`,
        { headers: { Authorization: 'Bearer ' + token } }
      )
    ).text();
  /**
   * @param {string} path
   * @param {string} login
   * @returns {Promise<string>}
   */
  const page = (path, login = 'owner') =>
    new Promise((resolve, reject) => {
      request(
        {
          socketPath: join(directory, 'serve.sock'),
          path,
          headers: {
            'X-Forwarded-Host': 'hub.example.test:10000',
            'Tailscale-User-Login': login
          }
        },
        (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => resolve(body));
        }
      )
        .on('error', reject)
        .end();
    });
  const link = `<a href="${ADDRESS}">Harbour</a></nav>`;

  assert.doesNotMatch(await identity('&harbour=1'), /harbour=/);
  assert(!(await page('/admin')).includes('Harbour'));

  // Installing Harbour later needs no hub restart.
  await writeFile(file, 'HARBOUR_HOST=hub.example.test:4747\n');
  assert.match(
    await identity('&harbour=1'),
    / harbour=https:\/\/hub\.example\.test:4747\/ core=1\.4\.0 client=[a-f0-9]{64}$/
  );
  // Clients from before this read any field they do not know as a scope.
  assert.doesNotMatch(await identity(''), /harbour=/);
  assert((await page('/admin')).includes(link));
  assert((await page('/admin?view=manage')).includes(link));
  const member = await page('/admin', 'member');
  assert(member.includes('<nav aria-label="Main">'), member);
  assert(!member.includes('Harbour'));
});
