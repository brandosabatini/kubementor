const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MACROS = {
  '@yearly': 'once a year, at midnight on January 1',
  '@annually': 'once a year, at midnight on January 1',
  '@monthly': 'once a month, at midnight on the 1st',
  '@weekly': 'once a week, at midnight on Sunday',
  '@daily': 'once a day, at midnight',
  '@midnight': 'once a day, at midnight',
  '@hourly': 'once an hour, at minute 0',
};

const pad = (n) => String(n).padStart(2, '0');
const isNum = (s) => /^\d+$/.test(s);

/**
 * Explains a standard 5-field cron expression in plain English. Covers the
 * patterns people actually write; anything else returns null.
 */
export function explainCron(expr) {
  if (typeof expr !== 'string') return null;
  const s = expr.trim();
  if (MACROS[s]) return `Runs ${MACROS[s]}.`;
  const f = s.split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = f;
  const everyDay = dom === '*' && mon === '*';
  let when;
  let m;
  if (min === '*' && hour === '*') when = 'every minute';
  else if ((m = /^\*\/(\d+)$/.exec(min)) && hour === '*') when = `every ${m[1]} minutes`;
  else if (isNum(min) && hour === '*') when = `every hour at minute ${Number(min)}`;
  else if (isNum(min) && (m = /^\*\/(\d+)$/.exec(hour))) when = `every ${m[1]} hours at minute ${Number(min)}`;
  else if (isNum(min) && isNum(hour)) when = `at ${pad(hour)}:${pad(min)}`;
  else if (isNum(min) && /^\d+(,\d+)+$/.test(hour)) when = `at minute ${Number(min)} past hours ${hour.split(',').join(', ')}`;
  else return null;

  let days = '';
  if (dow !== '*') {
    if (isNum(dow) && Number(dow) <= 7) days = ` on ${DAYS[Number(dow) % 7]}s`;
    else if (dow === '1-5') days = ' on weekdays, Monday to Friday';
    else if (dow === '0,6' || dow === '6,0') days = ' on weekends';
    else return null;
  }
  if (dom !== '*') {
    if (!isNum(dom)) return null;
    days += ` on day ${Number(dom)} of the month`;
  }
  if (mon !== '*') {
    if (!isNum(mon)) return null;
    const month = new Date(Date.UTC(2000, Number(mon) - 1, 1)).toLocaleString('en', { month: 'long', timeZone: 'UTC' });
    days += ` in ${month}`;
  }
  const daily = everyDay && dow === '*' && isNum(hour) && isNum(min) ? ' every day' : '';
  return `Runs ${when}${daily}${days}. Times use the cluster’s time zone, usually UTC.`;
}
