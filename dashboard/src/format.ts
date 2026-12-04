const localFmt = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const numberFmt = new Intl.NumberFormat();

export function epochToDate(epochSeconds: number): Date {
  return new Date(epochSeconds * 1000);
}

export function formatLocal(epochSeconds: number): string {
  return localFmt.format(epochToDate(epochSeconds));
}

export function formatUtc(epochSeconds: number): string {
  // e.g. 2026-12-04 06:59:00 UTC
  return `${epochToDate(epochSeconds).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

export function formatNumber(n: number | null | undefined): string {
  return n === null || n === undefined ? '—' : numberFmt.format(n);
}

/** `ratio` is 0..1 (contract: success_rate = success / total). */
export function formatPercent(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(1)}%`;
}

export function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/** `yyyy-mm-dd` from <input type="date"> → epoch seconds at local 00:00:00 of that day. */
export function dateInputToStartEpoch(value: string): number | null {
  const d = parseDateInput(value);
  return d ? Math.floor(d.getTime() / 1000) : null;
}

/** `yyyy-mm-dd` → epoch seconds at local 23:59:59 of that day (inclusive end of day). */
export function dateInputToEndEpoch(value: string): number | null {
  const d = parseDateInput(value);
  if (!d) return null;
  d.setDate(d.getDate() + 1);
  return Math.floor(d.getTime() / 1000) - 1;
}

function parseDateInput(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Local `yyyy-mm-dd` for <input type="date" min=...>. */
export function todayInputValue(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}
