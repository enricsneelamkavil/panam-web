-- M7 stores paired, append-only transfer evidence on the existing holdings.
ALTER TABLE panam.investments
  ADD COLUMN transfers jsonb,
  ADD CONSTRAINT investment_transfers_array
    CHECK (jsonb_typeof(transfers) = 'array');
