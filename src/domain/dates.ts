/**
 * Civil dates and periods — roadmap Phase 1 `domain/dates`, `05` §10.1–§10.3,
 * `09` §7.4.
 *
 * Everything is computed with integer civil-date arithmetic, never with the
 * host time zone or `Date` mutation. The app is single-time-zone by decision:
 * Asia/Kolkata (UTC+05:30, no DST since 1945).
 */

import { invariant } from "@/lib/assert";
import { err, ok, validationError, type Result } from "@/lib/result";

/** `YYYY-MM-DD` in Asia/Kolkata. Lexicographic order equals chronological order. */
export type LocalDate = string;

/** Epoch milliseconds. */
export type Instant = number;

const MS_PER_DAY = 86_400_000;
const IST_OFFSET_MS = 19_800_000; // +05:30

export type DateParts = { year: number; month: number; day: number };

export function daysInMonth(year: number, month: number): number {
  invariant(month >= 1 && month <= 12, "Month must be 1–12");
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Days since 1970-01-01 (Howard Hinnant's `days_from_civil`). */
function daysFromCivil(year: number, month: number, day: number): number {
  const adjustedYear = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(adjustedYear / 400);
  const yearOfEra = adjustedYear - era * 400;
  const monthPrime = month > 2 ? month - 3 : month + 9;
  const dayOfYear = Math.floor((153 * monthPrime + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
}

/** Inverse of `daysFromCivil` (Howard Hinnant's `civil_from_days`). */
function civilFromDays(days: number): DateParts {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const dayOfEra = z - era * 146_097;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36_524) -
      Math.floor(dayOfEra / 146_096)) /
      365,
  );
  const year = yearOfEra + era * 400;
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthPrime = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthPrime + 2) / 5) + 1;
  const month = monthPrime + (monthPrime < 10 ? 3 : -9);
  return { year: year + (month <= 2 ? 1 : 0), month, day };
}

