const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-](\d{2}):(\d{2}))$/;

const THIRTY_DAY_MONTHS: readonly number[] = [4, 6, 9, 11];

function daysInMonth(year: number, month: number): number {
  if (month !== 2) return THIRTY_DAY_MONTHS.includes(month) ? 30 : 31;
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
}

/** Whether `value` is an ISO-8601 instant with a zone whose every field is in its calendar range. @internal */
export function isIsoInstant(value: unknown): boolean {
  // `Date.parse` rolls an impossible day over (2027-02-30 reads as 2 March), so each written field is held to its calendar range.
  const fields = typeof value === "string" ? ISO_INSTANT.exec(value) : null;
  if (fields === null) return false;
  const numbers = fields.slice(1).map((field) => Number(field ?? 0));
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0, offsetHour = 0, offsetMinute = 0] = numbers;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return false;
  return hour <= 23 && offsetHour <= 23 && [minute, second, offsetMinute].every((field) => field <= 59);
}
