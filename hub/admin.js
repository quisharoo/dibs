import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { formScript, inboxScript } from './feedback.js';
import { prioritise, withGateLock } from './gates.js';
import { parseGate } from './human-gate.js';
import {
  GateChanged,
  answerOf,
  askOf,
  resolveWithCore,
  signed
} from './inbox.js';
import { count, html, layout, managePath, when } from './page.js';
import { ACTOR } from './tools.js';

/**
 * What the owner pastes to a new agent. It names only this hub's public join
 * link and the steps the guide there runs, so it carries no key, token or
 * approval: the agent makes its own key and the owner still matches its code.
 *
 * @param {string} host
 * @param {boolean} [privateCa]
 */
export function agentInvite(host, privateCa = false) {
  const link = 'https://' + host + '/join';
  return [
    'Join my Dibs task list.',
    ...(privateCa
      ? [
          'This hub uses a private certificate authority. I will send you its CA file and SHA-256 separately; fetch the link with `curl --cacert <CA file>`.'
        ]
      : []),
    `1. Open ${link} and run its first install block. You need no key or token from me.`,
    '2. It stops with a `status=pending` line. Send me that line, then wait while I match the code and approve.',
    '3. Run the finish command it printed (or the same block again), then run `dibs ready --limit 1` and tell me the task it lists.',
    `If a download is blocked, ask me to allow ${host}, github.com and release-assets.githubusercontent.com in your network settings.`
  ].join('\n');
}
/**
 * Copies the invite. Served inline on Manage and allowed by its CSP hash; it
 * makes no requests. Without it the invite is still selectable text.
 */
export const inviteScript =
  formScript +
  `function copy(id,done){
  const button=document.getElementById(id+'-copy');
  if(!button)return;
  const text=document.getElementById(id);
  const statusLine=document.getElementById(id+'-status');
  button.addEventListener('click',async()=>{
    if(!action.start(button,'Copying…'))return;
    statusLine.textContent='';
    try{await navigator.clipboard.writeText(text.textContent);statusLine.textContent=done;}
    catch{
      statusLine.textContent='Copying was blocked. Select the text and copy it by hand.';
      try{
        const selection=window.getSelection();
        if(selection){
          selection.selectAllChildren(text);
          statusLine.textContent='Copying was blocked. The text is selected. Copy it by hand.';
        }
      }catch{ /* Keep the manual steps when selection is unavailable. */ }
    }
    finally{action.finish();}
  });
}
copy('invite','Copied. Paste it to the agent.');
copy('connector','Copied. Paste it in the app’s MCP settings.');`;
export const inviteScriptHash = createHash('sha256')
  .update(inviteScript)
  .digest('base64');

/** @typedef {{actor:string,label?:string,approvedBy?:string[],grants:Record<string,string[]>,kind:string,version:string}} Access */
/** @typedef {{list:()=>Access[],revoke:(actor:string)=>boolean}} OAuthAdmin */
/** @param {string} path */
async function optional(path) {
  return readFile(path, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}
const registry = z.record(
  z.string().regex(ACTOR),
  z.object({
    kind: z.string().optional(),
    expires_at: z.number().optional(),
    approved_by: z.array(z.string()).optional(),
    tools: z.array(z.string()),
    grants: z.record(z.string(), z.array(z.string())).optional()
  })
);
/** @import {OpenGate, Request as InboxRequest} from './gates.js' */

/** @param {OpenGate} gate */
function gateVersion(gate) {
  return createHash('sha256')
    .update(JSON.stringify([gate.id, gate.description]))
    .digest('hex');
}

/**
 * Escaped text whose https links open.
 *
 * @param {string} line
 */
const linked = (line) =>
  line
    .split(/(https:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)])/)
    .map((part, i) =>
      i % 2 ? `<a href="${html(part)}">${html(part)}</a>` : html(part)
    )
    .join('');

/**
 * @param {InboxRequest} request
 * @param {boolean} open
 */
