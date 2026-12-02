/**
 * Cadence scheduling shared by recurring payments, SIPs, EMIs and loans.
 *
 * Ported from `RecurringOccurrenceGenerator` / `InvestmentOccurrenceGenerator`
 * (`Panam/Models`) and the month arithmetic documented in `05` §7.1, §9 and
 * `09` §7.6. All dates are `LocalDate` values; no clock is read here.
 */

import { invariant } from "@/lib/assert";

import { addDays, addMonths, isAfter, isOnOrBefore, type LocalDate } from "../dates";
import type { Cadence } from "../models/entities";
import { cadenceStepMonths } from "../models/enums";

/** A cadence step as either days (daily) or months. */
export type CadenceStep =
  | { readonly unit: "day"; readonly value: 1 }
  | {
      readonly unit: "month";
      readonly value: 1 | 3 | 6 | 12;
    };

export function cadenceStep(cadence: Cadence): CadenceStep {
  const months = cadenceStepMonths(cadence);
  if (months === 0) return { unit: "day", value: 1 };
  switch (months) {
    case 1:
    case 3:
    case 6:
    case 12:
      return { unit: "month", value: months };
    default:
      invariant(false, `Unsupported cadence step: ${String(months)}`);
  }
}

export function addCadenceStep(date: LocalDate, cadence: Cadence): LocalDate {
  const step = cadenceStep(cadence);
  return step.unit === "day" ? addDays(date, step.value) : addMonths(date, step.value);
}

/**
 * Dates from `startDate` to `horizon` inclusive, stepping by cadence.
 * Existing due dates are skipped by exact `LocalDate` equality, matching the
 * iOS start-of-day comparison. The loop is bounded defensively.
 */
export function occurrenceDates(
  startDate: LocalDate,
  cadence: Cadence,
  horizon: LocalDate,
  existingDueDates: readonly LocalDate[] = [],
): LocalDate[] {
  const existing = new Set(existingDueDates);
  const dates: LocalDate[] = [];
  let cursor = startDate;

  for (let guard = 0; guard < 10_000; guard += 1) {
    if (isAfter(cursor, horizon)) break;
    if (!existing.has(cursor)) dates.push(cursor);
    const next = addCadenceStep(cursor, cadence);
    // `addMonths` clamping can never return a date <= cursor for a positive
    // step, but a defensive guard keeps a malformed cadence from looping.
    invariant(isAfter(next, cursor) || next === cursor, "Cadence did not advance");
    if (next === cursor) break;
    cursor = next;
  }

  return dates;
}

/** All month-start dates for a tenure, due monthly from `startDate`. */
export function monthlyInstallmentDates(startDate: LocalDate, tenureMonths: number): LocalDate[] {
  invariant(Number.isSafeInteger(tenureMonths), "Tenure must be an integer");
  invariant(tenureMonths >= 0, "Tenure must not be negative");
  const dates: LocalDate[] = [];
  for (let index = 0; index < tenureMonths; index += 1) {
    dates.push(addMonths(startDate, index));
  }
  return dates;
}

export function isDueOnOrBefore(date: LocalDate, today: LocalDate): boolean {
  return isOnOrBefore(date, today);
}
