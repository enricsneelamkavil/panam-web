export function importReviewProgress(lines: readonly { decision: string | null }[]) {
  if (lines.length === 0) return "empty";
  const pending = lines.filter(({ decision }) => decision === null).length;
  if (pending === lines.length) return "pending";
  if (pending > 0) return "partially-reviewed";
  const ignored = lines.filter(({ decision }) => decision === "ignored").length;
  if (ignored === lines.length) return "ignored";
  if (ignored === 0) return "accepted";
  return "review-complete";
}