function gateRow({ gate, group, reason, title: work }, open) {
  const ask = parseGate(gate.description).data;
  const title =
    ask?.kind === 'decision'
      ? ask.question
      : (ask?.what ?? askOf(gate.description));
  const fields = `<input type="hidden" name="action" value="answer"><input type="hidden" name="id" value="${html(gate.id)}"><input type="hidden" name="version" value="${gateVersion(gate)}">`;
  const context =
    ask?.kind === 'decision'
      ? `<p>${linked(ask.why)}</p>${Array.isArray(ask.you_do) ? steps(ask.you_do) : ''}`
      : ask
        ? `<p class="meta">${linked(ask.when_where)}</p>${steps(ask.steps)}<p><strong>Done when</strong><br>${linked(ask.done_when)}</p>`
        : '';
  const more = ask?.details?.length
    ? `<details class="evidence"><summary>More details</summary>${ask.details.map((line) => `<p>${linked(line)}</p>`).join('')}</details>`
    : '';
  const contextId = `question-${html(gate.id)}`;
  const choices =
    ask?.kind === 'decision'
      ? `<fieldset><legend class="sr">${html(title)}</legend>${ask.options
          .map(
            (o, i) =>
              `<label class="option"><input type="radio" name="pick" value="${i}" required><span><strong>${html(o.label)}</strong>${o.recommended ? ' <span class="pill">Recommended</span>' : ''}<span class="outcome">${html(o.outcome)}${o.close ? ' This closes the waiting task unless a separate workflow handles it.' : ''}</span></span></label>`
          )
          .join(
            ''
          )}</fieldset><button class="go block" aria-describedby="${contextId}">Send answer</button>`
      : `<button class="go block" name="pick" value="accept" aria-describedby="${contextId}">${ask ? 'Mark done' : 'Accept recommendation'}</button>`;
  const custom =
    ask?.kind === 'task' ? 'Mark done with a comment' : 'Write my own answer';
  const effect =
    ask?.kind === 'task'
      ? 'Mark done tells your agent to verify the result.'
      : 'Your answer is final. An agent or workflow can act on it.';
  const actions = `<p class="note">${effect}</p><form method="post" class="choices">${fields}${choices}</form><details class="reply"><summary><span class="open-reply">${custom}</span><span class="close-reply">${ask?.kind === 'task' ? 'Back to Mark done' : 'Back to the choices'}</span></summary><form method="post">${fields}<label class="field">${ask?.kind === 'task' ? 'Comment' : 'Your answer'}<textarea rows="3" class="block" name="comment" aria-describedby="${contextId}" required maxlength="2000"></textarea></label><button class="block" name="pick" value="comment" aria-describedby="${contextId}">${ask?.kind === 'task' ? 'Mark done with comment' : 'Send written answer'}</button></form></details>`;
  const kind = ask?.kind === 'task' ? 'Task' : 'Decision';
  const label = reason ? `${kind} · ${html(reason)}` : kind;
  const impact =
    group === 'now' && work && work !== title
      ? `<span class="impact">Blocked work · ${html(work)}</span>`
      : '';
  return `<li id="${html(gate.id)}"><details class="row request"${open ? ' open' : ''}><summary><span class="s">${label}</span><span class="t" id="${contextId}">${html(title)}</span>${impact}<span class="n" aria-hidden="true"></span></summary><div class="body">${context}${more}${actions}</div></details></li>`;
}

/** @param {string[]} lines */
function steps(lines) {
  return `<ol class="steps">${lines.map((line) => `<li>${linked(line)}</li>`).join('')}</ol>`;
}

/** @typedef {{id:string,actor:string,kind:string,code:string,approved?:boolean}} Connection */

