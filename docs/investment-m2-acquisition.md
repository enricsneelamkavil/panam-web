# M2 investment quantities and acquisition lots

This implements the acquisition foundations in the [investment model plan](investment-model-integration-plan.md), under the ratified MD01–MD13 policies.

## Decimal and money conventions

Units and INR per unit use the same unsigned decimal string format as the values produced by statement extraction. Canonical strings use ASCII digits, a whole part, and an optional decimal point with a nonempty fractional part. Zero is `0`. Normalization trims surrounding whitespace, leading whole-part zeros, and trailing fractional zeros. It rejects signs, grouping separators, exponent notation, and excess digits. Persisted values must already be canonical. Normalization preserves every significant digit.

Both inputs and derived quantity totals allow up to 15 whole digits and 12 fractional digits. The maximum is `999999999999999.999999999999`. Twelve fractional digits leave room beyond the precision used by the existing statement fixtures. A fixed scale makes the bound consistent across the domain and storage. Precision or magnitude outside the bound is rejected. Lot quantities, when confirmed, are positive. A confirmed acquisition price may be zero.

Addition uses integers scaled by 10¹². Multiplication uses the exact integer product at scale 10²⁴. When computing gross, the product is converted to paise once, rounding to the nearest paise with ties rounded up. This matches the existing rounding direction for positive values and avoids rounding NAV or units separately. Direct charges are integer paise and are added after rounding gross. Every monetary total is bounded by 9,007,199,254,740,991 paise. Overflow is rejected before a result is used or stored.

For example, 100 units at ₹50.125 produce ₹5,012.50 gross. With ₹2.50 in direct charges, acquisition cost is ₹5,015.00.

## Holding record

An optional `acquisition` field on `Investment` contains the holding's lots and independent quantity and cost completeness flags. Each lot has an immutable ID within the holding and a confirmed acquisition date. Its units, NAV, explicitly confirmed source gross, and itemized direct charges can be recorded when available. M2 requires source gross to agree with the rounded product when both decimals are supplied. M4 preserves a disagreement with explicit confirmation of either gross before recording the purchase. Where source gross is absent and both decimals are known, gross is derived. A confirmed complete charge list may be empty. Missing or incomplete charge information leaves total lot cost unknown.

Lot quantity and cost totals are derived independently. A complete total requires an explicit completeness flag and the necessary facts for every lot. When only some acquisition history is known, the aggregate reports the sum of known quantities or known full lot costs as partial. When there are no known values and no completeness attestation, the result is unknown. An explicitly confirmed empty holding can have complete zero totals. Legacy rows omit the field and therefore retain unknown acquisition quantity and cost. Contributions and valuations carry their existing meaning.

Future FIFO orders lots within the holding by ascending acquisition date, then by ascending immutable lot ID using ordinal string comparison. An ID tie-break is stable across storage, input order, and devices. A lot ID supplies a tie-break only. It carries no claim about intraday execution time.

## Persistence

Lots share the investment row's account association, ownership, revision, and conflict boundary. A separate table or IndexedDB index is unnecessary while M2 operates on the holding as a whole. PostgreSQL migration `backend/migrations/018_investment_acquisition.sql` adds one nullable JSONB object column within the existing owner-scoped investments table. IndexedDB stores the optional field on the existing record. Workspace publication, hydration, conflict review, and push/pull use the existing investment record. Concurrent material acquisition edits require conflict review.

Native V2 backups carry the full confirmed acquisition record. Existing V1 and V2 files remain readable with absent acquisition history. V1 export retains its legacy format. Use V2 to retain lot data. Compatibility with older application versions reading M2 V2 files has not been verified.

The existing contribution, paid-occurrence, ledger, valuation, return, and account-based net-worth paths do not use acquisition lots. The [investment model plan](investment-model-integration-plan.md) records valuation precedence and M4 purchase posting. Partial-disposal cost allocation, distributions, transfers, advanced demat approval and investment-inclusive net worth remain later milestones.
