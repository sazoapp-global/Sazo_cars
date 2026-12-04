-- Buyer savings with a dealer, and a Finance role (D-194, 4 Dec 2026).
-- Records only: the money stays with the dealer. No interest and no fees. A saving has a goal (the deposit or the
-- full price), takes any amount at any time, and a refund is always the whole amount saved.

-- Finance: sees and records all of a dealer's money (payments, savings, refunds), and works in the dealer console
-- like a salesperson otherwise. Managers keep everything they had.
INSERT INTO iam.roles (code, scope, name) VALUES ('org_finance', 'organisation', 'Finance') ON CONFLICT (code) DO NOTHING;
INSERT INTO iam.permissions (code, description) VALUES
  ('dealer.money.manage', 'See and record all of a dealer''s payments, savings and refunds')
ON CONFLICT (code) DO NOTHING;
INSERT INTO iam.role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM iam.roles r, (VALUES ('dealer.money.manage')) AS p(code) WHERE r.code IN ('org_manager', 'org_finance', 'sazo_admin')
ON CONFLICT DO NOTHING;
INSERT INTO iam.role_permissions (role_id, permission_code)
SELECT r.id, 'dealer.stock.manage' FROM iam.roles r WHERE r.code = 'org_finance'
ON CONFLICT DO NOTHING;

-- A saver's (and an instalment buyer's) National ID number, encrypted like the name and phone.
ALTER TABLE pii.parties ADD COLUMN nin_ciphertext bytea;

-- The lowest first payment that opens a saving (NULL: any amount).
ALTER TABLE dealer.settings ADD COLUMN min_saving_open_ugx bigint CHECK (min_saving_open_ugx > 0);

CREATE TABLE dealer.savings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id     uuid NOT NULL,
  party_id            uuid NOT NULL,                                   -- pii.parties: name, phone and National ID
  stock_item_id       uuid REFERENCES dealer.stock_items(id),          -- the car saved for, held while saving; NULL: car chosen later
  goal_kind           text NOT NULL CHECK (goal_kind IN ('deposit', 'full_price')),
  goal_ugx            bigint NOT NULL CHECK (goal_ugx > 0),
  hoped_by            date,
  channels            text NOT NULL DEFAULT 'both' CHECK (channels IN ('sms', 'whatsapp', 'both')),
  status              text NOT NULL DEFAULT 'saving' CHECK (status IN ('saving', 'refunded', 'sold')),
  plan_id             uuid REFERENCES dealer.payment_plans(id),        -- the sale the saving became
  created_by_user_id  uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  closed_at           timestamptz,
  CHECK ((status = 'saving') = (closed_at IS NULL)),
  CHECK ((status = 'sold') = (plan_id IS NOT NULL))
);
CREATE INDEX ON dealer.savings (organisation_id, created_at DESC);
CREATE UNIQUE INDEX savings_one_per_car ON dealer.savings (stock_item_id) WHERE status = 'saving';

-- Money in and out, never changed: money in (positive), a refund of everything (negative), and the transfer into the
-- sale (negative, the same amount the sale records as paid from savings).
CREATE TABLE dealer.saving_entries (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  saving_id            uuid NOT NULL REFERENCES dealer.savings(id),
  organisation_id      uuid NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('in', 'refund', 'to_sale')),
  amount_ugx           bigint NOT NULL CHECK (amount_ugx <> 0),
  method               text CHECK (method IN ('cash', 'mtn_momo', 'airtel_money', 'bank')),
  paid_on              date NOT NULL,
  reference            text,
  reason               text,
  receipt_no           text NOT NULL,
  recorded_by_user_id  uuid NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, receipt_no),
  CHECK ((amount_ugx > 0) = (kind = 'in')),
  CHECK (kind = 'to_sale' OR method IS NOT NULL),
  CHECK (kind <> 'refund' OR reason IS NOT NULL)
);
CREATE INDEX ON dealer.saving_entries (saving_id, paid_on, created_at);
SELECT platform.append_only('dealer.saving_entries');

-- Each progress message (25, 50, 75, 100 % of the goal) goes once.
CREATE TABLE dealer.saving_milestones (
  saving_id  uuid NOT NULL REFERENCES dealer.savings(id),
  percent    int  NOT NULL CHECK (percent IN (25, 50, 75, 100)),
  sent_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (saving_id, percent)
);

-- The car a saver saves for is held for them: off brokers' lists and not sold to anyone else.
ALTER TABLE dealer.stock_items ADD COLUMN reserved_saving_id uuid REFERENCES dealer.savings(id);

-- A sale made from a saving records the saved money as paid "from savings".
ALTER TABLE dealer.payments DROP CONSTRAINT payments_method_check;
ALTER TABLE dealer.payments ADD CONSTRAINT payments_method_check CHECK (method IN ('cash', 'mtn_momo', 'airtel_money', 'bank', 'savings', 'correction'));

-- Messages go by SMS and WhatsApp.
ALTER TABLE notify.outbound_messages DROP CONSTRAINT outbound_messages_channel_check;
ALTER TABLE notify.outbound_messages ADD CONSTRAINT outbound_messages_channel_check CHECK (channel IN ('sms', 'email', 'whatsapp'));