/** @param {Connection[]} waiting */
function connections(waiting) {
  const rows = waiting
    .map(
      (e) =>
        `<li><span class="dot${e.approved ? '' : ' wait'}" aria-hidden="true"></span><div class="grow">${e.approved ? `<p class="title">${html(e.actor)}</p>` : `<a class="title" href="/approve/${html(e.id)}">${html(e.actor)}</a>`}<p class="meta">${html(e.kind)} · code <code>${html(e.code)}</code></p></div><div class="side">${e.approved ? '' : `<a class="btn go small" href="/approve/${html(e.id)}" aria-label="Review ${html(e.actor)} · ${html(e.code)}">Review</a>`}<form method="post"><input type="hidden" name="id" value="${html(e.id)}"><button class="textbtn small" name="action" value="deny" aria-label="${e.approved ? 'Cancel' : 'Deny'} ${html(e.actor)} · ${html(e.code)}">${e.approved ? 'Cancel' : 'Deny'}</button></form></div></li>`
    )
    .join('');
  return `${waiting[0]?.approved ? '' : '<p class="meta">Match the code on the requesting device before you approve.</p>'}<ul class="rows">${rows}</ul>`;
}

/** @param {Awaited<ReturnType<typeof import('./claims.js').workUpdate>>|null} work */
function progress(work) {
  if (!work) return '<p class="note">Work update unavailable.</p>';
  const { active, closed } = work;
  const rows = active.map((title) => `<li>${html(title)}</li>`).join('');
  return `<details class="row progress"><summary><span class="s">${active.length} in progress · ${closed} closed in 24h</span><span class="n" aria-hidden="true"></span></summary><div class="body">${rows ? `<p class="meta">In progress</p><ul class="rows">${rows}</ul>` : '<p>No tasks in progress.</p>'}<p class="note">Closed includes work that was stopped or replaced.</p></div></details>`;
}

/**
 * @param {{waiting:Connection[],questions:OpenGate[]|null,reminders:string[]|null,receipt?:string,person?:string,member:boolean,update:string,harbour?:string}} data
 */
function ownerInbox({
  waiting,
  questions,
  reminders,
  receipt,
  person,
  member,
  update,
  harbour
}) {
  const pending = waiting.filter((e) => !e.approved);
  const approved = waiting.filter((e) => e.approved);
  const total =
    pending.length + (questions?.length ?? 0) + (reminders?.length ?? 0);
  const complete = questions && reminders;
  const { now, unknown, next, later } = prioritise(questions ?? []);
  const immediate = pending.length + (reminders?.length ?? 0) + now.length;
  let heading = 'Inbox';
  if (complete) {
    if (!total) heading = 'All caught up';
    else if (member || (!immediate && unknown.length))
      heading = `${total} waiting for you`;
    else if (!immediate) heading = 'Nothing urgent';
    else
      heading =
        immediate === 1 ? '1 needs you now' : `${immediate} need you now`;
  }
  const following = [
    { id: 'unranked', name: 'Priority unknown', rows: unknown },
    { id: 'next', name: 'Up next', rows: next },
    { id: 'later', name: 'Can wait', rows: later }
  ].filter((section) => section.rows.length);
  const links = (immediate || following.length > 1 ? following : [])
    .map(
      ({ id, name, rows }) =>
        `<a href="#${id}">${rows.length} ${id === 'unranked' ? 'unranked' : name.toLowerCase()}</a>`
    )
    .join('');
  /** @param {InboxRequest[]} rows */
  const list = (rows) =>
    `<ul class="requests">${rows.map((row) => gateRow(row, total === 1 || (row.group === 'now' && immediate === 1))).join('')}</ul>`;
  const sections = [
    `<div class="heading" data-inbox><h1>${heading}</h1><a class="back" href="/admin">Refresh</a></div>`,
    links ? `<nav class="jump" aria-label="Other requests">${links}</nav>` : '',
    person ? `<p class="note">Signed in as ${html(person)}</p>` : '',
    receipt ? `<p class="receipt" role="status">${html(receipt)}</p>` : '',
    !questions
      ? '<p role="alert" class="notice bad">Could not load your questions. Refresh to try again.</p>'
      : '',
    !reminders
      ? '<p role="alert" class="notice bad">Reminders unavailable. Refresh to try again.</p>'
      : '',
    !total && complete
      ? `<p class="lede">${member ? 'No connection requests to review.' : 'Nothing waiting for your answer.'}</p>`
      : '',
    pending.length
      ? `<details class="row attention" data-connections${immediate === pending.length ? ' open' : ''}><summary><span class="t">${count(pending.length, 'connection request')}</span><span class="s">Review before expiry</span><span class="n" aria-hidden="true"></span></summary>${connections(pending)}</details>`
      : '',
    reminders?.length
      ? `<details class="row attention" data-reminders${immediate === reminders.length ? ' open' : ''}><summary><span class="t">${count(reminders.length, 'reminder')} due</span><span class="n" aria-hidden="true"></span></summary><ul class="rows">${reminders.map((r) => `<li>${html(r)}</li>`).join('')}</ul></details>`
      : '',
    now.length ? `<h2 class="sr">Needs your answer now</h2>${list(now)}` : '',
    ...following.map(
      ({ id, name, rows }, index) =>
        `<section class="queue" id="${id}" aria-labelledby="${id}-heading"><div class="group"><h2 id="${id}-heading">${name} · ${rows.length}</h2>${immediate || index ? '<a href="#">Back to top</a>' : ''}</div>${list(rows)}</section>`
    ),
    approved.length
      ? `<h2>Approved · waiting for the device</h2>${connections(approved)}`
      : '',
    update
  ];
  return layout({
    title: 'Inbox',
    script: inboxScript,
    nav: { current: 'admin', member, harbour },
    body: sections.join('')
  });
}

