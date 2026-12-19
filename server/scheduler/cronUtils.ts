// Zero-dependency 5-field cron evaluator with IANA timezone support for Node 22

interface CronMatcher {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseCronField(field: string, min: number, max: number, normalizeSevenToZero = false): Set<number> | null {
  const result = new Set<number>();
  const parts = field.split(',');

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) return null;

    const [rangeExpr, stepExpr] = part.split('/');
    if (part.split('/').length > 2) return null;

    let step = 1;
    if (stepExpr !== undefined) {
      if (!/^\d+$/.test(stepExpr)) return null;
      step = Number(stepExpr);
      if (step < 1) return null;
    }

    let start = min;
    let end = max;

    if (rangeExpr !== '*') {
      if (rangeExpr.includes('-')) {
        const bounds = rangeExpr.split('-');
        if (bounds.length !== 2 || !/^\d+$/.test(bounds[0]) || !/^\d+$/.test(bounds[1])) {
          return null;
        }
        start = Number(bounds[0]);
        end = Number(bounds[1]);
        if (start > end) return null;
      } else {
        if (!/^\d+$/.test(rangeExpr)) return null;
        start = Number(rangeExpr);
        end = stepExpr !== undefined ? max : start;
      }
    }

    if (start < min || end > max) return null;

    for (let v = start; v <= end; v += step) {
      result.add(normalizeSevenToZero && v === 7 ? 0 : v);
    }
  }

  return result.size > 0 ? result : null;
}

export function parseCronExpression(expr: string): CronMatcher | null {
  const tokens = expr.trim().split(/\s+/);
  if (tokens.length !== 5) return null;

  const minutes = parseCronField(tokens[0], 0, 59);
  const hours = parseCronField(tokens[1], 0, 23);
  const daysOfMonth = parseCronField(tokens[2], 1, 31);
  const months = parseCronField(tokens[3], 1, 12);
  const daysOfWeek = parseCronField(tokens[4], 0, 7, true);

  if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) {
    return null;
  }

  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domWildcard: tokens[2].trim() === '*',
    dowWildcard: tokens[4].trim() === '*',
  };
}

export function isValidCronExpression(expr: string): boolean {
  return parseCronExpression(expr) !== null;
}

export function normalizeTimezone(tz: string | undefined | null): string {
  const candidate = (tz ?? '').trim() || 'Asia/Riyadh';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return 'UTC';
  }
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dayOfWeek: number;
}

function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = 0;

  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'weekday') dayOfWeek = WEEKDAY_MAP[p.value] ?? 0;
  }

  return { year, month, day, hour, minute, dayOfWeek };
}

function matchesCron(matcher: CronMatcher, zoned: ZonedParts): boolean {
  if (!matcher.minutes.has(zoned.minute)) return false;
  if (!matcher.hours.has(zoned.hour)) return false;
  if (!matcher.months.has(zoned.month)) return false;

  const domMatch = matcher.daysOfMonth.has(zoned.day);
  const dowMatch = matcher.daysOfWeek.has(zoned.dayOfWeek);

  if (!matcher.domWildcard && !matcher.dowWildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

export function computeNextRunDate(
  cronExpression: string,
  fromDate: Date = new Date(),
  rawTimezone?: string | null
): Date | null {
  const matcher = parseCronExpression(cronExpression);
  if (!matcher) return null;

  const timeZone = normalizeTimezone(rawTimezone);
  // Start searching from the next whole minute
  const startMs = Math.floor(fromDate.getTime() / 60_000) * 60_000 + 60_000;
  // Search up to 35 days ahead (~50,400 minutes)
  const maxSteps = 50_400;

  for (let i = 0; i < maxSteps; i++) {
    const candidate = new Date(startMs + i * 60_000);
    if (matchesCron(matcher, getZonedParts(candidate, timeZone))) {
      return candidate;
    }
  }

  return new Date(startMs + 24 * 60 * 60_000);
}

export function getTodayDateKey(rawTimezone?: string | null, date: Date = new Date()): string {
  const tz = normalizeTimezone(rawTimezone);
  const zoned = getZonedParts(date, tz);
  const mm = String(zoned.month).padStart(2, '0');
  const dd = String(zoned.day).padStart(2, '0');
  return `${zoned.year}-${mm}-${dd}`;
}

export function getScheduledWindowKey(jobId: string, anchorDate: Date): string {
  const minuteBucket = Math.floor(anchorDate.getTime() / 60_000) * 60_000;
  return `job:${jobId}:${new Date(minuteBucket).toISOString()}`;
}
