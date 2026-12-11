import { describe, expect, it } from "vitest";

import {
  addDays,
  addMonths,
  formatDueDate,
  addYears,
  compareLocalDates,
  dayOfWeek,
  daysBetweenInclusive,
  daysInMonth,
  daysSinceEpoch,
  diffDays,
  endOfMonth,
  isAfter,
  isBefore,
  isLocalDate,
  isOnOrBefore,
  isWithin,
  makeLocalDate,
  maxDate,
  minDate,
  monthKey,
  monthPeriod,
  parseLocalDate,
  periodContains,
  previousMonthPeriods,
  resolvePeriod,
  resolveSalaryDay,
  sampleDates,
  startOfLocalDayInstant,
  startOfMonth,
  toLocalDate,
} from "./dates";

describe("civil date helpers", () => {
  it("knows month lengths including leap years", () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2000, 2)).toBe(29);
    expect(daysInMonth(1900, 2)).toBe(28);
    expect(daysInMonth(2026, 4)).toBe(30);
    expect(daysInMonth(2026, 12)).toBe(31);
    expect(() => daysInMonth(2026, 13)).toThrow();
  });

  it("validates local dates", () => {
    expect(isLocalDate("2026-12-01")).toBe(true);
    expect(isLocalDate("2024-02-29")).toBe(true);
    expect(isLocalDate("2026-02-29")).toBe(false);
    expect(isLocalDate("2026-13-01")).toBe(false);
    expect(isLocalDate("2026-00-01")).toBe(false);
    expect(isLocalDate("2026-1-1")).toBe(false);
    expect(isLocalDate("not-a-date")).toBe(false);
  });

  it("parses and formats without timezone drift", () => {
    expect(parseLocalDate("2026-12-31")).toEqual({ year: 2026, month: 12, day: 31 });
    expect(makeLocalDate(2026, 1, 5)).toBe("2026-01-05");
    expect(() => parseLocalDate("2026-02-29")).toThrow();
    expect(() => makeLocalDate(2026, 2, 29)).toThrow();
    expect(() => makeLocalDate(0, 1, 1)).toThrow();
  });

  it("adds months with clamping and days across boundaries", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
    expect(addMonths("2026-12-31", 1)).toBe("2027-01-31");
    expect(addMonths("2026-12-31", -12)).toBe("2025-12-31");
    expect(addYears("2026-02-28", 1)).toBe("2027-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(() => addMonths("2026-01-01", 1.5)).toThrow();
    expect(() => addDays("2026-01-01", 1.5)).toThrow();
  });

  it("handles month boundaries and comparisons", () => {
    expect(startOfMonth("2026-12-15")).toBe("2026-12-01");
    expect(endOfMonth("2026-02-10")).toBe("2026-02-28");
    expect(endOfMonth("2024-02-10")).toBe("2024-02-29");
    expect(compareLocalDates("2026-12-01", "2026-12-01")).toBe(0);
    expect(compareLocalDates("2026-12-01", "2026-12-02")).toBe(-1);
    expect(compareLocalDates("2026-12-03", "2026-12-02")).toBe(1);
    expect(isBefore("2026-12-01", "2026-12-02")).toBe(true);
    expect(isAfter("2026-12-02", "2026-12-01")).toBe(true);
    expect(isOnOrBefore("2026-12-01", "2026-12-01")).toBe(true);
    expect(isWithin("2026-12-01", "2026-12-01", "2027-01-01")).toBe(true);
    expect(isWithin("2027-01-01", "2026-12-01", "2027-01-01")).toBe(false);
    expect(minDate("2026-12-01", "2026-12-02")).toBe("2026-12-01");
    expect(maxDate("2026-12-01", "2026-12-02")).toBe("2026-12-02");
    expect(diffDays("2026-12-01", "2026-12-08")).toBe(7);
    expect(daysBetweenInclusive("2026-12-01", "2026-12-08")).toBe(8);
    expect(dayOfWeek("2026-12-06")).toBe(0);
    expect(dayOfWeek("2026-12-07")).toBe(1);
    expect(monthKey("2026-12-08")).toBe("2026-12");
  });

  it("converts instants to Asia/Kolkata local dates", () => {
    const start = startOfLocalDayInstant("2026-12-01");
    expect(toLocalDate(start)).toBe("2026-12-01");
    expect(toLocalDate(start - 1)).toBe("2026-11-30");
    expect(toLocalDate(start + 86_400_000)).toBe("2026-12-02");
    expect(daysSinceEpoch("1970-01-01")).toBe(0);
    expect(() => toLocalDate(Number.NaN)).toThrow();
  });
});

