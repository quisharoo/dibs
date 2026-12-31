// Read only the selected task. No prompts, transcripts, or tool arguments.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function readPR(repo, number) {
  const fields =
    'number,body,state,isDraft,reviewDecision,mergeable,mergeStateStatus,updatedAt,mergedAt,statusCheckRollup';
  const { stdout } = await run(
    'gh',
    ['pr', 'view', String(number), '--repo', repo, '--json', fields],
    { timeout: 9000, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }
  );
  return JSON.parse(stdout);
}

const time = (iso) => Math.max(0, Date.parse(iso) || 0);
const trim = (s, n = 155) => {
  const str = s.replace(/\s+/g, ' ').trim();
  if (str.length <= n) return str;
  const end = str.slice(0, n + 1).match(/^(.+[.!?])\s/);
  if (end) return end[1];
  return str.slice(0, n).replace(/\s+\S*$/, '') + '…';
};

function summary(body) {
  const text = (body.split(/^#{1,4} (?:Summary|Overview)\s*$/im)[1] || body)
    .replace(/^Bead: .*$/gm, '')
    .trim();
  const first = text
    .split(/\r?\n/)[0]
    .replace(/^[-*] /, '')
    .trim();
  return /^[\p{L}\d]/u.test(first) && !first.includes('://')
    ? trim(first)
    : null;
}

export function latestNote(task) {
  const claim = task.metadata?.claimed_via;
  const claimedAt =
    (claim?.holder === task.assignee && time(claim?.at)) ||
    time(task.started_at);
  const comments = (task.comments || [])
    .filter((c) => c.text?.trim())
    .sort((a, b) => time(b.created_at) - time(a.created_at));
  const recent = comments.find(
    (c) => time(c.created_at) >= claimedAt && c.author === task.assignee
  );
  return { claimedAt, comments, recent };
}

// Repo labels carry a name only. Without a configured owner no PR is read.
function reference(task, comments, owner) {
  if (!/^[\w-][\w.-]*$/.test(owner || '')) return;
  const meta = task.metadata || {};
  const labels = (task.labels || []).filter((l) => l.startsWith('repo:'));
  if (labels.length !== 1) return;
  const name = labels[0].slice(5);
  if (!/^[\w-][\w.-]*$/.test(name)) return;
  const repo = owner + '/' + name;
  if (meta.repo && String(meta.repo).toLowerCase() !== repo.toLowerCase())
    return;
  let number = meta.repair_pr ?? meta.verify_pr ?? meta.pr;
  if (number == null) {
    // A reference in prose is only a candidate. The PR must name the task.
    for (const note of [
      task.close_reason || '',
      ...comments.map((c) => c.text),
      task.notes || ''
    ]) {
      const match = [
        ...note.matchAll(
          /\b(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+)(?:\/pull\/|#)(\d+)\b/gi
        )
      ].find((m) => m[1].toLowerCase() === repo.toLowerCase());
      if (match) {
        number = match[2];
        break;
      }
    }
  }
  if (/^[1-9]\d{0,9}$/.test(String(number)))
    return { repo, number: Number(number) };
}

function checkState(pr) {
  if (pr.state === 'MERGED') return ['Merged', null, 'good'];
  if (pr.state !== 'OPEN') return ['Closed without merge', null, 'quiet'];
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY')
    return [
      'Merge conflict',
      'Resolve the conflict before merging.',
      'warning'
    ];
  if (pr.reviewDecision === 'CHANGES_REQUESTED')
    return ['Changes requested', 'Address the review feedback.', 'warning'];
  const checks = pr.statusCheckRollup || [];
  const failed = [],
    pending = [];
  for (const c of checks) {
    const state = c.conclusion || c.state || c.status;
    const name = trim(c.name || c.context || 'check', 44);
    if (
      [
        'ERROR',
        'FAILURE',
        'CANCELLED',
        'TIMED_OUT',
        'ACTION_REQUIRED',
        'STALE',
        'STARTUP_FAILURE'
      ].includes(state)
    )
      failed.push(name);
    else if (!['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(state))
      pending.push(name);
  }
  if (failed.length)
    return [
      'Checks need attention',
      failed[0] === 'codex-review'
        ? 'Inspect the failed Codex review.'
        : 'Inspect ' +
          failed.slice(0, 2).join(' and ') +
          (failed.length > 2 ? ' and ' + (failed.length - 2) + ' more' : '') +
          '.',
      'warning'
    ];
  if (pending.length)
    return [
      'Checks pending',
      'Waiting for ' +
        pending.slice(0, 2).join(' and ') +
        (pending.length > 2 ? ' and ' + (pending.length - 2) + ' more' : '') +
        '.',
      'normal'
    ];
  if (pr.isDraft) return ['Draft', null, 'quiet'];
  if (pr.reviewDecision === 'REVIEW_REQUIRED')
    return ['Review required', 'Waiting for a review.', 'normal'];
  if (pr.mergeStateStatus === 'BLOCKED')
    return [
      'Merge blocked',
      'Check the remaining merge requirements.',
      'warning'
    ];
  if (pr.mergeStateStatus === 'BEHIND') return ['Behind main', null, 'quiet'];
  if (checks.some((c) => (c.conclusion || c.state) === 'SUCCESS'))
    return ['Checks passed', null, 'good'];
  return ['Open', null, 'normal'];
}

export async function progress(
  task,
  lookup = readPR,
  asks = [],
  owner = process.env.GITHUB_OWNER
) {
  const { claimedAt, comments, recent } = latestNote(task);
  const done = task.status === 'closed';
  const planLine =
    /(?:^[ \t]*|(?<=[.!?])[ \t]+)(?:Next|Up next|Next step):[ \t]*([^\r\n]+)/im;
  const plan = recent?.text.match(planLine)?.[1];
  const update =
    !done && recent
      ? {
          text: trim(
            recent.text
              .replace(planLine, '')
              .replace(
                /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/gi,
                'PR #$1'
              )
          ),
          at: time(recent.created_at)
        }
      : null;
  let pr = null,
    unavailable = false,
    next = null,
    eventAt = update?.at || null;
  const ref = reference(task, comments, owner);
  if (ref) {
    try {
      const info = await lookup(ref.repo, ref.number);
      if (
        info.number === ref.number &&
        info.body
          ?.split(/\r?\n/)
          .some((line) => line.trim() === 'Bead: ' + task.id)
      ) {
        const [label, step, tone] = checkState(info);
        const at = Math.max(
          time(info.mergedAt),
          time(info.updatedAt),
          ...(info.statusCheckRollup || []).map((c) => time(c.completedAt))
        );
        pr = {
          number: ref.number,
          url: 'https://github.com/' + ref.repo + '/pull/' + ref.number,
          label,
          tone,
          at,
          summary: summary(info.body)
        };
        eventAt = Math.max(eventAt || 0, at) || null;
        next = step;
      }
    } catch {
      unavailable = true;
    }
  }
  if (done)
    return {
      pr,
      unavailable,
      update: null,
      next: null,
      outcome: trim(
        (task.close_reason || '').replace(
          /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/gi,
          'PR #$1'
        )
      )
    };
  const ask = asks[0]?.headline;
  const recorded = plan && (!pr || update.at >= pr.at);
  return {
    claimedAt,
    eventAt,
    update,
    pr,
    unavailable,
    next: ask ? trim(ask, 140) : recorded ? trim(plan, 130) : next,
    source: ask
      ? 'Needs you'
      : recorded
        ? 'Next step'
        : next
          ? 'Next check'
          : 'Up next'
  };
}
