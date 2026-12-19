-- ============================================================
-- Phase 3a Stage 1: Document Sequences, Payments Ledger & Manual Folio Charges
-- ============================================================
-- Strictly Stage 1 only (no tax rules, invoices, or credit notes yet):
--   - hotel_settings: front_desk_charge_limit_paise (default 0 = managers only)
--   - property_document_sequences: locked gapless counters per property/doc_kind
--   - payments: append-only ledger (advance, settlement, refund) with idempotency
--     and concurrent over-refund protection via reservation FOR UPDATE lock
--   - folio_charges: positive-only manual charges (damage, other) with required
--     reason, front desk limit check, manager-only void while uninvoiced
--   - reservation_history: extended event types for payments & folio charges
--   - compute_room_charge_paise(...): exact integer parity with lib/reservations/pricing.ts
--   - RPCs: record_payment, add_folio_charge, void_folio_charge, get_reservation_folio

BEGIN;

-- ------------------------------------------------------------
-- 1. HOTEL SETTINGS: FRONT DESK MANUAL CHARGE LIMIT
-- ------------------------------------------------------------

ALTER TABLE public.hotel_settings
  ADD COLUMN front_desk_charge_limit_paise integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT chk_hotel_settings_fd_charge_limit CHECK (
    front_desk_charge_limit_paise BETWEEN 0 AND 100000000
  );

GRANT INSERT (front_desk_charge_limit_paise),
      UPDATE (front_desk_charge_limit_paise)
  ON public.hotel_settings TO authenticated;

-- ------------------------------------------------------------
-- 2. RESERVATION HISTORY: EXTEND EVENT TYPES FOR BILLING TRACE
-- ------------------------------------------------------------

ALTER TABLE public.reservation_history
  DROP CONSTRAINT chk_reservation_history_event,
  ADD CONSTRAINT chk_reservation_history_event CHECK (
    event_type IN (
      'created',
      'cancelled',
      'no_show',
      'details_updated',
      'checked_in',
      'checked_out',
      'guests_updated',
      'room_changed',
      'payment_recorded',
      'charge_added',
      'charge_voided'
    )
  );

-- ------------------------------------------------------------
-- 3. GAPLESS DOCUMENT SEQUENCES (property_document_sequences)
-- ------------------------------------------------------------

CREATE TABLE public.property_document_sequences (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL,
  property_id  uuid NOT NULL,
  doc_kind     text NOT NULL,
  last_seq     bigint NOT NULL DEFAULT 0,
  starting_seq bigint NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_property_document_sequences_key
    UNIQUE (org_id, property_id, doc_kind),
  CONSTRAINT fk_property_document_sequences_property
    FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_doc_seq_kind CHECK (
    doc_kind IN ('invoice', 'credit_note', 'receipt')
  ),
  CONSTRAINT chk_doc_seq_last_nonneg CHECK (last_seq >= 0),
  CONSTRAINT chk_doc_seq_starting_pos CHECK (starting_seq >= 1)
);

CREATE TRIGGER trg_property_document_sequences_updated_at
  BEFORE UPDATE ON public.property_document_sequences
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.guard_property_document_sequences_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'property_document_sequences rows cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT COALESCE(current_setting('hms.allow_doc_seq_write', true) = 'on', false) THEN
    RAISE EXCEPTION 'property_document_sequences can only be updated by document numbering functions'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.org_id IS DISTINCT FROM OLD.org_id
       OR NEW.property_id IS DISTINCT FROM OLD.property_id
       OR NEW.doc_kind IS DISTINCT FROM OLD.doc_kind
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'property_document_sequences key columns are immutable'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.last_seq < OLD.last_seq THEN
      RAISE EXCEPTION 'property_document_sequences last_seq cannot decrease'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_property_document_sequences_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.property_document_sequences
  FOR EACH ROW EXECUTE FUNCTION public.guard_property_document_sequences_write();

CREATE TRIGGER trg_audit_property_document_sequences
  AFTER INSERT OR UPDATE OR DELETE ON public.property_document_sequences
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

ALTER TABLE public.property_document_sequences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.property_document_sequences FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.property_document_sequences TO authenticated;

CREATE POLICY doc_sequences_select ON public.property_document_sequences
  FOR SELECT TO authenticated
  USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

