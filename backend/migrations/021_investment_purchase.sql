-- M4 purchase evidence stays in the existing acquisition aggregate.
-- Funded purchases mark their existing transaction with stable holding/lot provenance.
ALTER TABLE panam.transactions
  ADD COLUMN investment_purchase jsonb,
  ADD CONSTRAINT investment_purchase_object
    CHECK (jsonb_typeof(investment_purchase) = 'object');