const LOCAL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLocalDate(value: string): boolean {
  const match = LOCAL_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

export function parseLocalDate(value: string): DateParts {
  invariant(isLocalDate(value), `Invalid local date: ${value}`);
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  return { year, month, day };
}

export function makeLocalDate(year: number, month: number, day: number): LocalDate {
  invariant(Number.isInteger(year) && year >= 1 && year <= 9999, "Year out of range");
  invariant(month >= 1 && month <= 12, "Month out of range");
  invariant(day >= 1 && day <= daysInMonth(year, month), "Day out of range for month");
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function localDateFromDays(days: number): LocalDate {
  const { year, month, day } = civilFromDays(days);
  return makeLocalDate(year, month, day);
}

export function daysSinceEpoch(date: LocalDate): number {
  const { year, month, day } = parseLocalDate(date);
  return daysFromCivil(year, month, day);
}

/** Clamps the day when the target month is shorter (Jan 31 + 1 month → Feb 28/29). */
export function addMonths(date: LocalDate, months: number): LocalDate {
  invariant(Number.isInteger(months), "Month offset must be an integer");
  const { year, month, day } = parseLocalDate(date);
  const total = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(total / 12);
  const targetMonth = total - targetYear * 12 + 1;
  return makeLocalDate(
    targetYear,
    targetMonth,
    Math.min(day, daysInMonth(targetYear, targetMonth)),
  );
}

export function addDays(date: LocalDate, days: number): LocalDate {
  invariant(Number.isInteger(days), "Day offset must be an integer");
  return localDateFromDays(daysSinceEpoch(date) + days);
}

export function addYears(date: LocalDate, years: number): LocalDate {
  return addMonths(date, years * 12);
}

export function startOfMonth(date: LocalDate): LocalDate {
  const { year, month } = parseLocalDate(date);
  return makeLocalDate(year, month, 1);
}

export function endOfMonth(date: LocalDate): LocalDate {
  const { year, month } = parseLocalDate(date);
  return makeLocalDate(year, month, daysInMonth(year, month));
}

export function compareLocalDates(a: LocalDate, b: LocalDate): -1 | 0 | 1 {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function isBefore(a: LocalDate, b: LocalDate): boolean {
  return a < b;
}

export function isAfter(a: LocalDate, b: LocalDate): boolean {
  return a > b;
}

export function isOnOrBefore(a: LocalDate, b: LocalDate): boolean {
  return a <= b;
}

export function isWithin(date: LocalDate, start: LocalDate, endExclusive: LocalDate): boolean {
  return date >= start && date < endExclusive;
}

export function minDate(a: LocalDate, b: LocalDate): LocalDate {
  return a <= b ? a : b;
}

export function maxDate(a: LocalDate, b: LocalDate): LocalDate {
  return a >= b ? a : b;
}

export function diffDays(from: LocalDate, to: LocalDate): number {
  return daysSinceEpoch(to) - daysSinceEpoch(from);
}

/** 0 = Sunday … 6 = Saturday, independent of locale. */
export function dayOfWeek(date: LocalDate): number {
  return (((daysSinceEpoch(date) + 4) % 7) + 7) % 7;
}

/** The `YYYY-MM` key used for month grouping. */
export function monthKey(date: LocalDate): string {
  return date.slice(0, 7);
}

export function daysBetweenInclusive(start: LocalDate, endInclusive: LocalDate): number {
  return diffDays(start, endInclusive) + 1;
}

/** Local date of an instant in Asia/Kolkata. */
export function toLocalDate(instant: Instant): LocalDate {
  invariant(Number.isFinite(instant), "Instant must be finite");
  return localDateFromDays(Math.floor((instant + IST_OFFSET_MS) / MS_PER_DAY));
}

/** First millisecond of a local day in Asia/Kolkata. */
export function startOfLocalDayInstant(date: LocalDate): Instant {
  return daysSinceEpoch(date) * MS_PER_DAY - IST_OFFSET_MS;
}

export type SalaryDayMode = "first" | "last" | "custom";

export type PeriodMode = "salaryCycle" | "monthly" | "custom";

/** Inclusive start, exclusive end (`09` §7.4). */
export type Period = {
  start: LocalDate;
  endExclusive: LocalDate;
};

export type PeriodInput =
  | {
      mode: "salaryCycle";
      salaryDayMode: SalaryDayMode;
      /** 1–31; only used by `custom`. */
      salaryDay?: number;
      today: LocalDate;
    }
  | { mode: "monthly"; today: LocalDate }
  | { mode: "custom"; start: LocalDate; end: LocalDate };

/** Resolves the salary day for a given month, clamped to that month's length. */
export function resolveSalaryDay(
  mode: SalaryDayMode,
  configured: number,
  today: LocalDate,
): number {
  const { year, month } = parseLocalDate(today);
  if (mode === "first") return 1;
  if (mode === "last") return daysInMonth(year, month);
  return Math.min(Math.max(Math.trunc(configured), 1), 31);
}

function dateInMonth(date: LocalDate, day: number): LocalDate {
  const { year, month } = parseLocalDate(date);
  return makeLocalDate(year, month, Math.min(Math.max(day, 1), daysInMonth(year, month)));
}

function periodForSalaryCycle(
  salaryDayMode: SalaryDayMode,
  configuredSalaryDay: number,
  today: LocalDate,
): Period {
  const { day } = parseLocalDate(today);
  // `05` §10.1 / `09` §7.4: compare the configured day with today's day
  // number, then clamp it in whichever month the cycle starts.
  const salaryDay = resolveSalaryDay(salaryDayMode, configuredSalaryDay, today);
  const start =
    day < salaryDay
      ? dateInMonth(addMonths(startOfMonth(today), -1), salaryDay)
      : dateInMonth(today, salaryDay);

  return { start, endExclusive: addMonths(start, 1) };
}

export function resolvePeriod(input: PeriodInput): Result<Period> {
  switch (input.mode) {
    case "monthly": {
      const start = startOfMonth(input.today);
      return ok({ start, endExclusive: addMonths(start, 1) });
    }
    case "salaryCycle":
      return ok(periodForSalaryCycle(input.salaryDayMode, input.salaryDay ?? 1, input.today));
    case "custom": {
      if (!isLocalDate(input.start)) {
        return err(validationError("period.start-invalid", "Choose a valid start date."));
      }
      if (!isLocalDate(input.end)) {
        return err(validationError("period.end-invalid", "Choose a valid end date."));
      }
      const endExclusive = addDays(input.end, 1);
      // End before start collapses to an empty period, matching the iOS clamp.
      return ok({ start: input.start, endExclusive: maxDate(input.start, endExclusive) });
    }
    default: {
      const exhaustive: never = input;
      return exhaustive;
    }
  }
}

/** Calendar month containing `date`, as a period. */
export function monthPeriod(date: LocalDate): Period {
  const start = startOfMonth(date);
  return { start, endExclusive: addMonths(start, 1) };
}

/** The `count` calendar months ending with the month before `date`. */
export function previousMonthPeriods(date: LocalDate, count: number): Period[] {
  const periods: Period[] = [];
  const current = startOfMonth(date);
  for (let index = count; index >= 1; index -= 1) {
    const start = addMonths(current, -index);
    periods.push({ start, endExclusive: addMonths(start, 1) });
  }
  return periods;
}

export function periodContains(period: Period, date: LocalDate): boolean {
  return isWithin(date, period.start, period.endExclusive);
}

/**
 * Sample dates for a range: the start, then each step, always ending at the
 * final day (inclusive) so charts do not stop short.
 */
export function sampleDates(
  start: LocalDate,
  endInclusive: LocalDate,
  stepDays: number,
): LocalDate[] {
  invariant(stepDays >= 1, "Sample step must be at least one day");
  if (start > endInclusive) return [];
  const dates: LocalDate[] = [];
  for (let cursor = start; cursor <= endInclusive; cursor = addDays(cursor, stepDays)) {
    dates.push(cursor);
  }
  if (dates[dates.length - 1] !== endInclusive) dates.push(endInclusive);
  return dates;
}

/**
 * Format a due date / flow date string in EN-IN locale, UTC timezone.
 * Identical options used in `dues-screen.tsx` and `flow-screen.tsx`.
 */
export function formatDueDate(date: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}