-- Internal-only helper: acquires FOR UPDATE lock on the sequence row inside the
-- caller's transaction so rolled-back calls never skip a number.
CREATE OR REPLACE FUNCTION public.next_property_document_number(
  _org_id      uuid,
  _property_id uuid,
  _doc_kind    text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _prefix   text;
  _seq_row  public.property_document_sequences%ROWTYPE;
  _next_num bigint;
  _num_str  text;
BEGIN
  IF _doc_kind NOT IN ('invoice', 'credit_note', 'receipt') THEN
    RAISE EXCEPTION 'Unsupported document kind: %', _doc_kind
      USING ERRCODE = '22023';
  END IF;

  SELECT
    CASE
      WHEN _doc_kind = 'invoice' THEN COALESCE(NULLIF(btrim(hs.invoice_prefix), ''), 'INV')
      WHEN _doc_kind = 'receipt' THEN COALESCE(NULLIF(btrim(hs.receipt_prefix), ''), 'RCP')
      ELSE 'CN'
    END
  INTO _prefix
  FROM public.hotel_settings AS hs
  WHERE hs.org_id = _org_id
    AND hs.property_id = _property_id;

  IF _prefix IS NULL THEN
    _prefix := CASE
      WHEN _doc_kind = 'invoice' THEN 'INV'
      WHEN _doc_kind = 'receipt' THEN 'RCP'
      ELSE 'CN'
    END;
  END IF;

  PERFORM set_config('hms.allow_doc_seq_write', 'on', true);

  INSERT INTO public.property_document_sequences (
    org_id, property_id, doc_kind, last_seq, starting_seq
  )
  VALUES (_org_id, _property_id, _doc_kind, 0, 1)
  ON CONFLICT (org_id, property_id, doc_kind) DO NOTHING;

  SELECT s.*
  INTO _seq_row
  FROM public.property_document_sequences AS s
  WHERE s.org_id = _org_id
    AND s.property_id = _property_id
    AND s.doc_kind = _doc_kind
  FOR UPDATE;

  _next_num := GREATEST(_seq_row.last_seq + 1, _seq_row.starting_seq);

  UPDATE public.property_document_sequences
  SET last_seq = _next_num
  WHERE id = _seq_row.id;

  PERFORM set_config('hms.allow_doc_seq_write', 'off', true);

  _num_str := CASE
    WHEN _next_num < 1000000 THEN lpad(_next_num::text, 6, '0')
    ELSE _next_num::text
  END;

  RETURN _prefix || '-' || _num_str;
END;
$$;

-- ------------------------------------------------------------
-- 4. APPEND-ONLY PAYMENTS LEDGER (public.payments)
-- ------------------------------------------------------------

CREATE TABLE public.payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL,
  property_id      uuid NOT NULL,
  reservation_id   uuid NOT NULL,
  invoice_id       uuid,
  entry_kind       text NOT NULL,
  payment_method   text NOT NULL,
  amount_paise     integer NOT NULL,
  currency_code    char(3) NOT NULL,
  receipt_number   text,
  reference_no     text,
  note             text,
  received_at      timestamptz NOT NULL DEFAULT now(),
  received_by      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  idempotency_key  text NOT NULL,
  idempotency_hash text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT fk_payments_property
    FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_payments_reservation
    FOREIGN KEY (org_id, property_id, reservation_id)
    REFERENCES public.reservations(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_payments_entry_kind CHECK (
    entry_kind IN ('advance', 'settlement', 'refund')
  ),
  CONSTRAINT chk_payments_method CHECK (
    payment_method IN ('cash', 'upi', 'card', 'bank_transfer', 'other')
  ),
  CONSTRAINT chk_payments_amount_pos CHECK (
    amount_paise > 0 AND amount_paise <= 100000000
  ),
  CONSTRAINT chk_payments_currency CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_payments_receipt_by_kind CHECK (
    (entry_kind IN ('advance', 'settlement')
      AND receipt_number IS NOT NULL
      AND char_length(btrim(receipt_number)) BETWEEN 3 AND 40)
    OR
    (entry_kind = 'refund' AND receipt_number IS NULL)
  ),
  CONSTRAINT chk_payments_reference_len CHECK (
    reference_no IS NULL
    OR (char_length(btrim(reference_no)) > 0 AND char_length(reference_no) <= 80)
  ),
  CONSTRAINT chk_payments_note_by_kind CHECK (
    (entry_kind = 'refund'
      AND note IS NOT NULL
      AND char_length(btrim(note)) > 0
      AND char_length(note) <= 300)
    OR
    (entry_kind <> 'refund'
      AND (note IS NULL OR (char_length(btrim(note)) > 0 AND char_length(note) <= 300)))
  ),
  CONSTRAINT chk_payments_idemp_len CHECK (
    char_length(btrim(idempotency_key)) BETWEEN 16 AND 128
  ),
  CONSTRAINT chk_payments_idemp_hash CHECK (idempotency_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX uq_payments_prop_idempotency
  ON public.payments (org_id, property_id, idempotency_key);

CREATE UNIQUE INDEX uq_payments_prop_receipt
  ON public.payments (org_id, property_id, receipt_number)
  WHERE receipt_number IS NOT NULL;

CREATE INDEX idx_payments_prop_res_received
  ON public.payments (org_id, property_id, reservation_id, received_at);

CREATE OR REPLACE FUNCTION public.guard_payments_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT COALESCE(current_setting('hms.allow_payments_insert', true) = 'on', false) THEN
    RAISE EXCEPTION 'payments rows can only be created via record_payment()'
      USING ERRCODE = '42501';
  END IF;

  NEW.received_at := now();
  NEW.created_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.received_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_payments_guard_insert
  BEFORE INSERT ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.guard_payments_insert();

CREATE OR REPLACE FUNCTION public.prevent_payments_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'payments ledger is append-only and cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_payments_immutable
  BEFORE UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_payments_mutation();

-- Privacy-safe audit trigger for payments: omits idempotency_key & idempotency_hash
CREATE OR REPLACE FUNCTION public.audit_payment_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _clean jsonb;
BEGIN
  _clean := to_jsonb(NEW) - 'idempotency_key' - 'idempotency_hash';

  INSERT INTO public.audit_logs (
    org_id,
    property_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  VALUES (
    NEW.org_id,
    NEW.property_id,
    auth.uid(),
    'payments.created',
    'payments',
    NEW.id,
    jsonb_build_object('after', _clean)
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_payments
  AFTER INSERT ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.audit_payment_changes();

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.payments FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  org_id,
  property_id,
  reservation_id,
  invoice_id,
  entry_kind,
  payment_method,
  amount_paise,
  currency_code,
  receipt_number,
  reference_no,
  note,
  received_at,
  received_by,
  created_at
) ON public.payments TO authenticated;

CREATE POLICY payments_select ON public.payments
  FOR SELECT TO authenticated
  USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

-- ------------------------------------------------------------
-- 5. MANUAL FOLIO CHARGES (public.folio_charges)
-- ------------------------------------------------------------

CREATE TABLE public.folio_charges (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL,
  property_id         uuid NOT NULL,
  reservation_id      uuid NOT NULL,
  reservation_room_id uuid,
  charge_kind         text NOT NULL,
  description         text NOT NULL,
  reason              text NOT NULL,
  amount_paise        integer NOT NULL,
  invoice_id          uuid,
  is_voided           boolean NOT NULL DEFAULT false,
  void_reason         text,
  voided_by           uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  voided_at           timestamptz,
  created_by          uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by          uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  idempotency_key     text NOT NULL,
  idempotency_hash    text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT fk_folio_charges_property
    FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_folio_charges_reservation
    FOREIGN KEY (org_id, property_id, reservation_id)
    REFERENCES public.reservations(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_folio_charges_res_room
    FOREIGN KEY (org_id, property_id, reservation_room_id)
    REFERENCES public.reservation_rooms(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_folio_charges_kind CHECK (charge_kind IN ('damage', 'other')),
  CONSTRAINT chk_folio_charges_desc_len CHECK (
    char_length(btrim(description)) > 0 AND char_length(description) <= 200
  ),
  CONSTRAINT chk_folio_charges_reason_len CHECK (
    char_length(btrim(reason)) > 0 AND char_length(reason) <= 300
  ),
  CONSTRAINT chk_folio_charges_amount_pos CHECK (
    amount_paise > 0 AND amount_paise <= 100000000
  ),
  CONSTRAINT chk_folio_charges_void_state CHECK (
    (is_voided = false AND void_reason IS NULL AND voided_by IS NULL AND voided_at IS NULL)
    OR
    (is_voided = true
      AND void_reason IS NOT NULL
      AND char_length(btrim(void_reason)) > 0
      AND char_length(void_reason) <= 300
      AND voided_by IS NOT NULL
      AND voided_at IS NOT NULL)
  ),
  CONSTRAINT chk_folio_charges_idemp_len CHECK (
    char_length(btrim(idempotency_key)) BETWEEN 16 AND 128
  ),
  CONSTRAINT chk_folio_charges_idemp_hash CHECK (idempotency_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX uq_folio_charges_prop_idempotency
  ON public.folio_charges (org_id, property_id, idempotency_key);

CREATE INDEX idx_folio_charges_prop_res_created
  ON public.folio_charges (org_id, property_id, reservation_id, created_at);

CREATE TRIGGER trg_folio_charges_updated_at
  BEFORE UPDATE ON public.folio_charges
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.guard_folio_charges_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'folio_charges rows cannot be deleted; use void_folio_charge()'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT COALESCE(current_setting('hms.allow_folio_write', true) = 'on', false) THEN
      RAISE EXCEPTION 'folio_charges can only be added via add_folio_charge()'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.reservation_room_id IS NOT NULL THEN
      PERFORM 1
      FROM public.reservation_rooms AS rr
      WHERE rr.org_id = NEW.org_id
        AND rr.property_id = NEW.property_id
        AND rr.reservation_id = NEW.reservation_id
        AND rr.id = NEW.reservation_room_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'folio_charges.reservation_room_id must belong to the same reservation'
          USING ERRCODE = '23503';
      END IF;
    END IF;
    NEW.created_at := now();
    NEW.updated_at := now();
    IF auth.uid() IS NOT NULL THEN
      NEW.created_by := auth.uid();
      NEW.updated_by := auth.uid();
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE path: either linking invoice_id (Stage 2 flagged path) or manager voiding (void_folio_charge)
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.reservation_id IS DISTINCT FROM OLD.reservation_id
     OR NEW.reservation_room_id IS DISTINCT FROM OLD.reservation_room_id
     OR NEW.charge_kind IS DISTINCT FROM OLD.charge_kind
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.amount_paise IS DISTINCT FROM OLD.amount_paise
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.idempotency_hash IS DISTINCT FROM OLD.idempotency_hash
  THEN
    RAISE EXCEPTION 'folio_charges amount, description, reason, and tenant links are immutable'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    IF NOT COALESCE(current_setting('hms.allow_folio_invoice_link', true) = 'on', false) THEN
      RAISE EXCEPTION 'folio_charges.invoice_id can only be set by invoice issuance'
        USING ERRCODE = '42501';
    END IF;
    IF OLD.invoice_id IS NOT NULL THEN
      RAISE EXCEPTION 'folio_charges.invoice_id cannot be reassigned once locked'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.is_voided IS DISTINCT FROM OLD.is_voided
     OR NEW.void_reason IS DISTINCT FROM OLD.void_reason
     OR NEW.voided_by IS DISTINCT FROM OLD.voided_by
     OR NEW.voided_at IS DISTINCT FROM OLD.voided_at
  THEN
    IF NOT COALESCE(current_setting('hms.allow_folio_write', true) = 'on', false) THEN
      RAISE EXCEPTION 'folio_charges can only be voided via void_folio_charge()'
        USING ERRCODE = '42501';
    END IF;
    IF OLD.invoice_id IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot void a charge that is already attached to an invoice'
        USING ERRCODE = 'P0001';
    END IF;
    IF OLD.is_voided = true THEN
      RAISE EXCEPTION 'Folio charge is already voided'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_folio_charges_guard_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.folio_charges
  FOR EACH ROW EXECUTE FUNCTION public.guard_folio_charges_write();

-- Privacy-safe audit trigger for folio_charges: omits idempotency_key & idempotency_hash
CREATE OR REPLACE FUNCTION public.audit_folio_charge_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _meta jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    _meta := jsonb_build_object(
      'after', to_jsonb(NEW) - 'idempotency_key' - 'idempotency_hash'
    );
  ELSE
    _meta := jsonb_build_object(
      'before', to_jsonb(OLD) - 'idempotency_key' - 'idempotency_hash',
      'after', to_jsonb(NEW) - 'idempotency_key' - 'idempotency_hash'
    );
  END IF;

  INSERT INTO public.audit_logs (
    org_id,
    property_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  VALUES (
    NEW.org_id,
    NEW.property_id,
    auth.uid(),
    CASE WHEN TG_OP = 'INSERT' THEN 'folio_charges.created' ELSE 'folio_charges.updated' END,
    'folio_charges',
    NEW.id,
    _meta
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_folio_charges
  AFTER INSERT OR UPDATE ON public.folio_charges
  FOR EACH ROW EXECUTE FUNCTION public.audit_folio_charge_changes();

ALTER TABLE public.folio_charges ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.folio_charges FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  org_id,
  property_id,
  reservation_id,
  reservation_room_id,
  charge_kind,
  description,
  reason,
  amount_paise,
  invoice_id,
  is_voided,
  void_reason,
  voided_by,
  voided_at,
  created_by,
  updated_by,
  created_at,
  updated_at
) ON public.folio_charges TO authenticated;

CREATE POLICY folio_charges_select ON public.folio_charges
  FOR SELECT TO authenticated
  USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

-- ------------------------------------------------------------
-- 6. ROOM CHARGE PRICING FUNCTION (EXACT PARITY WITH pricing.ts)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.compute_room_charge_paise(
  _days                    integer,
  _rate_per_24h_paise      integer,
  _extra_adult_rate_paise  integer,
  _extra_child_rate_paise  integer,
  _base_occupancy_snapshot integer,
  _adults                  integer,
  _children                integer
)
RETURNS TABLE (
  out_days                     integer,
  out_base_room_charge_paise   bigint,
  out_extra_adults             integer,
  out_extra_children           integer,
  out_extra_adult_charge_paise bigint,
  out_extra_child_charge_paise bigint,
  out_per_24h_total_paise      bigint,
  out_total_before_tax_paise   bigint,
  out_tax_label                text
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  _extra_adults         integer;
  _remaining_base_slots integer;
  _extra_children       integer;
  _per_24h              bigint;
  _base_charge          bigint;
  _extra_adult_charge   bigint;
  _extra_child_charge   bigint;
  _total                bigint;
BEGIN
  IF _days IS NULL OR _days < 1 OR _days > 90 THEN
    RAISE EXCEPTION 'days must be an integer between 1 and 90' USING ERRCODE = '22023';
  END IF;
  IF _rate_per_24h_paise IS NULL OR _rate_per_24h_paise < 0 THEN
    RAISE EXCEPTION 'rate_per_24h_paise must be non-negative' USING ERRCODE = '22023';
  END IF;
  IF _extra_adult_rate_paise IS NULL OR _extra_adult_rate_paise < 0 THEN
    RAISE EXCEPTION 'extra_adult_rate_paise must be non-negative' USING ERRCODE = '22023';
  END IF;
  IF _extra_child_rate_paise IS NULL OR _extra_child_rate_paise < 0 THEN
    RAISE EXCEPTION 'extra_child_rate_paise must be non-negative' USING ERRCODE = '22023';
  END IF;
  IF _base_occupancy_snapshot IS NULL OR _base_occupancy_snapshot < 1 THEN
    RAISE EXCEPTION 'base_occupancy_snapshot must be positive' USING ERRCODE = '22023';
  END IF;
  IF _adults IS NULL OR _adults < 0 OR _children IS NULL OR _children < 0 THEN
    RAISE EXCEPTION 'adults and children must be non-negative' USING ERRCODE = '22023';
  END IF;
  IF _adults < 1 AND _children < 1 THEN
    RAISE EXCEPTION 'At least 1 occupant is required' USING ERRCODE = '22023';
  END IF;

  _extra_adults := GREATEST(0, _adults - _base_occupancy_snapshot);
  _remaining_base_slots := GREATEST(0, _base_occupancy_snapshot - _adults);
  _extra_children := GREATEST(0, _children - _remaining_base_slots);

  _per_24h := _rate_per_24h_paise::bigint
    + (_extra_adults::bigint * _extra_adult_rate_paise::bigint)
    + (_extra_children::bigint * _extra_child_rate_paise::bigint);

  _base_charge := _days::bigint * _rate_per_24h_paise::bigint;
  _extra_adult_charge := _days::bigint * _extra_adults::bigint * _extra_adult_rate_paise::bigint;
  _extra_child_charge := _days::bigint * _extra_children::bigint * _extra_child_rate_paise::bigint;
  _total := _days::bigint * _per_24h;

  RETURN QUERY
  SELECT
    _days AS out_days,
    _base_charge AS out_base_room_charge_paise,
    _extra_adults AS out_extra_adults,
    _extra_children AS out_extra_children,
    _extra_adult_charge AS out_extra_adult_charge_paise,
    _extra_child_charge AS out_extra_child_charge_paise,
    _per_24h AS out_per_24h_total_paise,
    _total AS out_total_before_tax_paise,
    'before tax'::text AS out_tax_label;
END;
$$;

-- ------------------------------------------------------------
-- 7. RPC: record_payment
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_payment(
  _reservation_id  uuid,
  _entry_kind      text,
  _payment_method  text,
  _amount_paise    integer,
  _idempotency_key text,
  _reference_no    text DEFAULT NULL,
  _note            text DEFAULT NULL,
  _invoice_id      uuid DEFAULT NULL
)
RETURNS TABLE (
  out_payment_id     uuid,
  out_entry_kind     text,
  out_payment_method text,
  out_amount_paise   integer,
  out_currency_code  text,
  out_receipt_number text,
  out_received_at    timestamptz,
  out_was_replay     boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id       uuid := auth.uid();
  _res           public.reservations%ROWTYPE;
  _prop          public.properties%ROWTYPE;
  _role          text;
  _clean_key     text;
  _clean_ref     text;
  _clean_note    text;
  _payload_hash  text;
  _existing_pay  public.payments%ROWTYPE;
  _net_paid      bigint;
  _receipt_no    text := NULL;
  _inserted_pay  public.payments%ROWTYPE;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  _clean_key := btrim(COALESCE(_idempotency_key, ''));
  IF char_length(_clean_key) < 16 OR char_length(_clean_key) > 128 THEN
    RAISE EXCEPTION 'Valid payment idempotency key (16-128 chars) is required'
      USING ERRCODE = '22023';
  END IF;

  IF _entry_kind NOT IN ('advance', 'settlement', 'refund') THEN
    RAISE EXCEPTION 'Invalid payment entry_kind' USING ERRCODE = '22023';
  END IF;

  IF _payment_method NOT IN ('cash', 'upi', 'card', 'bank_transfer', 'other') THEN
    RAISE EXCEPTION 'Invalid payment_method' USING ERRCODE = '22023';
  END IF;

  IF _amount_paise IS NULL OR _amount_paise <= 0 OR _amount_paise > 100000000 THEN
    RAISE EXCEPTION 'Payment amount must be between 1 and 100000000 paise'
      USING ERRCODE = '22023';
  END IF;

  _clean_ref := NULLIF(btrim(COALESCE(_reference_no, '')), '');
  IF _clean_ref IS NOT NULL AND char_length(_clean_ref) > 80 THEN
    RAISE EXCEPTION 'Reference number must be 80 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  _clean_note := NULLIF(btrim(COALESCE(_note, '')), '');
  IF _entry_kind = 'refund' AND _clean_note IS NULL THEN
    RAISE EXCEPTION 'A note/reason is required when recording a refund'
      USING ERRCODE = '22023';
  END IF;
  IF _clean_note IS NOT NULL AND char_length(_clean_note) > 300 THEN
    RAISE EXCEPTION 'Payment note must be 300 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  IF _invoice_id IS NOT NULL THEN
    RAISE EXCEPTION 'invoice_id linking is not available until Stage 2 invoices'
      USING ERRCODE = '22023';
  END IF;

  -- Lock the reservation row FIRST so concurrent refunds serialize cleanly
  SELECT r.*
  INTO _res
  FROM public.reservations AS r
  WHERE r.id = _reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or reservation not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_res.org_id, _res.property_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk') THEN
    RAISE EXCEPTION 'Access denied or reservation not found' USING ERRCODE = '42501';
  END IF;

  IF _entry_kind = 'refund' AND _role NOT IN ('owner', 'org_admin', 'property_manager') THEN
    RAISE EXCEPTION 'Only Owner, Org Admin, or Property Manager can record refunds'
      USING ERRCODE = '42501';
  END IF;

  _payload_hash := encode(
    sha256(
      convert_to(
        concat_ws(
          '|',
          _res.id::text,
          _entry_kind,
          _payment_method,
          _amount_paise::text,
          COALESCE(_clean_ref, ''),
          COALESCE(_clean_note, ''),
          COALESCE(_invoice_id::text, '')
        ),
        'UTF8'
      )
    ),
    'hex'
  );

  PERFORM pg_advisory_xact_lock(
    hashtext(_res.org_id::text || ':' || _res.property_id::text || ':pay:' || _clean_key)
  );

  SELECT p.*
  INTO _existing_pay
  FROM public.payments AS p
  WHERE p.org_id = _res.org_id
    AND p.property_id = _res.property_id
    AND p.idempotency_key = _clean_key;

  IF FOUND THEN
    IF _existing_pay.reservation_id <> _res.id THEN
      RAISE EXCEPTION 'Payment idempotency key already used for a different reservation'
        USING ERRCODE = '23505';
    END IF;
    IF _existing_pay.idempotency_hash <> _payload_hash THEN
      RAISE EXCEPTION 'Payment idempotency key already used with different details'
        USING ERRCODE = '23505';
    END IF;

    RETURN QUERY
    SELECT
      _existing_pay.id AS out_payment_id,
      _existing_pay.entry_kind AS out_entry_kind,
      _existing_pay.payment_method AS out_payment_method,
      _existing_pay.amount_paise AS out_amount_paise,
      _existing_pay.currency_code::text AS out_currency_code,
      _existing_pay.receipt_number AS out_receipt_number,
      _existing_pay.received_at AS out_received_at,
      true AS out_was_replay;
    RETURN;
  END IF;

  SELECT pr.*
  INTO _prop
  FROM public.properties AS pr
  WHERE pr.org_id = _res.org_id
    AND pr.id = _res.property_id
    AND pr.is_active = true
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot record payments for an inactive property'
      USING ERRCODE = 'P0001';
  END IF;

  IF _entry_kind IN ('advance', 'settlement') AND _res.status IN ('cancelled', 'no_show') THEN
    RAISE EXCEPTION 'Cannot record advance or settlement on a % reservation', _res.status
      USING ERRCODE = 'P0001';
  END IF;

  IF _entry_kind = 'advance' AND _res.status NOT IN ('reserved', 'checked_in') THEN
    RAISE EXCEPTION 'Advances can only be recorded while reserved or checked_in'
      USING ERRCODE = 'P0001';
  END IF;

  IF _entry_kind = 'refund' THEN
    SELECT COALESCE(
      SUM(
        CASE
          WHEN py.entry_kind IN ('advance', 'settlement') THEN py.amount_paise::bigint
          ELSE -(py.amount_paise::bigint)
        END
      ),
      0
    )
    INTO _net_paid
    FROM public.payments AS py
    WHERE py.org_id = _res.org_id
      AND py.property_id = _res.property_id
      AND py.reservation_id = _res.id;

    IF _amount_paise::bigint > _net_paid THEN
      RAISE EXCEPTION 'Refund amount exceeds net paid balance (% paise available)', _net_paid
        USING ERRCODE = 'P0001';
    END IF;
  ELSE
    _receipt_no := public.next_property_document_number(
      _res.org_id,
      _res.property_id,
      'receipt'
    );
  END IF;

  PERFORM set_config('hms.allow_payments_insert', 'on', true);

  INSERT INTO public.payments (
    org_id,
    property_id,
    reservation_id,
    invoice_id,
    entry_kind,
    payment_method,
    amount_paise,
    currency_code,
    receipt_number,
    reference_no,
    note,
    received_by,
    idempotency_key,
    idempotency_hash
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    NULL,
    _entry_kind,
    _payment_method,
    _amount_paise,
    _prop.currency_code,
    _receipt_no,
    _clean_ref,
    _clean_note,
    _user_id,
    _clean_key,
    _payload_hash
  )
  RETURNING * INTO _inserted_pay;

  PERFORM set_config('hms.allow_payments_insert', 'off', true);

  INSERT INTO public.reservation_history (
    org_id, property_id, reservation_id, event_type,
    from_status, to_status, reason, details, actor_user_id
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    'payment_recorded',
    _res.status,
    _res.status,
    _clean_note,
    jsonb_build_object(
      'payment_id', _inserted_pay.id,
      'entry_kind', _inserted_pay.entry_kind,
      'payment_method', _inserted_pay.payment_method,
      'amount_paise', _inserted_pay.amount_paise,
      'receipt_number', _inserted_pay.receipt_number
    ),
    _user_id
  );

  RETURN QUERY
  SELECT
    _inserted_pay.id AS out_payment_id,
    _inserted_pay.entry_kind AS out_entry_kind,
    _inserted_pay.payment_method AS out_payment_method,
    _inserted_pay.amount_paise AS out_amount_paise,
    _inserted_pay.currency_code::text AS out_currency_code,
    _inserted_pay.receipt_number AS out_receipt_number,
    _inserted_pay.received_at AS out_received_at,
    false AS out_was_replay;
END;
$$;

-- ------------------------------------------------------------
-- 8. RPC: add_folio_charge & void_folio_charge
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.add_folio_charge(
  _reservation_id      uuid,
  _charge_kind         text,
  _description         text,
  _amount_paise        integer,
  _reason              text,
  _idempotency_key     text,
  _reservation_room_id uuid DEFAULT NULL
)
RETURNS TABLE (
  out_charge_id    uuid,
  out_charge_kind  text,
  out_description  text,
  out_amount_paise integer,
  out_reason       text,
  out_created_at   timestamptz,
  out_was_replay   boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id             uuid := auth.uid();
  _res                 public.reservations%ROWTYPE;
  _role                text;
  _clean_desc          text;
  _clean_rsn           text;
  _clean_key           text;
  _payload_hash        text;
  _existing_fc         public.folio_charges%ROWTYPE;
  _fd_limit            integer := 0;
  _existing_active_sum bigint := 0;
  _inserted_fc         public.folio_charges%ROWTYPE;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  _clean_key := btrim(COALESCE(_idempotency_key, ''));
  IF char_length(_clean_key) < 16 OR char_length(_clean_key) > 128 THEN
    RAISE EXCEPTION 'Valid charge idempotency key (16-128 chars) is required'
      USING ERRCODE = '22023';
  END IF;

  IF _charge_kind NOT IN ('damage', 'other') THEN
    RAISE EXCEPTION 'Manual charge kind must be damage or other' USING ERRCODE = '22023';
  END IF;

  _clean_desc := NULLIF(btrim(COALESCE(_description, '')), '');
  IF _clean_desc IS NULL OR char_length(_clean_desc) > 200 THEN
    RAISE EXCEPTION 'Charge description (1-200 chars) is required' USING ERRCODE = '22023';
  END IF;

  _clean_rsn := NULLIF(btrim(COALESCE(_reason, '')), '');
  IF _clean_rsn IS NULL OR char_length(_clean_rsn) > 300 THEN
    RAISE EXCEPTION 'Charge reason (1-300 chars) is required' USING ERRCODE = '22023';
  END IF;

  IF _amount_paise IS NULL OR _amount_paise <= 0 OR _amount_paise > 100000000 THEN
    RAISE EXCEPTION 'Charge amount must be between 1 and 100000000 paise'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.*
  INTO _res
  FROM public.reservations AS r
  WHERE r.id = _reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or reservation not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_res.org_id, _res.property_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk') THEN
    RAISE EXCEPTION 'Access denied or reservation not found' USING ERRCODE = '42501';
  END IF;

  _payload_hash := encode(
    sha256(
      convert_to(
        concat_ws(
          '|',
          _res.id::text,
          _charge_kind,
          _clean_desc,
          _amount_paise::text,
          _clean_rsn,
          COALESCE(_reservation_room_id::text, '')
        ),
        'UTF8'
      )
    ),
    'hex'
  );

  PERFORM pg_advisory_xact_lock(
    hashtext(_res.org_id::text || ':' || _res.property_id::text || ':fc:' || _clean_key)
  );

  SELECT fc.*
  INTO _existing_fc
  FROM public.folio_charges AS fc
  WHERE fc.org_id = _res.org_id
    AND fc.property_id = _res.property_id
    AND fc.idempotency_key = _clean_key;

  IF FOUND THEN
    IF _existing_fc.reservation_id <> _res.id THEN
      RAISE EXCEPTION 'Charge idempotency key already used for a different reservation'
        USING ERRCODE = '23505';
    END IF;
    IF _existing_fc.idempotency_hash <> _payload_hash THEN
      RAISE EXCEPTION 'Charge idempotency key already used with different details'
        USING ERRCODE = '23505';
    END IF;

    RETURN QUERY
    SELECT
      _existing_fc.id AS out_charge_id,
      _existing_fc.charge_kind AS out_charge_kind,
      _existing_fc.description AS out_description,
      _existing_fc.amount_paise AS out_amount_paise,
      _existing_fc.reason AS out_reason,
      _existing_fc.created_at AS out_created_at,
      true AS out_was_replay;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.properties AS p
  WHERE p.org_id = _res.org_id
    AND p.id = _res.property_id
    AND p.is_active = true
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot add charges for an inactive property' USING ERRCODE = 'P0001';
  END IF;

  IF _res.status IN ('cancelled', 'no_show') THEN
    RAISE EXCEPTION 'Cannot add charges to a % reservation', _res.status
      USING ERRCODE = 'P0001';
  END IF;

  IF _reservation_room_id IS NOT NULL THEN
    PERFORM 1
    FROM public.reservation_rooms AS rr
    WHERE rr.org_id = _res.org_id
      AND rr.property_id = _res.property_id
      AND rr.reservation_id = _res.id
      AND rr.id = _reservation_room_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reservation room does not belong to this reservation'
        USING ERRCODE = '23503';
    END IF;
  END IF;

  IF _role = 'front_desk' THEN
    SELECT COALESCE(hs.front_desk_charge_limit_paise, 0)
    INTO _fd_limit
    FROM public.hotel_settings AS hs
    WHERE hs.org_id = _res.org_id
      AND hs.property_id = _res.property_id;

    IF NOT FOUND THEN
      _fd_limit := 0;
    END IF;

    SELECT COALESCE(SUM(fc.amount_paise::bigint), 0)
    INTO _existing_active_sum
    FROM public.folio_charges AS fc
    WHERE fc.org_id = _res.org_id
      AND fc.property_id = _res.property_id
      AND fc.reservation_id = _res.id
      AND fc.is_voided = false;

    IF (_existing_active_sum + _amount_paise::bigint) > _fd_limit::bigint THEN
      RAISE EXCEPTION 'Charge total (% paise) exceeds front desk limit (% paise); manager approval required',
        (_existing_active_sum + _amount_paise::bigint), _fd_limit
        USING ERRCODE = '42501';
    END IF;
  END IF;

  PERFORM set_config('hms.allow_folio_write', 'on', true);

  INSERT INTO public.folio_charges (
    org_id,
    property_id,
    reservation_id,
    reservation_room_id,
    charge_kind,
    description,
    reason,
    amount_paise,
    created_by,
    updated_by,
    idempotency_key,
    idempotency_hash
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    _reservation_room_id,
    _charge_kind,
    _clean_desc,
    _clean_rsn,
    _amount_paise,
    _user_id,
    _user_id,
    _clean_key,
    _payload_hash
  )
  RETURNING * INTO _inserted_fc;

  PERFORM set_config('hms.allow_folio_write', 'off', true);

  INSERT INTO public.reservation_history (
    org_id, property_id, reservation_id, event_type,
    from_status, to_status, reason, details, actor_user_id
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    'charge_added',
    _res.status,
    _res.status,
    _clean_rsn,
    jsonb_build_object(
      'charge_id', _inserted_fc.id,
      'charge_kind', _inserted_fc.charge_kind,
      'description', _inserted_fc.description,
      'amount_paise', _inserted_fc.amount_paise
    ),
    _user_id
  );

  RETURN QUERY
  SELECT
    _inserted_fc.id AS out_charge_id,
    _inserted_fc.charge_kind AS out_charge_kind,
    _inserted_fc.description AS out_description,
    _inserted_fc.amount_paise AS out_amount_paise,
    _inserted_fc.reason AS out_reason,
    _inserted_fc.created_at AS out_created_at,
    false AS out_was_replay;
END;
$$;

CREATE OR REPLACE FUNCTION public.void_folio_charge(
  _charge_id uuid,
  _reason    text
)
RETURNS TABLE (
  out_charge_id   uuid,
  out_is_voided   boolean,
  out_void_reason text,
  out_voided_at   timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id     uuid := auth.uid();
  _fc          public.folio_charges%ROWTYPE;
  _res         public.reservations%ROWTYPE;
  _role        text;
  _clean_rsn   text;
  _updated_fc  public.folio_charges%ROWTYPE;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  _clean_rsn := NULLIF(btrim(COALESCE(_reason, '')), '');
  IF _clean_rsn IS NULL OR char_length(_clean_rsn) > 300 THEN
    RAISE EXCEPTION 'Void reason (1-300 chars) is required' USING ERRCODE = '22023';
  END IF;

  SELECT fc.*
  INTO _fc
  FROM public.folio_charges AS fc
  WHERE fc.id = _charge_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or folio charge not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_fc.org_id, _fc.property_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager') THEN
    RAISE EXCEPTION 'Only Owner, Org Admin, or Property Manager can void folio charges'
      USING ERRCODE = '42501';
  END IF;

  IF _fc.invoice_id IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot void a charge that is already linked to an invoice'
      USING ERRCODE = 'P0001';
  END IF;

  IF _fc.is_voided THEN
    RAISE EXCEPTION 'Folio charge is already voided' USING ERRCODE = 'P0001';
  END IF;

  SELECT r.*
  INTO _res
  FROM public.reservations AS r
  WHERE r.org_id = _fc.org_id
    AND r.property_id = _fc.property_id
    AND r.id = _fc.reservation_id;

  PERFORM set_config('hms.allow_folio_write', 'on', true);

  UPDATE public.folio_charges
  SET is_voided = true,
      void_reason = _clean_rsn,
      voided_by = _user_id,
      voided_at = now()
  WHERE id = _fc.id
  RETURNING * INTO _updated_fc;

  PERFORM set_config('hms.allow_folio_write', 'off', true);

  INSERT INTO public.reservation_history (
    org_id, property_id, reservation_id, event_type,
    from_status, to_status, reason, details, actor_user_id
  )
  VALUES (
    _fc.org_id,
    _fc.property_id,
    _fc.reservation_id,
    'charge_voided',
    _res.status,
    _res.status,
    _clean_rsn,
    jsonb_build_object(
      'charge_id', _updated_fc.id,
      'charge_kind', _updated_fc.charge_kind,
      'amount_paise', _updated_fc.amount_paise
    ),
    _user_id
  );

  RETURN QUERY
  SELECT
    _updated_fc.id AS out_charge_id,
    _updated_fc.is_voided AS out_is_voided,
    _updated_fc.void_reason AS out_void_reason,
    _updated_fc.voided_at AS out_voided_at;
END;
$$;

-- ------------------------------------------------------------
-- 9. RPC: get_reservation_folio (read-only view, all amounts before tax)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_reservation_folio(
  _reservation_id uuid
)
RETURNS TABLE (
  out_reservation_id                 uuid,
  out_reservation_status             text,
  out_charges_waived                 boolean,
  out_currency_code                  text,
  out_days                           integer,
  out_tax_label                      text,
  out_room_lines                     jsonb,
  out_manual_charges                 jsonb,
  out_payments                       jsonb,
  out_room_subtotal_paise            bigint,
  out_manual_charges_total_paise     bigint,
  out_total_charges_before_tax_paise bigint,
  out_total_advances_paise           bigint,
  out_total_settlements_paise        bigint,
  out_total_refunds_paise            bigint,
  out_net_paid_paise                 bigint,
  out_balance_before_tax_paise       bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id          uuid := auth.uid();
  _res              public.reservations%ROWTYPE;
  _prop_currency    text;
  _role             text;
  _charges_waived   boolean := false;
  _room_lines       jsonb;
  _manual_charges   jsonb;
  _payments         jsonb;
  _room_sub         bigint;
  _manual_sub       bigint;
  _adv_total        bigint;
  _set_total        bigint;
  _ref_total        bigint;
  _net_paid         bigint;
  _total_before_tax bigint;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT r.*
  INTO _res
  FROM public.reservations AS r
  WHERE r.id = _reservation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or reservation not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_res.org_id, _res.property_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting') THEN
    RAISE EXCEPTION 'Access denied or reservation not found' USING ERRCODE = '42501';
  END IF;

  SELECT p.currency_code::text
  INTO _prop_currency
  FROM public.properties AS p
  WHERE p.org_id = _res.org_id
    AND p.id = _res.property_id;

  _charges_waived := _res.status IN ('cancelled', 'no_show');

  IF _charges_waived THEN
    _room_lines := '[]'::jsonb;
    _room_sub := 0;
  ELSE
    SELECT
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'reservation_room_id', rr.id,
            'room_id', rr.room_id,
            'room_number', rm.room_number,
            'room_type_code', rt.code,
            'room_type_name', rt.name,
            'days', c.out_days,
            'adults', rr.adults,
            'children', rr.children,
            'base_occupancy_snapshot', rr.snapshot_base_occupancy,
            'snapshot_rate_paise', rr.snapshot_rate_paise,
            'snapshot_extra_adult_rate_paise', rr.snapshot_extra_adult_rate_paise,
            'snapshot_extra_child_rate_paise', rr.snapshot_extra_child_rate_paise,
            'extra_adults', c.out_extra_adults,
            'extra_children', c.out_extra_children,
            'base_room_charge_paise', c.out_base_room_charge_paise,
            'extra_adult_charge_paise', c.out_extra_adult_charge_paise,
            'extra_child_charge_paise', c.out_extra_child_charge_paise,
            'per_24h_total_paise', c.out_per_24h_total_paise,
            'total_before_tax_paise', c.out_total_before_tax_paise,
            'tax_label', c.out_tax_label
          )
          ORDER BY rm.room_number
        ),
        '[]'::jsonb
      ),
      COALESCE(SUM(c.out_total_before_tax_paise), 0)
    INTO _room_lines, _room_sub
    FROM public.reservation_rooms AS rr
    JOIN public.rooms AS rm
      ON rm.org_id = rr.org_id AND rm.property_id = rr.property_id AND rm.id = rr.room_id
    JOIN public.room_types AS rt
      ON rt.org_id = rr.org_id AND rt.property_id = rr.property_id AND rt.id = rr.room_type_id
    CROSS JOIN LATERAL public.compute_room_charge_paise(
      _res.days,
      rr.snapshot_rate_paise,
      rr.snapshot_extra_adult_rate_paise,
      rr.snapshot_extra_child_rate_paise,
      rr.snapshot_base_occupancy::integer,
      rr.adults::integer,
      rr.children::integer
    ) AS c
    WHERE rr.org_id = _res.org_id
      AND rr.property_id = _res.property_id
      AND rr.reservation_id = _res.id;
  END IF;

  SELECT
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', fc.id,
          'reservation_room_id', fc.reservation_room_id,
          'charge_kind', fc.charge_kind,
          'description', fc.description,
          'reason', fc.reason,
          'amount_paise', fc.amount_paise,
          'invoice_id', fc.invoice_id,
          'is_voided', fc.is_voided,
          'void_reason', fc.void_reason,
          'voided_at', fc.voided_at,
          'created_by', fc.created_by,
          'created_at', fc.created_at,
          'tax_label', 'before tax'
        )
        ORDER BY fc.created_at ASC, fc.id ASC
      ),
      '[]'::jsonb
    ),
    CASE
      WHEN _charges_waived THEN 0::bigint
      ELSE COALESCE(SUM(CASE WHEN NOT fc.is_voided THEN fc.amount_paise::bigint ELSE 0 END), 0)
    END
  INTO _manual_charges, _manual_sub
  FROM public.folio_charges AS fc
  WHERE fc.org_id = _res.org_id
    AND fc.property_id = _res.property_id
    AND fc.reservation_id = _res.id;

  SELECT
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', py.id,
          'entry_kind', py.entry_kind,
          'payment_method', py.payment_method,
          'amount_paise', py.amount_paise,
          'currency_code', py.currency_code,
          'receipt_number', py.receipt_number,
          'reference_no', py.reference_no,
          'note', py.note,
          'invoice_id', py.invoice_id,
          'received_at', py.received_at,
          'received_by', py.received_by
        )
        ORDER BY py.received_at ASC, py.id ASC
      ),
      '[]'::jsonb
    ),
    COALESCE(SUM(CASE WHEN py.entry_kind = 'advance' THEN py.amount_paise::bigint ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN py.entry_kind = 'settlement' THEN py.amount_paise::bigint ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN py.entry_kind = 'refund' THEN py.amount_paise::bigint ELSE 0 END), 0)
  INTO _payments, _adv_total, _set_total, _ref_total
  FROM public.payments AS py
  WHERE py.org_id = _res.org_id
    AND py.property_id = _res.property_id
    AND py.reservation_id = _res.id;

  IF _charges_waived THEN
    _total_before_tax := 0;
  ELSE
    _total_before_tax := _room_sub + _manual_sub;
  END IF;
  _net_paid := _adv_total + _set_total - _ref_total;

  RETURN QUERY
  SELECT
    _res.id AS out_reservation_id,
    _res.status AS out_reservation_status,
    _charges_waived AS out_charges_waived,
    _prop_currency AS out_currency_code,
    _res.days AS out_days,
    'before tax'::text AS out_tax_label,
    _room_lines AS out_room_lines,
    _manual_charges AS out_manual_charges,
    _payments AS out_payments,
    _room_sub AS out_room_subtotal_paise,
    _manual_sub AS out_manual_charges_total_paise,
    _total_before_tax AS out_total_charges_before_tax_paise,
    _adv_total AS out_total_advances_paise,
    _set_total AS out_total_settlements_paise,
    _ref_total AS out_total_refunds_paise,
    _net_paid AS out_net_paid_paise,
    (_total_before_tax - _net_paid) AS out_balance_before_tax_paise;
END;
$$;

-- ------------------------------------------------------------
-- 10. EXECUTE PRIVILEGE HARDENING
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.guard_property_document_sequences_write() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_payments_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_payments_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_payment_changes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_folio_charge_changes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_folio_charges_write() FROM PUBLIC, anon, authenticated;

-- Internal sequence incrementer: callable only by trusted SECURITY DEFINER RPCs
REVOKE ALL ON FUNCTION public.next_property_document_number(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.compute_room_charge_paise(integer, integer, integer, integer, integer, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_room_charge_paise(integer, integer, integer, integer, integer, integer, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.record_payment(uuid, text, text, integer, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_payment(uuid, text, text, integer, text, text, text, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.add_folio_charge(uuid, text, text, integer, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_folio_charge(uuid, text, text, integer, text, text, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.void_folio_charge(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_folio_charge(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_reservation_folio(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_reservation_folio(uuid) TO authenticated;

COMMIT;
