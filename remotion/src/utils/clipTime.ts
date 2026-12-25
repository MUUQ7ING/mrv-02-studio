export function parseTime(t: string | number | undefined): number {
  if (typeof t === 'number') {
    return Number.isFinite(t) ? t : 0;
  }
  const clean = String(t ?? '0').trim();
  if (!clean) return 0;
  const parts = clean.split(':');
  if (parts.length === 2) {
    return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
  }
  if (parts.length === 3) {
    return (
      parseInt(parts[0], 10) * 3600 +
      parseInt(parts[1], 10) * 60 +
      parseFloat(parts[2])
    );
  }
  const val = parseFloat(clean);
  return Number.isFinite(val) ? val : 0;
}

export function getSongDurationSecs(start: string | number, end: string | number): number {
  const s = parseTime(start);
  const e = parseTime(end);
  return Math.max(1, e - s);
}
