// The line beside the name. It may say nothing is failing only while the
// failure checks are known to be running.
const STALE = 30 * 60_000; // a ten-minute timer, with room for two late runs
export const checksStopped = (checks, now = Date.now()) => now - checks > STALE;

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
  if (checks && checksStopped(checks, now))
    return {
      text: 'Failure checks stopped · ' + time(checks),
      tone: 'warning'
    };
  // No record of a check: say Dibs is live and claim nothing more.
  if (!checks) return { text: 'Dibs live · ' + time(at), tone: 'quiet' };
  // The life ring carries the count, so failures show once.
  return {
    text: (failing ? 'Checked ' : 'Nothing failing · checked ') + time(checks),
    tone: 'quiet'
  };
}
