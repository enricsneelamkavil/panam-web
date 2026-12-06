-- B4.2c: staged Gmail statements keep BOTH source message linkage and the shared
-- attachment reference. The 010 CHECK (message_id IS NULL OR attachment_id IS NULL)
-- contradicts backend source() which inserts both for staged attachments.
ALTER TABLE panam.statement_imports DROP CONSTRAINT statement_imports_check;
