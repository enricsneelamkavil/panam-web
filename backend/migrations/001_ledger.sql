CREATE SCHEMA panam;
CREATE DOMAIN panam.safe_integer AS bigint CHECK (VALUE BETWEEN -9007199254740991 AND 9007199254740991);
CREATE DOMAIN panam.nonnegative_paise AS panam.safe_integer CHECK (VALUE >= 0);
CREATE DOMAIN panam.entity_id AS text CHECK (length(VALUE) > 0);

CREATE TABLE panam.owners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE panam.account_type AS ENUM ('bank', 'cash', 'wallet', 'creditCard');
CREATE TYPE panam.card_network AS ENUM ('visa', 'mastercard', 'rupay', 'amex', 'diners');
CREATE TYPE panam.transaction_type AS ENUM ('income', 'expense', 'selfTransfer', 'refund', 'cashWithdrawal', 'interest', 'dividend', 'taxAndFee', 'adjustment');
CREATE TYPE panam.payment_method AS ENUM ('cash', 'upi', 'card', 'netBanking', 'wallet', 'other');
CREATE TYPE panam.cadence AS ENUM ('daily', 'monthly', 'quarterly', 'halfYearly', 'yearly');
CREATE TYPE panam.instrument_type AS ENUM ('mutualFund', 'stock', 'epf', 'gold', 'silver', 'chitFund', 'recurringDeposit', 'platinum', 'other');
CREATE TYPE panam.lending_kind AS ENUM ('lent', 'repaymentReceived', 'borrowed', 'repaymentMade');
CREATE TYPE panam.card_payment_type AS ENUM ('billPayment', 'cashAdvance');
CREATE TABLE panam.accounts (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  name text NOT NULL,
  type panam.account_type NOT NULL,
  balance_minor panam.safe_integer NOT NULL,
  credit_limit_minor panam.nonnegative_paise,
  statement_day integer,
  due_day integer,
  network panam.card_network,
  annual_fee_minor panam.nonnegative_paise,
  fee_waiver_spend_target_minor panam.nonnegative_paise,
  fee_year_start_date date,
  last_four_digits text,
  statement_fetch_day integer
);

CREATE TABLE panam.categories (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  name text NOT NULL,
  icon text NOT NULL,
  is_preset boolean NOT NULL,
  group_name text,
  color_index integer NOT NULL
);

CREATE TABLE panam.transactions (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  amount_minor panam.safe_integer NOT NULL,
  occurred_at_ms panam.safe_integer NOT NULL,
  local_date date NOT NULL,
  note text NOT NULL,
  type panam.transaction_type NOT NULL,
  merchant_name text,
  account_id panam.entity_id,
  to_account_id panam.entity_id,
  category_id panam.entity_id,
  payment_method panam.payment_method,
  payment_methods_raw text,
  has_additional_payment_methods boolean NOT NULL DEFAULT false,
  upi_app text,
  paid_by_person_id panam.entity_id,
  is_split boolean NOT NULL,
  my_portion_minor panam.nonnegative_paise,
  is_lending_repayment boolean NOT NULL,
  is_card_payment_settlement boolean NOT NULL,
  refunded_transaction_id panam.entity_id,
  CHECK (type = 'adjustment' OR amount_minor >= 0)
);

CREATE TABLE panam.transaction_payment_methods (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  transaction_id panam.entity_id NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  PRIMARY KEY (owner_id, transaction_id, ordinal),
  method panam.payment_method NOT NULL,
  detail text NOT NULL,
  amount_minor panam.nonnegative_paise,
  upi_app text NOT NULL,
  account_id panam.entity_id
);

CREATE TABLE panam.people (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  name text NOT NULL
);

CREATE TABLE panam.lending_entries (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  amount_minor panam.nonnegative_paise NOT NULL,
  occurred_at_ms panam.safe_integer NOT NULL,
  local_date date NOT NULL,
  note text NOT NULL,
  kind panam.lending_kind NOT NULL,
  person_id panam.entity_id,
  linked_transaction_id panam.entity_id,
  source_transaction_id panam.entity_id
);

CREATE TABLE panam.split_allocations (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  amount_minor panam.nonnegative_paise NOT NULL,
  person_id panam.entity_id,
  transaction_id panam.entity_id,
  lending_entry_id panam.entity_id
);

