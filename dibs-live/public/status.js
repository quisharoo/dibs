// The line beside the name. It may say nothing is failing only while the
// failure checks are known to be running.
const STALE = 30 * 60_000; // a ten-minute timer, with room for two late runs

/**
 * @param {{fresh:boolean, connecting:boolean, at:number|null, checks:number|null|undefined, failing:number}} state
 * @param {(ms:number)=>string} time
 * @param {number} [now]
 * @returns {{text:string, tone:'quiet'|'warning'}}
 */
export function statusLine(
  { fresh, connecting, at, checks, failing },
  time,
  now = Date.now()
) {
  if (!fresh)
    return {
      text: at
        ? 'Last update · ' + time(at)
        : connecting
          ? 'Connecting to Dibs'
          : 'Waiting for Dibs',
      tone: 'quiet'
    };
  const stopped = checks && now - checks > STALE;
  const when = stopped
    ? 'checks stopped ' + time(checks)
    : checks
      ? 'checked ' + time(checks)
      : null;
  if (failing)
    return {
      text: failing + ' failing' + (when ? ' · ' + when : ''),
      tone: 'warning'
    };
  if (stopped)
    return {
      text: 'Failure checks stopped · ' + time(checks),
      tone: 'warning'
    };
  // No record of a check: say Dibs is live and claim nothing more.
  return checks
    ? { text: 'Nothing failing · ' + when, tone: 'quiet' }
    : { text: 'Dibs live · ' + time(at), tone: 'quiet' };
}
