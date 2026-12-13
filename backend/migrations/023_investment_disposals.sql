-- FIFO evidence shares the existing holding's owner, revision and conflict boundary.
ALTER TABLE panam.investments
  ADD COLUMN disposals jsonb,
  ADD CONSTRAINT investment_disposals_array CHECK (jsonb_typeof(disposals) = 'array');

ALTER TABLE panam.transactions
  ADD COLUMN investment_disposal jsonb,
  ADD CONSTRAINT investment_disposal_object
    CHECK (jsonb_typeof(investment_disposal) = 'object');