describe("salary cycle", () => {
  it("resolves first, last and custom salary days", () => {
    expect(resolveSalaryDay("first", 20, "2026-12-15")).toBe(1);
    expect(resolveSalaryDay("last", 20, "2026-12-15")).toBe(31);
    expect(resolveSalaryDay("last", 20, "2026-02-15")).toBe(28);
    expect(resolveSalaryDay("custom", 0, "2026-12-15")).toBe(1);
    expect(resolveSalaryDay("custom", 99, "2026-12-15")).toBe(31);
    expect(resolveSalaryDay("custom", 20, "2026-12-15")).toBe(20);
  });

  it("starts on the first when today is on or after the salary day", () => {
    expect(
      resolvePeriod({ mode: "salaryCycle", salaryDayMode: "first", today: "2026-12-01" }),
    ).toEqual({ ok: true, value: { start: "2026-12-01", endExclusive: "2027-01-01" } });
  });

  it("rolls back to the previous month before the salary day", () => {
    expect(
      resolvePeriod({
        mode: "salaryCycle",
        salaryDayMode: "custom",
        salaryDay: 20,
        today: "2026-12-19",
      }),
    ).toEqual({ ok: true, value: { start: "2026-11-20", endExclusive: "2026-12-20" } });
    expect(
      resolvePeriod({
        mode: "salaryCycle",
        salaryDayMode: "custom",
        salaryDay: 20,
        today: "2026-12-20",
      }),
    ).toEqual({ ok: true, value: { start: "2026-12-20", endExclusive: "2027-01-20" } });
  });

  it("clamps a custom day in a short month and keeps the previous cycle date", () => {
    expect(
      resolvePeriod({
        mode: "salaryCycle",
        salaryDayMode: "custom",
        salaryDay: 31,
        today: "2026-02-15",
      }),
    ).toEqual({ ok: true, value: { start: "2026-01-31", endExclusive: "2026-02-28" } });
    expect(
      resolvePeriod({
        mode: "salaryCycle",
        salaryDayMode: "custom",
        salaryDay: 31,
        today: "2026-03-15",
      }),
    ).toEqual({ ok: true, value: { start: "2026-02-28", endExclusive: "2026-03-28" } });
  });

  it("uses the last day for the last mode", () => {
    expect(
      resolvePeriod({ mode: "salaryCycle", salaryDayMode: "last", today: "2026-02-28" }),
    ).toEqual({ ok: true, value: { start: "2026-02-28", endExclusive: "2026-03-28" } });
    expect(
      resolvePeriod({ mode: "salaryCycle", salaryDayMode: "last", today: "2026-03-15" }),
    ).toEqual({ ok: true, value: { start: "2026-02-28", endExclusive: "2026-03-28" } });
  });
});

describe("period engine", () => {
  it("returns the calendar month", () => {
    expect(resolvePeriod({ mode: "monthly", today: "2026-12-15" })).toEqual({
      ok: true,
      value: { start: "2026-12-01", endExclusive: "2027-01-01" },
    });
    expect(monthPeriod("2026-12-15")).toEqual({
      start: "2026-12-01",
      endExclusive: "2027-01-01",
    });
  });

  it("includes both custom endpoints and clamps inverted ranges", () => {
    expect(resolvePeriod({ mode: "custom", start: "2026-12-01", end: "2026-12-05" })).toEqual({
      ok: true,
      value: { start: "2026-12-01", endExclusive: "2026-12-06" },
    });
    expect(resolvePeriod({ mode: "custom", start: "2026-12-05", end: "2026-12-01" })).toEqual({
      ok: true,
      value: { start: "2026-12-05", endExclusive: "2026-12-05" },
    });
    expect(resolvePeriod({ mode: "custom", start: "bad", end: "2026-12-01" }).ok).toBe(false);
    expect(resolvePeriod({ mode: "custom", start: "2026-12-01", end: "bad" }).ok).toBe(false);
  });

  it("lists previous months oldest first", () => {
    const periods = previousMonthPeriods("2026-12-15", 3);
    expect(periods.map((period) => period.start)).toEqual([
      "2026-09-01",
      "2026-10-01",
      "2026-11-01",
    ]);
  });

  it("checks membership and samples ranges inclusively", () => {
    const period = { start: "2026-12-01", endExclusive: "2027-01-01" };
    expect(periodContains(period, "2026-12-31")).toBe(true);
    expect(periodContains(period, "2027-01-01")).toBe(false);
    expect(sampleDates("2026-12-01", "2026-12-08", 7)).toEqual(["2026-12-01", "2026-12-08"]);
    expect(sampleDates("2026-12-01", "2026-12-09", 7)).toEqual([
      "2026-12-01",
      "2026-12-08",
      "2026-12-09",
    ]);
    expect(sampleDates("2026-12-09", "2026-12-01", 1)).toEqual([]);
    expect(() => sampleDates("2026-12-01", "2026-12-08", 0)).toThrow();
  });
});


describe("formatDueDate", () => {
  it("formats 2024-01-15 as Monday, 15 January 2024", () => {
    expect(formatDueDate("2024-01-15")).toBe("Monday, 15 January 2024");
  });
  it("formats 2024-06-01 as Saturday, 1 June 2024", () => {
    expect(formatDueDate("2024-06-01")).toBe("Saturday, 1 June 2024");
  });
  it("formats 2024-12-25 as Wednesday, 25 December 2024", () => {
    expect(formatDueDate("2024-12-25")).toBe("Wednesday, 25 December 2024");
  });
  it("throws on invalid date string", () => {
    expect(() => formatDueDate("invalid")).toThrow("Invalid time value");
  });
  it("throws on empty string", () => {
    expect(() => formatDueDate("")).toThrow("Invalid time value");
  });
});