/** @param {import('express').Request} req */
export const isManage = (req) => req.query?.view === 'manage';

/**
 * @param {string} directory
 * @param {typeof resolveWithCore} [resolve]
 * @param {()=>Promise<string[]>} [inbox]
 * @param {Record<string,string[]>} spaces
 * @param {()=>Connection[]} pending
 * @param {()=>ReturnType<typeof import('./claims.js').workUpdate>} [work]
 * @param {(id:string)=>boolean} deny
 * @param {(options?:{priorities?:boolean})=>Promise<OpenGate[]>} gates - Open human gates.
 * @param {()=>Promise<{actor:string,seen?:string}[]>} [behind] - Machines on another client.
 * @param {()=>Promise<import('./claims.js').Claim[]>} [claimed] - Held claims, stalest first.
 * @param {(choice:{id:string,holder:string,updated:string,reason?:string})=>Promise<'released'|'moved'|'missing'>} [release]
 * Releases one claim if its holder and last write are unchanged (claims.js releaseClaim).
 */
export function administration(
  directory,
  spaces,
  pending,
  deny,
  gates,
  behind = async () => [],
  claimed = async () => [],
  release = async () => 'missing',
  inbox = async () => [],
  resolve = resolveWithCore,
  work
) {
  // A successful POST earns one short-lived confirmation. A bookmarked
  // URL or a page refresh must never claim a new answer was recorded.
  /** @type {Map<string,string>} */
  const receipts = new Map();
  /** @type {OAuthAdmin|undefined} */
  let oauth;
  const files = ['cli', 'automation'];
  /** @returns {Promise<Access[]>} */
  async function access() {
    const rows = oauth?.list() ?? [];
    for (const kind of files) {
      const data = await optional(join(directory, kind + '.json'));
      if (data === undefined) continue;
      const version = createHash('sha256').update(data).digest('hex');
      for (const [actor, rule] of Object.entries(
        registry.parse(JSON.parse(data))
      )) {
        if (rule.kind === 'session' && (rule.expires_at ?? 0) <= Date.now())
          continue;
        const grants =
          kind === 'cli' && !rule.tools.length
            ? (rule.grants ?? {})
            : {
                [kind === 'cli' ? 'work CLI' : 'work']: rule.tools
              };
        rows.push({
          kind,
          label: rule.kind,
          approvedBy: rule.approved_by,
          actor,
          grants,
          version
        });
      }
    }
    return rows;
  }
  /**
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {(res:import('express').Response)=>void} [signOutAll] - Owner-key hubs only.
   * @param {{text:string,note?:string,connector?:string,claude?:string}} [invite] - The agent invite, from
   * agentInvite. The page then needs inviteScriptHash in its CSP.
   * @param {string} [person]
   * @param {boolean} [member] - May only review pending connections.
   * @param {string} [harbour] - The Harbour address, for the navigation.
   */
  async function handle(
    req,
    res,
    signOutAll,
    invite,
    person,
    member = false,
    harbour
  ) {
    const manage = isManage(req);
    if (manage && member) return res.sendStatus(403);
    if (req.method === 'POST') {
      const form = new URLSearchParams(res.locals.raw_body.toString('utf8'));
      const action = form.get('action');
      const inline = !manage && req.get?.('accept') === 'application/json';
      if (member && action !== 'deny') return res.sendStatus(403);
      if (action === 'sign-out-all' && signOutAll) return signOutAll(res);
      if (action === 'answer') {
        let confirmation = '';
        const applied = await withGateLock(directory, async () => {
          const id = form.get('id');
          if (!id) return false;
          const gate = (await gates()).find((g) => g.id === id);
          if (!gate || gateVersion(gate) !== form.get('version')) return false;
          const ask = parseGate(gate.description).data;
          const pick = form.get('pick');
          const comment = form.get('comment')?.trim();
          const choice =
            ask?.kind === 'decision'
              ? ask.options.find((_, i) => String(i) === pick)?.label
              : undefined;
          if (pick === 'comment') {
            if (!comment || comment.length > 2000) return false;
          } else if (
            comment ||
            (ask?.kind === 'decision' ? !choice : pick !== 'accept')
          )
            return false;
          const { answer, outcome } = answerOf(ask, { choice, comment });
          const { queued, closed, external } = await resolve(
            { directory, shown: gate },
            gate.id,
            signed(answer, person ?? 'owner'),
            outcome
          );
          confirmation = [
            ask?.kind === 'task'
              ? 'Reported done.'
              : inline && choice
                ? '“' + choice + '” recorded.'
                : 'Answer recorded.',
            queued &&
              count(queued, 'task') +
                (ask?.kind === 'task'
                  ? ' queued for verification.'
                  : ' queued for follow-up.'),
            closed && count(closed, 'task') + ' closed.',
            external &&
              count(external, 'task') + ' updated for separate follow-up.'
          ]
            .filter(Boolean)
            .join(' ');
          return true;
        }).catch((error) => {
          if (error instanceof GateChanged) return false;
          throw error;
        });
        if (!applied)
          return res.status(409).send(
            layout({
              title: 'Check your inbox',
              nav: { current: 'admin', harbour },
              body: '<div class="notice bad" role="alert"><h1>Answer not recorded</h1><p>This request may have changed. Check your inbox before answering again.</p></div><div class="actions"><a class="btn block" href="/admin">Back to inbox</a></div>'
            })
          );
        if (inline) return res.json({ confirmation });
        const receipt = randomUUID();
        receipts.set(receipt, confirmation);
        setTimeout(() => receipts.delete(receipt), 60000).unref();
        return res.redirect(303, '/admin?receipt=' + receipt);
      } else if (action === 'deny') {
        if (!deny(form.get('id') ?? '')) return res.sendStatus(410);
        if (inline)
          return res.json({ confirmation: 'Connection request cancelled.' });
      } else if (action === 'release' && form.get('confirm') === 'yes') {
        const outcome = await release({
          id: form.get('id') ?? '',
          holder: form.get('holder') ?? '',
          updated: form.get('updated') ?? '',
          reason: form.get('reason') ?? ''
        });
        if (outcome === 'moved')
          return res
            .status(409)
            .send(
              'That claim changed since the page loaded. Nothing was released. Go back and refresh.'
            );
        if (outcome === 'missing') return res.sendStatus(410);
      } else if (action === 'revoke' && form.get('confirm') === 'yes') {
        const row = (await access()).find(
          (r) =>
            r.kind === form.get('kind') &&
            r.actor === form.get('actor') &&
            r.version === form.get('version')
        );
        if (!row) return res.sendStatus(409);
        if (row.kind === 'oauth') {
          if (!oauth?.revoke(row.actor)) return res.sendStatus(409);
        } else if (files.includes(row.kind)) {
          await promisify(execFile)(
            'bash',
            [
              new URL('revoke.sh', import.meta.url).pathname,
              directory,
              row.kind,
              row.actor,
              row.version
            ],
            { timeout: 10000 }
          );
        } else return res.sendStatus(400);
      } else return res.sendStatus(400);
      return res.redirect(303, manage ? managePath : '/admin');
    }
    if (!manage) {
      const waiting = pending();
      if (member)
        return res.type('html').send(
          ownerInbox({
            waiting,
            questions: [],
            reminders: [],
            member,
            person,
            update: ''
          })
        );
      const [questions, reminders, update] = await Promise.all([
        gates({ priorities: true }).catch(() => null),
        inbox().catch(() => null),
        work
          ? work()
              .catch(() => null)
              .then(progress)
          : ''
      ]);
      const key = req.query?.receipt;
      const receipt = typeof key === 'string' ? receipts.get(key) : undefined;
      if (typeof key === 'string') receipts.delete(key);
      return res.type('html').send(
        ownerInbox({
          waiting,
          questions,
          reminders,
          receipt,
          member,
          person,
          update,
          harbour
        })
      );
    }
    const empty = (/** @type {string} */ text) =>
      `<li class="empty">${text}</li>`;
    const ago = (/** @type {string|undefined} */ when) => {
      const ms = Date.now() - Date.parse(when ?? '');
      if (!Number.isFinite(ms)) return 'unknown';
      const hours = Math.floor(ms / 3600000);
      if (hours >= 48) return Math.floor(hours / 24) + ' days ago';
      if (hours >= 1) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
      return Math.max(0, Math.floor(ms / 60000)) + ' min ago';
    };
    const claimRows = await claimed().then(
      (list) =>
        list
          .map(
            (c) =>
              `<details class="row"><summary><span class="t"><span class="dot wait" aria-hidden="true"></span>${html(c.id)}</span><span class="s">${html(c.holder)} · claimed ${html(ago(c.started))}</span><span class="more" aria-hidden="true">•••</span></summary><div class="body"><p class="meta">${html(c.title)}</p><p class="meta">Status ${html(c.status)} · lease ${c.heartbeat ? 'renewed ' + html(ago(c.heartbeat)) : 'none'} · last change ${html(ago(c.updated))}</p>${c.dispatched ? '<p class="meta">Dispatched work goes straight back to the queue and may be picked up again at once.</p>' : ''}${c.pr ? `<p class="meta">Names PR ${html(c.pr)}, which can still merge itself after a release.</p>` : ''}<form method="post" data-pending="Releasing…"><input type="hidden" name="id" value="${html(c.id)}"><input type="hidden" name="holder" value="${html(c.holder)}"><input type="hidden" name="updated" value="${html(c.updated ?? '')}"><label class="field">Why (saved in the notes) <input name="reason" maxlength="500" placeholder="abandoned"></label><label class="confirm"><input type="checkbox" required name="confirm" value="yes">Release ${html(c.holder)}'s claim on ${html(c.id)}</label><button class="textbtn small" name="action" value="release" aria-label="Release claim on ${html(c.id)}">Release claim</button></form></div></details>`
          )
          .join('') || '<p class="meta">Nothing claimed</p>',
      () =>
        '<p class="meta">Could not read claims. Run <code>bdh list --status in_progress</code>.</p>'
    );
    const lagging = await behind().then(
      (list) =>
        list
          .map(
            (m) =>
              `<li><span class="dot idle" aria-hidden="true"></span><div class="grow"><p class="title">${html(m.actor)}</p><p class="meta">${m.seen ? 'last reported ' + (Number.isNaN(Date.parse(m.seen)) ? html(m.seen) : when(Date.parse(m.seen))) : 'not reported yet'}</p></div></li>`
          )
          .join('') || empty('All machines current'),
      () => empty('Could not read client versions.')
    );
    const boards = Object.entries(spaces)
      .map(
        ([name, tools]) =>
          `<li><div class="grow"><p class="title">${html(name)}</p><p class="meta">${html(tools.join(', '))}</p></div></li>`
      )
      .join('');
    const saved = await access();
    const rows = saved
      .map(({ actor, kind, label, approvedBy, grants, version }) => {
        const scopes = Object.entries(grants)
          .filter(([, tools]) => tools.length)
          .map(
            ([name, tools]) =>
              `<p class="meta"><b>${html(name)}</b> · ${count(tools.length, 'tool')}: ${html(tools.join(', '))}</p>`
          )
          .join('');
        const total = Object.values(grants).flat().length;
        return `<details class="row"><summary><span class="t"><span class="dot" aria-hidden="true"></span>${html(actor)}</span><span class="s">${html(label ?? kind)} · ${count(total, 'tool')}</span><span class="more" aria-hidden="true">•••</span></summary><div class="body">${approvedBy ? '<p>Approved by ' + html(approvedBy.join(' and ')) + '</p>' : ''}${scopes}<form method="post" data-pending="Revoking…"><input type="hidden" name="kind" value="${html(kind)}"><input type="hidden" name="actor" value="${html(actor)}"><input type="hidden" name="version" value="${html(version)}"><label class="confirm"><input type="checkbox" required name="confirm" value="yes">Remove all access for ${html(actor)}</label><button class="textbtn small" name="action" value="revoke" aria-label="Revoke access for ${html(actor)} (${html(kind)})">Revoke access</button></form></div></details>`;
      })
      .join('');
    const connection =
      oauth && invite?.connector
        ? `<details class="card"><summary><h2>Connect a workspace</h2></summary>${invite.claude ? `<p><a class="btn go block" href="${html(invite.claude)}" target="_blank" rel="noopener noreferrer">Add to Claude</a></p>` : ''}<p><strong>${invite.claude ? 'ChatGPT and other apps' : 'Chat apps'}:</strong> add this address as a custom MCP server. Choose OAuth with automatic registration.</p><p class="ask" id="connector">${html(invite.connector)}</p><button id="connector-copy" type="button">Copy MCP address</button><p id="connector-status" role="status"></p><p><strong>Cursor or another coding agent with a terminal:</strong> use Invite an agent instead.</p><p>Match the code in Inbox and approve only the tools your agents need. New sessions can reuse that connection. Revoke it under Saved access.</p></details>`
        : '';
    const inviting = invite
      ? `<details class="card"><summary><h2>Invite an agent</h2></summary><p>Paste this to a new agent. It holds no key or token: you still match its code and approve it in Inbox.${invite.note ? ' ' + html(invite.note) : ''}</p><p class="ask" id="invite">${html(invite.text)}</p><button id="invite-copy" type="button">Copy invite for an agent</button><p id="invite-status" role="status"></p></details>`
      : '';
    const section = (/** @type {string} */ title, /** @type {string} */ body) =>
      `<details class="card"><summary><h2>${title}</h2></summary>${body}</details>`;
    const sections = [
      '<h1>Manage</h1>',
      person ? '<p class="meta">Signed in as ' + html(person) + '</p>' : '',
      connection,
      inviting,
      section(
        `Saved access <span class="pill gray">${saved.length}</span>`,
        `<p class="meta">A space also limits which tools a grant can use.</p><div class="rows">${rows || '<p class="meta">None</p>'}</div>`
      ),
      section(
        'Claimed work',
        `<p class="meta">Oldest update first. Release a claim to put the task back in the queue.</p><div class="rows">${claimRows}</div>`
      ),
      section(
        'Machines behind',
        `<p class="meta">Each updates itself at its next Dibs command.</p><ul class="rows">${lagging}</ul>`
      ),
      section('Spaces', `<ul class="rows">${boards || empty('None')}</ul>`),
      signOutAll
        ? section(
            'Owner sessions',
            '<a class="back" href="/admin/passkey">Passkeys</a><form method="post" data-pending="Signing out…"><button class="textbtn small" name="action" value="sign-out-all">Sign out all devices</button></form>'
          )
        : ''
    ];
    return res.type('html').send(
      layout({
        title: 'Manage',
        nav: { current: 'manage', harbour },
        script: inviteScript,
        body: sections.join('')
      })
    );
  }
  return {
    handle,
    /** @param {OAuthAdmin} store */ attach(store) {
      oauth = store;
    }
  };
}