CREATE TABLE panam.recurring_payments (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  name text NOT NULL,
  expected_amount_minor panam.nonnegative_paise NOT NULL,
  cadence panam.cadence NOT NULL,
  start_date date NOT NULL,
  category_id panam.entity_id,
  account_id panam.entity_id,
  is_subscription boolean NOT NULL,
  is_necessary boolean,
  is_active boolean NOT NULL,
  autopay_enabled boolean NOT NULL,
  is_income boolean NOT NULL,
  cancelled_date date,
  is_paused boolean NOT NULL,
  paused_date date,
  person_id panam.entity_id
);

CREATE TABLE panam.recurring_occurrences (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  parent_id panam.entity_id,
  due_date date NOT NULL,
  expected_amount_minor panam.nonnegative_paise NOT NULL,
  actual_amount_minor panam.nonnegative_paise,
  is_paid boolean NOT NULL,
  paid_date date,
  is_bounced boolean NOT NULL,
  bounced_date date,
  linked_transaction_id panam.entity_id
);

CREATE TABLE panam.investments (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  instrument_type panam.instrument_type NOT NULL,
  name text NOT NULL,
  amount_minor panam.nonnegative_paise NOT NULL,
  date date NOT NULL,
  note text NOT NULL,
  account_id panam.entity_id,
  linked_transaction_id panam.entity_id,
  is_recurring boolean NOT NULL,
  is_active boolean NOT NULL,
  is_paused boolean NOT NULL,
  paused_date date,
  cadence panam.cadence,
  autopay_enabled boolean NOT NULL,
  prior_amount_minor panam.nonnegative_paise NOT NULL,
  current_value_minor panam.nonnegative_paise,
  last_valuation_date date,
  upstox_holding_name text
);

CREATE TABLE panam.investment_occurrences (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  parent_id panam.entity_id,
  due_date date NOT NULL,
  expected_amount_minor panam.nonnegative_paise NOT NULL,
  actual_amount_minor panam.nonnegative_paise,
  is_contributed boolean NOT NULL,
  contributed_date date,
  is_bounced boolean NOT NULL,
  bounced_date date,
  is_paused boolean NOT NULL,
  paused_date date,
  linked_transaction_id panam.entity_id
);

CREATE TABLE panam.credit_card_emis (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  name text NOT NULL,
  account_id panam.entity_id,
  principal_amount_minor panam.nonnegative_paise NOT NULL,
  monthly_amount_minor panam.nonnegative_paise NOT NULL,
  tenure_months integer NOT NULL,
  start_date date NOT NULL,
  is_active boolean NOT NULL
);

CREATE TABLE panam.emi_installments (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  parent_id panam.entity_id,
  installment_number integer NOT NULL,
  due_date date NOT NULL,
  amount_minor panam.nonnegative_paise NOT NULL,
  is_paid boolean NOT NULL,
  paid_date date,
  linked_transaction_id panam.entity_id
);

CREATE TABLE panam.loans (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  name text NOT NULL,
  principal_amount_minor panam.nonnegative_paise NOT NULL,
  interest_rate numeric,
  emi_amount_minor panam.nonnegative_paise NOT NULL,
  tenure_months integer NOT NULL,
  start_date date NOT NULL,
  account_id panam.entity_id,
  is_active boolean NOT NULL
);

CREATE TABLE panam.loan_installments (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  parent_id panam.entity_id,
  installment_number integer NOT NULL,
  due_date date NOT NULL,
  amount_minor panam.nonnegative_paise NOT NULL,
  is_paid boolean NOT NULL,
  paid_date date,
  linked_transaction_id panam.entity_id
);

CREATE TABLE panam.card_payments (
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  id panam.entity_id NOT NULL,
  created_at_ms panam.safe_integer NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL,
  deleted_at_ms panam.safe_integer,
  device_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (owner_id, id),
  type panam.card_payment_type NOT NULL,
  amount_minor panam.nonnegative_paise NOT NULL,
  fee_amount_minor panam.nonnegative_paise,
  extra_unlogged_amount_minor panam.nonnegative_paise NOT NULL,
  extra_amount_category_id panam.entity_id,
  date date NOT NULL,
  note text NOT NULL,
  card_id panam.entity_id,
  source_account_id panam.entity_id,
  card_transaction_id panam.entity_id,
  source_transaction_id panam.entity_id,
  fee_transaction_id panam.entity_id
);

