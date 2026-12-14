-- M6: investment distributions (dividends, fees, taxes) append-only evidence.
-- Each distribution carries stable identity, gross/net amounts, withholding
-- (dividend only), and proceeds provenance (historical / funded / linked).
-- Funded distributions post a new income/expense transaction; linked ones
-- reference an existing compatible transaction. Reinvestment adds an acquisition
-- lot (reinvestmentFrom) without fabricating bank movements.
ALTER TABLE panam.investments
  ADD COLUMN distributions jsonb,
  ADD CONSTRAINT investment_distributions_array
    CHECK (jsonb_typeof(distributions) = 'array');

ALTER TABLE panam.transactions
  ADD COLUMN investment_distribution jsonb,
  ADD CONSTRAINT investment_distribution_object
    CHECK (jsonb_typeof(investment_distribution) = 'object');