ALTER TABLE panam.transactions ADD FOREIGN KEY (owner_id, account_id) REFERENCES panam.accounts(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.transactions ADD FOREIGN KEY (owner_id, to_account_id) REFERENCES panam.accounts(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.transactions ADD FOREIGN KEY (owner_id, category_id) REFERENCES panam.categories(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.transactions ADD FOREIGN KEY (owner_id, paid_by_person_id) REFERENCES panam.people(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.transactions ADD FOREIGN KEY (owner_id, refunded_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.transaction_payment_methods ADD FOREIGN KEY (owner_id, transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.transaction_payment_methods ADD FOREIGN KEY (owner_id, account_id) REFERENCES panam.accounts(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.lending_entries ADD FOREIGN KEY (owner_id, person_id) REFERENCES panam.people(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.lending_entries ADD FOREIGN KEY (owner_id, linked_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.lending_entries ADD FOREIGN KEY (owner_id, source_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.split_allocations ADD FOREIGN KEY (owner_id, person_id) REFERENCES panam.people(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.split_allocations ADD FOREIGN KEY (owner_id, transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.split_allocations ADD FOREIGN KEY (owner_id, lending_entry_id) REFERENCES panam.lending_entries(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.recurring_payments ADD FOREIGN KEY (owner_id, category_id) REFERENCES panam.categories(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.recurring_payments ADD FOREIGN KEY (owner_id, account_id) REFERENCES panam.accounts(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.recurring_payments ADD FOREIGN KEY (owner_id, person_id) REFERENCES panam.people(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.recurring_occurrences ADD FOREIGN KEY (owner_id, parent_id) REFERENCES panam.recurring_payments(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.recurring_occurrences ADD FOREIGN KEY (owner_id, linked_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.investments ADD FOREIGN KEY (owner_id, account_id) REFERENCES panam.accounts(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.investments ADD FOREIGN KEY (owner_id, linked_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.investment_occurrences ADD FOREIGN KEY (owner_id, parent_id) REFERENCES panam.investments(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.investment_occurrences ADD FOREIGN KEY (owner_id, linked_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.credit_card_emis ADD FOREIGN KEY (owner_id, account_id) REFERENCES panam.accounts(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.emi_installments ADD FOREIGN KEY (owner_id, parent_id) REFERENCES panam.credit_card_emis(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.emi_installments ADD FOREIGN KEY (owner_id, linked_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.loans ADD FOREIGN KEY (owner_id, account_id) REFERENCES panam.accounts(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.loan_installments ADD FOREIGN KEY (owner_id, parent_id) REFERENCES panam.loans(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.loan_installments ADD FOREIGN KEY (owner_id, linked_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.card_payments ADD FOREIGN KEY (owner_id, extra_amount_category_id) REFERENCES panam.categories(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.card_payments ADD FOREIGN KEY (owner_id, card_id) REFERENCES panam.accounts(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.card_payments ADD FOREIGN KEY (owner_id, source_account_id) REFERENCES panam.accounts(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.card_payments ADD FOREIGN KEY (owner_id, card_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.card_payments ADD FOREIGN KEY (owner_id, source_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE panam.card_payments ADD FOREIGN KEY (owner_id, fee_transaction_id) REFERENCES panam.transactions(owner_id, id) DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX ON panam.transactions(owner_id, local_date);
CREATE INDEX ON panam.lending_entries(owner_id, local_date);
CREATE INDEX ON panam.recurring_occurrences(owner_id, due_date);
CREATE INDEX ON panam.investments(owner_id, date);
CREATE INDEX ON panam.investment_occurrences(owner_id, due_date);
CREATE INDEX ON panam.emi_installments(owner_id, due_date);
CREATE INDEX ON panam.loan_installments(owner_id, due_date);
CREATE INDEX ON panam.card_payments(owner_id, date);
CREATE INDEX ON panam.transactions(owner_id, account_id);
CREATE INDEX ON panam.transactions(owner_id, to_account_id);
CREATE INDEX ON panam.transactions(owner_id, category_id);
CREATE INDEX ON panam.transactions(owner_id, paid_by_person_id);
CREATE INDEX ON panam.transactions(owner_id, refunded_transaction_id);
CREATE INDEX ON panam.transaction_payment_methods(owner_id, account_id);
CREATE INDEX ON panam.lending_entries(owner_id, person_id);
CREATE INDEX ON panam.lending_entries(owner_id, linked_transaction_id);
CREATE INDEX ON panam.lending_entries(owner_id, source_transaction_id);
CREATE INDEX ON panam.split_allocations(owner_id, person_id);
CREATE INDEX ON panam.split_allocations(owner_id, transaction_id);
CREATE INDEX ON panam.split_allocations(owner_id, lending_entry_id);
CREATE INDEX ON panam.recurring_payments(owner_id, category_id);
CREATE INDEX ON panam.recurring_payments(owner_id, account_id);
CREATE INDEX ON panam.recurring_payments(owner_id, person_id);
CREATE INDEX ON panam.recurring_occurrences(owner_id, parent_id);
CREATE INDEX ON panam.recurring_occurrences(owner_id, linked_transaction_id);
CREATE INDEX ON panam.investments(owner_id, account_id);
CREATE INDEX ON panam.investments(owner_id, linked_transaction_id);
CREATE INDEX ON panam.investment_occurrences(owner_id, parent_id);
CREATE INDEX ON panam.investment_occurrences(owner_id, linked_transaction_id);
CREATE INDEX ON panam.credit_card_emis(owner_id, account_id);
CREATE INDEX ON panam.emi_installments(owner_id, parent_id);
CREATE INDEX ON panam.emi_installments(owner_id, linked_transaction_id);
CREATE INDEX ON panam.loans(owner_id, account_id);
CREATE INDEX ON panam.loan_installments(owner_id, parent_id);
CREATE INDEX ON panam.loan_installments(owner_id, linked_transaction_id);
CREATE INDEX ON panam.card_payments(owner_id, extra_amount_category_id);
CREATE INDEX ON panam.card_payments(owner_id, card_id);
CREATE INDEX ON panam.card_payments(owner_id, source_account_id);
CREATE INDEX ON panam.card_payments(owner_id, card_transaction_id);
CREATE INDEX ON panam.card_payments(owner_id, source_transaction_id);
CREATE INDEX ON panam.card_payments(owner_id, fee_transaction_id);
CREATE TABLE panam.settings (
  owner_id uuid PRIMARY KEY REFERENCES panam.owners(id),
  id text NOT NULL DEFAULT 'app' CHECK (id = 'app'),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  salary_day integer NOT NULL,
  salary_day_mode text CHECK (salary_day_mode IN ('first', 'last', 'custom')) NOT NULL,
  auto_lock_minutes integer NOT NULL,
  biometric_lock_enabled boolean NOT NULL,
  auto_backup_enabled boolean NOT NULL,
  auto_backup_hour integer NOT NULL,
  autopay_hour integer NOT NULL,
  auto_email_fetch_enabled boolean NOT NULL,
  auto_email_fetch_hour integer NOT NULL,
  daily_reminder_enabled boolean NOT NULL,
  daily_reminder_hour integer NOT NULL,
  daily_reminder_minute integer NOT NULL,
  gmail_sender_terms text NOT NULL,
  gmail_statement_sender_terms text NOT NULL,
  gmail_demat_sender_terms text NOT NULL,
  known_upi_apps text NOT NULL,
  dashboard_section_order text[] NOT NULL,
  dashboard_hidden_sections text[] NOT NULL,
  hide_auto_recurring_transactions boolean NOT NULL,
  amounts_hidden boolean NOT NULL,
  category_color_palette_order integer[] NOT NULL,
  timezone text NOT NULL,
  currency text CHECK (currency = 'INR') NOT NULL,
  ai_provider text CHECK (ai_provider IN ('none', 'server', 'byok')) NOT NULL,
  onboarding_completed boolean NOT NULL,
  updated_at_ms panam.safe_integer NOT NULL
);
