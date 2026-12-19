-- ============================================================
-- Phase 3a Stage 3: Voiding Invoices, Full-Value Credit Notes & Replacements
-- ============================================================
-- Strictly Stage 3 only (no overstay charges, partial credit notes, reports, or screens):
--   - reservation_history: extends event CHECK with 'invoice_voided'
--   - credit_notes: full-value append-only credit notes, one per voided invoice,
--     gapless credit_note_number, immutable snapshots, column-level SELECT only,
--     privacy-safe audit trigger (strips idempotency_key & idempotency_hash)
--   - invoices: adds voided_at, voided_by, void_reason, credit_note_id, replaces_invoice_id;
--     extends immutability trigger so ONLY a flagged issued->voided transition changing
--     only the 4 void fields (+ status) is permitted; never voided->issued
--   - void_invoice_and_issue_credit_note(): manager-only (owner, org_admin, property_manager),
--     locks reservation then invoice FOR UPDATE, issues credit note, voids invoice,
--     copies attached non-voided manual folio_charges into new uninvoiced carry-over rows,
--     writes reservation_history 'invoice_voided', idempotent
--   - issue_invoice(): links replaces_invoice_id to most recent voided invoice on the stay
--   - get_invoice() & get_credit_note(): include void/credit-note/replacement links

BEGIN;

-- ------------------------------------------------------------
-- 1. RESERVATION HISTORY: EXTEND EVENT TYPES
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
      'charge_voided',
      'invoice_issued',
      'invoice_voided'
    )
  );

-- ------------------------------------------------------------
-- 2. FULL-VALUE APPEND-ONLY CREDIT NOTES (public.credit_notes)
-- ------------------------------------------------------------

CREATE TABLE public.credit_notes (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                    uuid NOT NULL,
  property_id               uuid NOT NULL,
  reservation_id            uuid NOT NULL,
  original_invoice_id       uuid NOT NULL,
  credit_note_number        text NOT NULL,
  original_invoice_number   text NOT NULL,
  hotel_legal_name          text,
  hotel_gstin               text,
  property_name             text NOT NULL,
  property_address          text,
  property_phone            text,
  property_email            text,
  guest_name                text NOT NULL,
  guest_mobile              text NOT NULL,
  currency_code             char(3) NOT NULL,
  subtotal_before_tax_paise bigint NOT NULL,
  tax_total_paise           bigint NOT NULL,
  total_paise               bigint NOT NULL,
  reason                    text NOT NULL,
  approved_by               uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  issued_at                 timestamptz NOT NULL DEFAULT now(),
  idempotency_key           text NOT NULL,
  idempotency_hash          text NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_credit_notes_org_prop_id
    UNIQUE (org_id, property_id, id),
  CONSTRAINT uq_credit_notes_original_invoice
    UNIQUE (org_id, property_id, original_invoice_id),
  CONSTRAINT fk_credit_notes_property
    FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_credit_notes_reservation
    FOREIGN KEY (org_id, property_id, reservation_id)
    REFERENCES public.reservations(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_credit_notes_original_invoice
    FOREIGN KEY (org_id, property_id, original_invoice_id)
    REFERENCES public.invoices(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_credit_notes_number_len CHECK (
    char_length(btrim(credit_note_number)) BETWEEN 3 AND 40
  ),
  CONSTRAINT chk_credit_notes_currency CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_credit_notes_subtotal_nonneg CHECK (subtotal_before_tax_paise >= 0),
  CONSTRAINT chk_credit_notes_tax_nonneg CHECK (tax_total_paise >= 0),
  CONSTRAINT chk_credit_notes_total_eq CHECK (
    total_paise = subtotal_before_tax_paise + tax_total_paise
  ),
  CONSTRAINT chk_credit_notes_reason_len CHECK (
    char_length(btrim(reason)) > 0 AND char_length(reason) <= 300
  ),
  CONSTRAINT chk_credit_notes_idemp_len CHECK (
    char_length(btrim(idempotency_key)) BETWEEN 16 AND 128
  ),
  CONSTRAINT chk_credit_notes_idemp_hash CHECK (idempotency_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX uq_credit_notes_prop_number
  ON public.credit_notes (org_id, property_id, credit_note_number);

CREATE UNIQUE INDEX uq_credit_notes_prop_idempotency
  ON public.credit_notes (org_id, property_id, idempotency_key);

CREATE INDEX idx_credit_notes_prop_issued
  ON public.credit_notes (org_id, property_id, issued_at DESC, id DESC);

CREATE OR REPLACE FUNCTION public.guard_credit_notes_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT COALESCE(current_setting('hms.allow_credit_note_write', true) = 'on', false) THEN
    RAISE EXCEPTION 'credit_notes can only be created via void_invoice_and_issue_credit_note()'
      USING ERRCODE = '42501';
  END IF;

  NEW.issued_at := now();
  NEW.created_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.approved_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_credit_notes_guard_insert
  BEFORE INSERT ON public.credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.guard_credit_notes_insert();

CREATE OR REPLACE FUNCTION public.prevent_credit_notes_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'credit_notes are append-only and cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_credit_notes_immutable
  BEFORE UPDATE OR DELETE ON public.credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.prevent_credit_notes_mutation();

-- Privacy-safe audit trigger for credit_notes: omits idempotency_key & idempotency_hash
CREATE OR REPLACE FUNCTION public.audit_credit_note_changes()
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
    'credit_notes.issued',
    'credit_notes',
    NEW.id,
    jsonb_build_object('after', _clean)
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_credit_notes
  AFTER INSERT ON public.credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.audit_credit_note_changes();

ALTER TABLE public.credit_notes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.credit_notes FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  org_id,
  property_id,
  reservation_id,
  original_invoice_id,
  credit_note_number,
  original_invoice_number,
  hotel_legal_name,
  hotel_gstin,
  property_name,
  property_address,
  property_phone,
  property_email,
  guest_name,
  guest_mobile,
  currency_code,
  subtotal_before_tax_paise,
  tax_total_paise,
  total_paise,
  reason,
  approved_by,
  issued_at,
  created_at
) ON public.credit_notes TO authenticated;

CREATE POLICY credit_notes_select ON public.credit_notes
  FOR SELECT TO authenticated
  USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

-- ------------------------------------------------------------
-- 3. EXTEND invoices WITH VOID & REPLACEMENT COLUMNS
-- ------------------------------------------------------------

ALTER TABLE public.invoices
  ADD COLUMN voided_at           timestamptz,
  ADD COLUMN voided_by           uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN void_reason         text,
  ADD COLUMN credit_note_id      uuid,
  ADD COLUMN replaces_invoice_id uuid,
  ADD CONSTRAINT fk_invoices_credit_note
    FOREIGN KEY (org_id, property_id, credit_note_id)
    REFERENCES public.credit_notes(org_id, property_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_invoices_replaces_invoice
    FOREIGN KEY (org_id, property_id, replaces_invoice_id)
    REFERENCES public.invoices(org_id, property_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT chk_invoices_void_state CHECK (
    (status = 'issued'
      AND voided_at IS NULL
      AND voided_by IS NULL
      AND void_reason IS NULL
      AND credit_note_id IS NULL)
    OR
    (status = 'voided'
      AND voided_at IS NOT NULL
      AND voided_by IS NOT NULL
      AND void_reason IS NOT NULL
      AND char_length(btrim(void_reason)) > 0
      AND char_length(void_reason) <= 300
      AND credit_note_id IS NOT NULL)
  ),
  ADD CONSTRAINT chk_invoices_not_self_replace CHECK (
    replaces_invoice_id IS NULL OR replaces_invoice_id <> id
  );

CREATE INDEX idx_invoices_replaces_invoice
  ON public.invoices (org_id, property_id, replaces_invoice_id)
  WHERE replaces_invoice_id IS NOT NULL;

GRANT SELECT (
  voided_at,
  voided_by,
  void_reason,
  credit_note_id,
  replaces_invoice_id
) ON public.invoices TO authenticated;

-- Extend immutability trigger: only a flagged issued -> voided transition may
-- update status, voided_at, voided_by, void_reason, and credit_note_id.
-- Every other column stays strictly immutable and voided -> issued is impossible.
CREATE OR REPLACE FUNCTION public.prevent_invoices_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'invoices are locked and cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT COALESCE(current_setting('hms.allow_invoice_void', true) = 'on', false) THEN
    RAISE EXCEPTION 'invoices are locked and cannot be modified or deleted'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status <> 'issued' OR NEW.status <> 'voided' THEN
    RAISE EXCEPTION 'Only an issued invoice may transition to voided (never voided back to issued)'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.reservation_id IS DISTINCT FROM OLD.reservation_id
     OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
     OR NEW.hotel_legal_name IS DISTINCT FROM OLD.hotel_legal_name
     OR NEW.hotel_gstin IS DISTINCT FROM OLD.hotel_gstin
     OR NEW.property_name IS DISTINCT FROM OLD.property_name
     OR NEW.property_address IS DISTINCT FROM OLD.property_address
     OR NEW.property_phone IS DISTINCT FROM OLD.property_phone
     OR NEW.property_email IS DISTINCT FROM OLD.property_email
     OR NEW.guest_name IS DISTINCT FROM OLD.guest_name
     OR NEW.guest_mobile IS DISTINCT FROM OLD.guest_mobile
     OR NEW.room_numbers_summary IS DISTINCT FROM OLD.room_numbers_summary
     OR NEW.days IS DISTINCT FROM OLD.days
     OR NEW.total_adults IS DISTINCT FROM OLD.total_adults
     OR NEW.total_children IS DISTINCT FROM OLD.total_children
     OR NEW.actual_checked_in_at IS DISTINCT FROM OLD.actual_checked_in_at
     OR NEW.actual_checked_out_at IS DISTINCT FROM OLD.actual_checked_out_at
     OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
     OR NEW.subtotal_before_tax_paise IS DISTINCT FROM OLD.subtotal_before_tax_paise
     OR NEW.tax_total_paise IS DISTINCT FROM OLD.tax_total_paise
     OR NEW.grand_total_paise IS DISTINCT FROM OLD.grand_total_paise
     OR NEW.net_paid_at_issue_paise IS DISTINCT FROM OLD.net_paid_at_issue_paise
     OR NEW.balance_due_at_issue_paise IS DISTINCT FROM OLD.balance_due_at_issue_paise
     OR NEW.issued_by IS DISTINCT FROM OLD.issued_by
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.idempotency_hash IS DISTINCT FROM OLD.idempotency_hash
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.replaces_invoice_id IS DISTINCT FROM OLD.replaces_invoice_id
  THEN
    RAISE EXCEPTION 'Only voided_at, voided_by, void_reason, and credit_note_id may change when voiding an invoice'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

-- Extend privacy-safe invoice audit trigger to log both INSERT (issued) and UPDATE (voided)
CREATE OR REPLACE FUNCTION public.audit_invoice_changes()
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
    CASE WHEN TG_OP = 'INSERT' THEN 'invoices.issued' ELSE 'invoices.voided' END,
    'invoices',
    NEW.id,
    _meta
  );

  RETURN NULL;
END;
$$;

DROP TRIGGER trg_audit_invoices ON public.invoices;
CREATE TRIGGER trg_audit_invoices
  AFTER INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.audit_invoice_changes();

-- ------------------------------------------------------------
-- 4. RPC: void_invoice_and_issue_credit_note (MANAGERS ONLY)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.void_invoice_and_issue_credit_note(
  _invoice_id      uuid,
  _reason          text,
  _idempotency_key text
)
RETURNS TABLE (
  out_credit_note_id            uuid,
  out_credit_note_number        text,
  out_original_invoice_id       uuid,
  out_original_invoice_number   text,
  out_subtotal_before_tax_paise bigint,
  out_tax_total_paise           bigint,
  out_total_paise               bigint,
  out_reason                    text,
  out_carried_over_charge_count integer,
  out_issued_at                 timestamptz,
  out_was_replay                boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id              uuid := auth.uid();
  _clean_rsn            text;
  _clean_key            text;
  _payload_hash         text;
  _lookup_org_id        uuid;
  _lookup_prop_id       uuid;
  _lookup_res_id        uuid;
  _role                 text;
  _res_status           text;
  _inv_id               uuid;
  _inv_org_id           uuid;
  _inv_prop_id          uuid;
  _inv_res_id           uuid;
  _inv_number           text;
  _inv_status           text;
  _inv_legal_name       text;
  _inv_gstin            text;
  _inv_prop_name        text;
  _inv_prop_addr        text;
  _inv_prop_phone       text;
  _inv_prop_email       text;
  _inv_guest_name       text;
  _inv_guest_mobile     text;
  _inv_currency         char(3);
  _inv_sub              bigint;
  _inv_tax              bigint;
  _inv_grand            bigint;
  _ex_cn_id             uuid;
  _ex_cn_no             text;
  _ex_cn_orig_inv_id    uuid;
  _ex_cn_orig_inv_no    text;
  _ex_cn_hash           text;
  _ex_cn_sub            bigint;
  _ex_cn_tax            bigint;
  _ex_cn_total          bigint;
  _ex_cn_reason         text;
  _ex_cn_issued_at      timestamptz;
  _cn_number            text;
  _new_cn_id            uuid;
  _new_cn_issued_at     timestamptz;
  _fc                   record;
  _carry_suffix         text;
  _carry_reason         text;
  _carry_key            text;
  _carry_hash           text;
  _carried_cnt          integer := 0;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  _clean_key := btrim(COALESCE(_idempotency_key, ''));
  IF char_length(_clean_key) < 16 OR char_length(_clean_key) > 128 THEN
    RAISE EXCEPTION 'Valid credit note idempotency key (16-128 chars) is required'
      USING ERRCODE = '22023';
  END IF;

  _clean_rsn := NULLIF(btrim(COALESCE(_reason, '')), '');
  IF _clean_rsn IS NULL OR char_length(_clean_rsn) > 300 THEN
    RAISE EXCEPTION 'A void reason (1-300 chars) is required'
      USING ERRCODE = '22023';
  END IF;

  -- Locate invoice tenant & reservation so locks follow the same reservation -> invoice order
  SELECT i.org_id, i.property_id, i.reservation_id
  INTO _lookup_org_id, _lookup_prop_id, _lookup_res_id
  FROM public.invoices AS i
  WHERE i.id = _invoice_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or invoice not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_lookup_org_id, _lookup_prop_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager') THEN
    RAISE EXCEPTION 'Only Owner, Org Admin, or Property Manager can void an invoice'
      USING ERRCODE = '42501';
  END IF;

  -- Lock reservation FIRST, then invoice FOR UPDATE
  SELECT r.status
  INTO _res_status
  FROM public.reservations AS r
  WHERE r.org_id = _lookup_org_id
    AND r.property_id = _lookup_prop_id
    AND r.id = _lookup_res_id
  FOR UPDATE;

  SELECT
    i.id,
    i.org_id,
    i.property_id,
    i.reservation_id,
    i.invoice_number,
    i.status,
    i.hotel_legal_name,
    i.hotel_gstin,
    i.property_name,
    i.property_address,
    i.property_phone,
    i.property_email,
    i.guest_name,
    i.guest_mobile,
    i.currency_code,
    i.subtotal_before_tax_paise,
    i.tax_total_paise,
    i.grand_total_paise
  INTO
    _inv_id,
    _inv_org_id,
    _inv_prop_id,
    _inv_res_id,
    _inv_number,
    _inv_status,
    _inv_legal_name,
    _inv_gstin,
    _inv_prop_name,
    _inv_prop_addr,
    _inv_prop_phone,
    _inv_prop_email,
    _inv_guest_name,
    _inv_guest_mobile,
    _inv_currency,
    _inv_sub,
    _inv_tax,
    _inv_grand
  FROM public.invoices AS i
  WHERE i.org_id = _lookup_org_id
    AND i.property_id = _lookup_prop_id
    AND i.id = _invoice_id
  FOR UPDATE;

  _payload_hash := encode(
    sha256(convert_to(concat_ws('|', _inv_id::text, _clean_rsn), 'UTF8')),
    'hex'
  );

  PERFORM pg_advisory_xact_lock(
    hashtext(_inv_org_id::text || ':' || _inv_prop_id::text || ':cn:' || _clean_key)
  );

  SELECT
    cn.id,
    cn.credit_note_number,
    cn.original_invoice_id,
    cn.original_invoice_number,
    cn.idempotency_hash,
    cn.subtotal_before_tax_paise,
    cn.tax_total_paise,
    cn.total_paise,
    cn.reason,
    cn.issued_at
  INTO
    _ex_cn_id,
    _ex_cn_no,
    _ex_cn_orig_inv_id,
    _ex_cn_orig_inv_no,
    _ex_cn_hash,
    _ex_cn_sub,
    _ex_cn_tax,
    _ex_cn_total,
    _ex_cn_reason,
    _ex_cn_issued_at
  FROM public.credit_notes AS cn
  WHERE cn.org_id = _inv_org_id
    AND cn.property_id = _inv_prop_id
    AND cn.idempotency_key = _clean_key;

  IF FOUND THEN
    IF _ex_cn_orig_inv_id <> _inv_id THEN
      RAISE EXCEPTION 'Credit note idempotency key already used for a different invoice'
        USING ERRCODE = '23505';
    END IF;
    IF _ex_cn_hash <> _payload_hash THEN
      RAISE EXCEPTION 'Credit note idempotency key already used with different details'
        USING ERRCODE = '23505';
    END IF;

    RETURN QUERY
    SELECT
      _ex_cn_id AS out_credit_note_id,
      _ex_cn_no AS out_credit_note_number,
      _ex_cn_orig_inv_id AS out_original_invoice_id,
      _ex_cn_orig_inv_no AS out_original_invoice_number,
      _ex_cn_sub AS out_subtotal_before_tax_paise,
      _ex_cn_tax AS out_tax_total_paise,
      _ex_cn_total AS out_total_paise,
      _ex_cn_reason AS out_reason,
      0 AS out_carried_over_charge_count,
      _ex_cn_issued_at AS out_issued_at,
      true AS out_was_replay;
    RETURN;
  END IF;

  IF _inv_status <> 'issued' THEN
    RAISE EXCEPTION 'Invoice is already voided'
      USING ERRCODE = 'P0001';
  END IF;

  -- Allocate gapless credit note number inside this transaction
  _cn_number := public.next_property_document_number(
    _inv_org_id,
    _inv_prop_id,
    'credit_note'
  );

  PERFORM set_config('hms.allow_credit_note_write', 'on', true);

  INSERT INTO public.credit_notes (
    org_id,
    property_id,
    reservation_id,
    original_invoice_id,
    credit_note_number,
    original_invoice_number,
    hotel_legal_name,
    hotel_gstin,
    property_name,
    property_address,
    property_phone,
    property_email,
    guest_name,
    guest_mobile,
    currency_code,
    subtotal_before_tax_paise,
    tax_total_paise,
    total_paise,
    reason,
    approved_by,
    idempotency_key,
    idempotency_hash
  )
  VALUES (
    _inv_org_id,
    _inv_prop_id,
    _inv_res_id,
    _inv_id,
    _cn_number,
    _inv_number,
    _inv_legal_name,
    _inv_gstin,
    _inv_prop_name,
    _inv_prop_addr,
    _inv_prop_phone,
    _inv_prop_email,
    _inv_guest_name,
    _inv_guest_mobile,
    _inv_currency,
    _inv_sub,
    _inv_tax,
    _inv_grand,
    _clean_rsn,
    _user_id,
    _clean_key,
    _payload_hash
  )
  RETURNING id, issued_at INTO _new_cn_id, _new_cn_issued_at;

  PERFORM set_config('hms.allow_credit_note_write', 'off', true);

  -- Flip invoice from issued -> voided via the dedicated flagged path
  PERFORM set_config('hms.allow_invoice_void', 'on', true);

  UPDATE public.invoices
  SET status = 'voided',
      voided_at = now(),
      voided_by = _user_id,
      void_reason = _clean_rsn,
      credit_note_id = _new_cn_id
  WHERE org_id = _inv_org_id
    AND property_id = _inv_prop_id
    AND id = _inv_id;

  PERFORM set_config('hms.allow_invoice_void', 'off', true);

  -- Carry over every non-voided manual folio_charge attached to the voided invoice
  -- into NEW uninvoiced rows (leaving the old rows & voided invoice lines untouched).
  _carry_suffix := ' [Carried over from voided invoice ' || _inv_number || ']';

  PERFORM set_config('hms.allow_folio_write', 'on', true);

  FOR _fc IN
    SELECT
      fc.id,
      fc.reservation_room_id,
      fc.charge_kind,
      fc.description,
      fc.reason,
      fc.amount_paise
    FROM public.folio_charges AS fc
    WHERE fc.org_id = _inv_org_id
      AND fc.property_id = _inv_prop_id
      AND fc.reservation_id = _inv_res_id
      AND fc.invoice_id = _inv_id
      AND fc.is_voided = false
    ORDER BY fc.created_at ASC, fc.id ASC
  LOOP
    _carry_reason := left(
      left(_fc.reason, GREATEST(0, 300 - char_length(_carry_suffix))) || _carry_suffix,
      300
    );
    _carry_key := 'carryover-' || _new_cn_id::text || '-' || _fc.id::text;
    _carry_hash := encode(
      sha256(
        convert_to(
          concat_ws(
            '|',
            _inv_res_id::text,
            _fc.charge_kind,
            _fc.description,
            _fc.amount_paise::text,
            _carry_reason,
            COALESCE(_fc.reservation_room_id::text, '')
          ),
          'UTF8'
        )
      ),
      'hex'
    );

    INSERT INTO public.folio_charges (
      org_id,
      property_id,
      reservation_id,
      reservation_room_id,
      charge_kind,
      description,
      reason,
      amount_paise,
      invoice_id,
      created_by,
      updated_by,
      idempotency_key,
      idempotency_hash
    )
    VALUES (
      _inv_org_id,
      _inv_prop_id,
      _inv_res_id,
      _fc.reservation_room_id,
      _fc.charge_kind,
      _fc.description,
      _carry_reason,
      _fc.amount_paise,
      NULL,
      _user_id,
      _user_id,
      _carry_key,
      _carry_hash
    );

    _carried_cnt := _carried_cnt + 1;
  END LOOP;

  PERFORM set_config('hms.allow_folio_write', 'off', true);

  INSERT INTO public.reservation_history (
    org_id, property_id, reservation_id, event_type,
    from_status, to_status, reason, details, actor_user_id
  )
  VALUES (
    _inv_org_id,
    _inv_prop_id,
    _inv_res_id,
    'invoice_voided',
    _res_status,
    _res_status,
    _clean_rsn,
    jsonb_build_object(
      'invoice_id', _inv_id,
      'invoice_number', _inv_number,
      'credit_note_id', _new_cn_id,
      'credit_note_number', _cn_number,
      'total_paise', _inv_grand,
      'carried_over_charge_count', _carried_cnt
    ),
    _user_id
  );

  RETURN QUERY
  SELECT
    _new_cn_id AS out_credit_note_id,
    _cn_number AS out_credit_note_number,
    _inv_id AS out_original_invoice_id,
    _inv_number AS out_original_invoice_number,
    _inv_sub AS out_subtotal_before_tax_paise,
    _inv_tax AS out_tax_total_paise,
    _inv_grand AS out_total_paise,
    _clean_rsn AS out_reason,
    _carried_cnt AS out_carried_over_charge_count,
    _new_cn_issued_at AS out_issued_at,
    false AS out_was_replay;
END;
$$;

-- ------------------------------------------------------------
-- 5. REPLACE issue_invoice TO LINK replaces_invoice_id
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.issue_invoice(
  _reservation_id  uuid,
  _idempotency_key text
)
RETURNS TABLE (
  out_invoice_id                 uuid,
  out_invoice_number             text,
  out_status                     text,
  out_subtotal_before_tax_paise  bigint,
  out_tax_total_paise            bigint,
  out_grand_total_paise          bigint,
  out_net_paid_at_issue_paise    bigint,
  out_balance_due_at_issue_paise bigint,
  out_issued_at                  timestamptz,
  out_was_replay                 boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id            uuid := auth.uid();
  _clean_key          text;
  _payload_hash       text;
  _res                public.reservations%ROWTYPE;
  _role               text;
  _existing_inv_id    uuid;
  _existing_inv_res   uuid;
  _existing_inv_hash  text;
  _existing_inv_no    text;
  _existing_inv_stat  text;
  _existing_inv_sub   bigint;
  _existing_inv_tax   bigint;
  _existing_inv_grand bigint;
  _existing_inv_paid  bigint;
  _existing_inv_bal   bigint;
  _existing_inv_at    timestamptz;
  _replaces_inv_id    uuid;
  _prop_name          text;
  _prop_addr          text;
  _prop_phone         text;
  _prop_email         text;
  _prop_currency      char(3);
  _prop_active        boolean;
  _hs_legal_name      text;
  _hs_gstin           text;
  _guest_name         text;
  _guest_mobile       text;
  _room_summary       text;
  _total_adults       integer := 0;
  _total_children     integer := 0;
  _subtotal           bigint := 0;
  _tax_total          bigint := 0;
  _grand_total        bigint := 0;
  _net_paid           bigint := 0;
  _balance_due        bigint := 0;
  _line_order         integer := 0;
  _inv_number         text;
  _new_inv_id         uuid;
  _new_inv_at         timestamptz;
  _rr                 record;
  _fc                 record;
  _rule               record;
  _tax_calc           record;
  _desc               text;
  _manual_rule        record;
  _has_manual_rule    boolean := false;
  _linked_charge_cnt  integer := 0;
  _check_sub          bigint := 0;
  _check_tax          bigint := 0;
  _check_grand        bigint := 0;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  _clean_key := btrim(COALESCE(_idempotency_key, ''));
  IF char_length(_clean_key) < 16 OR char_length(_clean_key) > 128 THEN
    RAISE EXCEPTION 'Valid invoice idempotency key (16-128 chars) is required'
      USING ERRCODE = '22023';
  END IF;

  -- Lock the reservation row FIRST so concurrent issue_invoice calls serialize cleanly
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
    sha256(convert_to(_res.id::text, 'UTF8')),
    'hex'
  );

  PERFORM pg_advisory_xact_lock(
    hashtext(_res.org_id::text || ':' || _res.property_id::text || ':inv:' || _clean_key)
  );

  SELECT
    i.id,
    i.reservation_id,
    i.idempotency_hash,
    i.invoice_number,
    i.status,
    i.subtotal_before_tax_paise,
    i.tax_total_paise,
    i.grand_total_paise,
    i.net_paid_at_issue_paise,
    i.balance_due_at_issue_paise,
    i.issued_at
  INTO
    _existing_inv_id,
    _existing_inv_res,
    _existing_inv_hash,
    _existing_inv_no,
    _existing_inv_stat,
    _existing_inv_sub,
    _existing_inv_tax,
    _existing_inv_grand,
    _existing_inv_paid,
    _existing_inv_bal,
    _existing_inv_at
  FROM public.invoices AS i
  WHERE i.org_id = _res.org_id
    AND i.property_id = _res.property_id
    AND i.idempotency_key = _clean_key;

  IF FOUND THEN
    IF _existing_inv_res <> _res.id THEN
      RAISE EXCEPTION 'Invoice idempotency key already used for a different reservation'
        USING ERRCODE = '23505';
    END IF;
    IF _existing_inv_hash <> _payload_hash THEN
      RAISE EXCEPTION 'Invoice idempotency key already used with different details'
        USING ERRCODE = '23505';
    END IF;

    RETURN QUERY
    SELECT
      _existing_inv_id AS out_invoice_id,
      _existing_inv_no AS out_invoice_number,
      _existing_inv_stat AS out_status,
      _existing_inv_sub AS out_subtotal_before_tax_paise,
      _existing_inv_tax AS out_tax_total_paise,
      _existing_inv_grand AS out_grand_total_paise,
      _existing_inv_paid AS out_net_paid_at_issue_paise,
      _existing_inv_bal AS out_balance_due_at_issue_paise,
      _existing_inv_at AS out_issued_at,
      true AS out_was_replay;
    RETURN;
  END IF;

  IF _res.status <> 'checked_out' THEN
    RAISE EXCEPTION 'Invoices can only be issued for checked_out stays'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1
  FROM public.invoices AS i
  WHERE i.org_id = _res.org_id
    AND i.property_id = _res.property_id
    AND i.reservation_id = _res.id
    AND i.status = 'issued';

  IF FOUND THEN
    RAISE EXCEPTION 'An issued invoice already exists for this reservation'
      USING ERRCODE = '23505';
  END IF;

  -- Link to the most recent voided invoice on this reservation when issuing a replacement
  SELECT i.id
  INTO _replaces_inv_id
  FROM public.invoices AS i
  WHERE i.org_id = _res.org_id
    AND i.property_id = _res.property_id
    AND i.reservation_id = _res.id
    AND i.status = 'voided'
  ORDER BY i.voided_at DESC NULLS LAST, i.issued_at DESC, i.id DESC
  LIMIT 1;

  SELECT
    p.name,
    NULLIF(
      concat_ws(
        ', ',
        NULLIF(btrim(COALESCE(p.address_line1, '')), ''),
        NULLIF(btrim(COALESCE(p.city, '')), ''),
        NULLIF(btrim(COALESCE(p.state, '')), ''),
        NULLIF(btrim(COALESCE(p.postal_code, '')), '')
      ),
      ''
    ),
    NULLIF(btrim(COALESCE(p.phone, '')), ''),
    NULLIF(btrim(COALESCE(p.email, '')), ''),
    p.currency_code,
    p.is_active
  INTO
    _prop_name,
    _prop_addr,
    _prop_phone,
    _prop_email,
    _prop_currency,
    _prop_active
  FROM public.properties AS p
  WHERE p.org_id = _res.org_id
    AND p.id = _res.property_id
  FOR SHARE;

  IF NOT FOUND OR NOT _prop_active THEN
    RAISE EXCEPTION 'Cannot issue invoice for an inactive property'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT
    NULLIF(btrim(COALESCE(hs.legal_name, '')), ''),
    NULLIF(btrim(COALESCE(hs.gstin, '')), '')
  INTO _hs_legal_name, _hs_gstin
  FROM public.hotel_settings AS hs
  WHERE hs.org_id = _res.org_id
    AND hs.property_id = _res.property_id;

  SELECT g.full_name, g.mobile
  INTO _guest_name, _guest_mobile
  FROM public.guests AS g
  WHERE g.org_id = _res.org_id
    AND g.property_id = _res.property_id
    AND g.id = _res.guest_id;

  SELECT
    COALESCE(string_agg(rm.room_number, ', ' ORDER BY rm.room_number), ''),
    COALESCE(SUM(rr.adults::integer), 0),
    COALESCE(SUM(rr.children::integer), 0)
  INTO _room_summary, _total_adults, _total_children
  FROM public.reservation_rooms AS rr
  JOIN public.rooms AS rm
    ON rm.org_id = rr.org_id AND rm.property_id = rr.property_id AND rm.id = rr.room_id
  WHERE rr.org_id = _res.org_id
    AND rr.property_id = _res.property_id
    AND rr.reservation_id = _res.id;

  IF _room_summary = '' THEN
    RAISE EXCEPTION 'Cannot issue invoice for a reservation with no rooms'
      USING ERRCODE = 'P0001';
  END IF;

  -- Only check uninvoiced charges; charges attached to a VOIDED invoice stay attached there
  -- while their carry-over copies have invoice_id IS NULL.
  SELECT COUNT(*)::integer
  INTO _linked_charge_cnt
  FROM public.folio_charges AS fc
  JOIN public.invoices AS inv
    ON inv.org_id = fc.org_id AND inv.property_id = fc.property_id AND inv.id = fc.invoice_id
  WHERE fc.org_id = _res.org_id
    AND fc.property_id = _res.property_id
    AND fc.reservation_id = _res.id
    AND fc.is_voided = false
    AND inv.status = 'issued';

  IF _linked_charge_cnt > 0 THEN
    RAISE EXCEPTION 'One or more manual charges are already linked to an issued invoice'
      USING ERRCODE = 'P0001';
  END IF;

  -- Pass 1: lock tax rules FOR SHARE and compute header totals
  FOR _rr IN
    SELECT
      rr.id AS reservation_room_id,
      rm.room_number,
      rt.name AS room_type_name,
      c.out_days,
      c.out_extra_adults,
      c.out_extra_children,
      c.out_per_24h_total_paise,
      c.out_total_before_tax_paise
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
      AND rr.reservation_id = _res.id
    ORDER BY rm.room_number ASC, rr.id ASC
  LOOP
    SELECT
      tr.out_id,
      tr.out_name,
      tr.out_tax_rate_bps,
      tr.out_split_mode,
      tr.out_component_1_label,
      tr.out_component_2_label,
      tr.out_sac_code
    INTO _rule
    FROM public.select_room_tax_rule(
      _res.org_id,
      _res.property_id,
      _rr.out_per_24h_total_paise
    ) AS tr;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'No tax rule matches this charge; add a rule in Settings (use 0%% if the hotel charges no tax)'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT
      t.out_tax_amount_paise,
      t.out_component_1_paise,
      t.out_component_2_paise
    INTO _tax_calc
    FROM public.compute_line_tax_paise(
      _rr.out_total_before_tax_paise,
      _rule.out_tax_rate_bps,
      _rule.out_split_mode
    ) AS t;

    _subtotal := _subtotal + _rr.out_total_before_tax_paise;
    _tax_total := _tax_total + _tax_calc.out_tax_amount_paise;
  END LOOP;

  -- Check manual_charges tax rule if any uninvoiced non-voided manual charges exist
  PERFORM 1
  FROM public.folio_charges AS fc
  WHERE fc.org_id = _res.org_id
    AND fc.property_id = _res.property_id
    AND fc.reservation_id = _res.id
    AND fc.is_voided = false
    AND fc.invoice_id IS NULL
  LIMIT 1;

  IF FOUND THEN
    SELECT
      tr.id,
      tr.name,
      tr.tax_rate_bps,
      tr.split_mode,
      tr.component_1_label,
      tr.component_2_label,
      tr.sac_code
    INTO _manual_rule
    FROM public.property_tax_rules AS tr
    WHERE tr.org_id = _res.org_id
      AND tr.property_id = _res.property_id
      AND tr.is_active = true
      AND tr.charge_scope = 'manual_charges'
    LIMIT 1
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'No tax rule matches this charge; add a rule in Settings (use 0%% if the hotel charges no tax)'
        USING ERRCODE = 'P0001';
    END IF;
    _has_manual_rule := true;

    FOR _fc IN
      SELECT fc.amount_paise
      FROM public.folio_charges AS fc
      WHERE fc.org_id = _res.org_id
        AND fc.property_id = _res.property_id
        AND fc.reservation_id = _res.id
        AND fc.is_voided = false
        AND fc.invoice_id IS NULL
      ORDER BY fc.created_at ASC, fc.id ASC
    LOOP
      SELECT
        t.out_tax_amount_paise,
        t.out_component_1_paise,
        t.out_component_2_paise
      INTO _tax_calc
      FROM public.compute_line_tax_paise(
        _fc.amount_paise::bigint,
        _manual_rule.tax_rate_bps,
        _manual_rule.split_mode
      ) AS t;

      _subtotal := _subtotal + _fc.amount_paise::bigint;
      _tax_total := _tax_total + _tax_calc.out_tax_amount_paise;
    END LOOP;
  END IF;

  _grand_total := _subtotal + _tax_total;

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

  _balance_due := _grand_total - _net_paid;

  -- Allocate gapless invoice number only after every check succeeds
  _inv_number := public.next_property_document_number(
    _res.org_id,
    _res.property_id,
    'invoice'
  );

  PERFORM set_config('hms.allow_invoice_write', 'on', true);

  INSERT INTO public.invoices (
    org_id,
    property_id,
    reservation_id,
    invoice_number,
    status,
    replaces_invoice_id,
    hotel_legal_name,
    hotel_gstin,
    property_name,
    property_address,
    property_phone,
    property_email,
    guest_name,
    guest_mobile,
    room_numbers_summary,
    days,
    total_adults,
    total_children,
    actual_checked_in_at,
    actual_checked_out_at,
    currency_code,
    subtotal_before_tax_paise,
    tax_total_paise,
    grand_total_paise,
    net_paid_at_issue_paise,
    balance_due_at_issue_paise,
    issued_by,
    idempotency_key,
    idempotency_hash
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    _inv_number,
    'issued',
    _replaces_inv_id,
    _hs_legal_name,
    _hs_gstin,
    _prop_name,
    _prop_addr,
    _prop_phone,
    _prop_email,
    _guest_name,
    _guest_mobile,
    _room_summary,
    _res.days,
    _total_adults,
    _total_children,
    _res.checked_in_at,
    _res.checked_out_at,
    _prop_currency,
    _subtotal,
    _tax_total,
    _grand_total,
    _net_paid,
    _balance_due,
    _user_id,
    _clean_key,
    _payload_hash
  )
  RETURNING id, issued_at INTO _new_inv_id, _new_inv_at;

  -- Pass 2: insert room invoice lines using the same FOR SHARE locked rule selector
  FOR _rr IN
    SELECT
      rr.id AS reservation_room_id,
      rm.room_number,
      rt.name AS room_type_name,
      c.out_days,
      c.out_extra_adults,
      c.out_extra_children,
      c.out_per_24h_total_paise,
      c.out_total_before_tax_paise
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
      AND rr.reservation_id = _res.id
    ORDER BY rm.room_number ASC, rr.id ASC
  LOOP
    SELECT
      tr.out_id,
      tr.out_name,
      tr.out_tax_rate_bps,
      tr.out_split_mode,
      tr.out_component_1_label,
      tr.out_component_2_label,
      tr.out_sac_code
    INTO _rule
    FROM public.select_room_tax_rule(
      _res.org_id,
      _res.property_id,
      _rr.out_per_24h_total_paise
    ) AS tr;

    SELECT
      t.out_tax_amount_paise,
      t.out_component_1_paise,
      t.out_component_2_paise
    INTO _tax_calc
    FROM public.compute_line_tax_paise(
      _rr.out_total_before_tax_paise,
      _rule.out_tax_rate_bps,
      _rule.out_split_mode
    ) AS t;

    _desc := 'Room ' || _rr.room_number || ' - ' || _rr.room_type_name
      || ' (' || _res.days || ' x 24h';
    IF _rr.out_extra_adults > 0 THEN
      _desc := _desc || ', ' || _rr.out_extra_adults
        || CASE WHEN _rr.out_extra_adults = 1 THEN ' extra adult' ELSE ' extra adults' END;
    END IF;
    IF _rr.out_extra_children > 0 THEN
      _desc := _desc || ', ' || _rr.out_extra_children
        || CASE WHEN _rr.out_extra_children = 1 THEN ' extra child' ELSE ' extra children' END;
    END IF;
    _desc := left(_desc || ')', 300);

    _line_order := _line_order + 1;

    INSERT INTO public.invoice_lines (
      org_id,
      property_id,
      invoice_id,
      line_order,
      line_kind,
      source_reservation_room_id,
      source_folio_charge_id,
      description,
      quantity,
      unit_amount_paise,
      amount_before_tax_paise,
      tax_rule_id,
      tax_rule_name,
      tax_rate_bps,
      tax_split_mode,
      tax_component_1_label,
      tax_component_2_label,
      tax_sac_code,
      tax_component_1_paise,
      tax_component_2_paise,
      tax_amount_paise,
      line_total_paise
    )
    VALUES (
      _res.org_id,
      _res.property_id,
      _new_inv_id,
      _line_order,
      'room',
      _rr.reservation_room_id,
      NULL,
      _desc,
      _rr.out_days,
      _rr.out_per_24h_total_paise,
      _rr.out_total_before_tax_paise,
      _rule.out_id,
      _rule.out_name,
      _rule.out_tax_rate_bps,
      _rule.out_split_mode,
      _rule.out_component_1_label,
      _rule.out_component_2_label,
      _rule.out_sac_code,
      _tax_calc.out_component_1_paise,
      _tax_calc.out_component_2_paise,
      _tax_calc.out_tax_amount_paise,
      _rr.out_total_before_tax_paise + _tax_calc.out_tax_amount_paise
    );
  END LOOP;

  -- Insert manual invoice lines only for UNINVOICED non-voided charges
  IF _has_manual_rule THEN
    FOR _fc IN
      SELECT
        fc.id AS folio_charge_id,
        fc.description,
        fc.amount_paise
      FROM public.folio_charges AS fc
      WHERE fc.org_id = _res.org_id
        AND fc.property_id = _res.property_id
        AND fc.reservation_id = _res.id
        AND fc.is_voided = false
        AND fc.invoice_id IS NULL
      ORDER BY fc.created_at ASC, fc.id ASC
    LOOP
      SELECT
        t.out_tax_amount_paise,
        t.out_component_1_paise,
        t.out_component_2_paise
      INTO _tax_calc
      FROM public.compute_line_tax_paise(
        _fc.amount_paise::bigint,
        _manual_rule.tax_rate_bps,
        _manual_rule.split_mode
      ) AS t;

      _line_order := _line_order + 1;

      INSERT INTO public.invoice_lines (
        org_id,
        property_id,
        invoice_id,
        line_order,
        line_kind,
        source_reservation_room_id,
        source_folio_charge_id,
        description,
        quantity,
        unit_amount_paise,
        amount_before_tax_paise,
        tax_rule_id,
        tax_rule_name,
        tax_rate_bps,
        tax_split_mode,
        tax_component_1_label,
        tax_component_2_label,
        tax_sac_code,
        tax_component_1_paise,
        tax_component_2_paise,
        tax_amount_paise,
        line_total_paise
      )
      VALUES (
        _res.org_id,
        _res.property_id,
        _new_inv_id,
        _line_order,
        'manual',
        NULL,
        _fc.folio_charge_id,
        left(_fc.description, 300),
        1,
        _fc.amount_paise::bigint,
        _fc.amount_paise::bigint,
        _manual_rule.id,
        _manual_rule.name,
        _manual_rule.tax_rate_bps,
        _manual_rule.split_mode,
        _manual_rule.component_1_label,
        _manual_rule.component_2_label,
        _manual_rule.sac_code,
        _tax_calc.out_component_1_paise,
        _tax_calc.out_component_2_paise,
        _tax_calc.out_tax_amount_paise,
        _fc.amount_paise::bigint + _tax_calc.out_tax_amount_paise
      );
    END LOOP;
  END IF;

  PERFORM set_config('hms.allow_invoice_write', 'off', true);

  -- Verify inserted lines sum exactly to header totals (rolls back whole tx on mismatch)
  SELECT
    COALESCE(SUM(l.amount_before_tax_paise), 0),
    COALESCE(SUM(l.tax_amount_paise), 0),
    COALESCE(SUM(l.line_total_paise), 0)
  INTO _check_sub, _check_tax, _check_grand
  FROM public.invoice_lines AS l
  WHERE l.org_id = _res.org_id
    AND l.property_id = _res.property_id
    AND l.invoice_id = _new_inv_id;

  IF _check_sub <> _subtotal
     OR _check_tax <> _tax_total
     OR _check_grand <> _grand_total
  THEN
    RAISE EXCEPTION 'Invoice line totals (% / % / %) do not match header totals (% / % / %)',
      _check_sub, _check_tax, _check_grand, _subtotal, _tax_total, _grand_total
      USING ERRCODE = 'P0001';
  END IF;

  -- Link all uninvoiced non-voided manual folio_charges to the new invoice
  PERFORM set_config('hms.allow_folio_invoice_link', 'on', true);

  UPDATE public.folio_charges
  SET invoice_id = _new_inv_id
  WHERE org_id = _res.org_id
    AND property_id = _res.property_id
    AND reservation_id = _res.id
    AND is_voided = false
    AND invoice_id IS NULL;

  PERFORM set_config('hms.allow_folio_invoice_link', 'off', true);

  INSERT INTO public.reservation_history (
    org_id, property_id, reservation_id, event_type,
    from_status, to_status, reason, details, actor_user_id
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    'invoice_issued',
    _res.status,
    _res.status,
    NULL,
    jsonb_build_object(
      'invoice_id', _new_inv_id,
      'invoice_number', _inv_number,
      'replaces_invoice_id', _replaces_inv_id,
      'subtotal_before_tax_paise', _subtotal,
      'tax_total_paise', _tax_total,
      'grand_total_paise', _grand_total
    ),
    _user_id
  );

  RETURN QUERY
  SELECT
    _new_inv_id AS out_invoice_id,
    _inv_number AS out_invoice_number,
    'issued'::text AS out_status,
    _subtotal AS out_subtotal_before_tax_paise,
    _tax_total AS out_tax_total_paise,
    _grand_total AS out_grand_total_paise,
    _net_paid AS out_net_paid_at_issue_paise,
    _balance_due AS out_balance_due_at_issue_paise,
    _new_inv_at AS out_issued_at,
    false AS out_was_replay;
END;
$$;

-- ------------------------------------------------------------
-- 6. UPDATE get_invoice (VOID, CREDIT NOTE & REPLACEMENT LINKS)
-- ------------------------------------------------------------

DROP FUNCTION public.get_invoice(uuid);

CREATE FUNCTION public.get_invoice(
  _invoice_id uuid
)
RETURNS TABLE (
  out_invoice_id                      uuid,
  out_org_id                          uuid,
  out_property_id                     uuid,
  out_reservation_id                  uuid,
  out_invoice_number                  text,
  out_status                          text,
  out_hotel_legal_name                text,
  out_hotel_gstin                     text,
  out_property_name                   text,
  out_property_address                text,
  out_property_phone                  text,
  out_property_email                  text,
  out_guest_name                      text,
  out_guest_mobile                    text,
  out_room_numbers_summary            text,
  out_days                            integer,
  out_total_adults                    integer,
  out_total_children                  integer,
  out_actual_checked_in_at            timestamptz,
  out_actual_checked_out_at           timestamptz,
  out_currency_code                   text,
  out_subtotal_before_tax_paise       bigint,
  out_tax_total_paise                 bigint,
  out_grand_total_paise               bigint,
  out_net_paid_at_issue_paise         bigint,
  out_balance_due_at_issue_paise      bigint,
  out_issued_by                       uuid,
  out_issued_at                       timestamptz,
  out_voided_at                       timestamptz,
  out_voided_by                       uuid,
  out_void_reason                     text,
  out_credit_note_id                  uuid,
  out_credit_note_number              text,
  out_replaces_invoice_id             uuid,
  out_replaces_invoice_number         text,
  out_replaced_by_invoice_id          uuid,
  out_replaced_by_invoice_number      text,
  out_lines                           jsonb,
  out_payments_after_issue            jsonb,
  out_live_net_paid_paise             bigint,
  out_live_payments_after_issue_paise bigint,
  out_live_balance_due_paise          bigint,
  out_print_count                     integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id               uuid := auth.uid();
  _inv_id                uuid;
  _inv_org_id            uuid;
  _inv_prop_id           uuid;
  _inv_res_id            uuid;
  _inv_number            text;
  _inv_status            text;
  _inv_legal_name        text;
  _inv_gstin             text;
  _inv_prop_name         text;
  _inv_prop_addr         text;
  _inv_prop_phone        text;
  _inv_prop_email        text;
  _inv_guest_name        text;
  _inv_guest_mobile      text;
  _inv_rooms_summary     text;
  _inv_days              integer;
  _inv_adults            integer;
  _inv_children          integer;
  _inv_checked_in_at     timestamptz;
  _inv_checked_out_at    timestamptz;
  _inv_currency          char(3);
  _inv_sub               bigint;
  _inv_tax               bigint;
  _inv_grand             bigint;
  _inv_net_paid_issue    bigint;
  _inv_bal_issue         bigint;
  _inv_issued_by         uuid;
  _inv_issued_at         timestamptz;
  _inv_voided_at         timestamptz;
  _inv_voided_by         uuid;
  _inv_void_reason       text;
  _inv_cn_id             uuid;
  _inv_cn_number         text;
  _inv_replaces_id       uuid;
  _inv_replaces_number   text;
  _inv_replaced_by_id    uuid;
  _inv_replaced_by_no    text;
  _role                  text;
  _lines                 jsonb;
  _payments_after        jsonb;
  _live_net_paid         bigint := 0;
  _live_after_net        bigint := 0;
  _print_count           integer := 0;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT
    i.id,
    i.org_id,
    i.property_id,
    i.reservation_id,
    i.invoice_number,
    i.status,
    i.hotel_legal_name,
    i.hotel_gstin,
    i.property_name,
    i.property_address,
    i.property_phone,
    i.property_email,
    i.guest_name,
    i.guest_mobile,
    i.room_numbers_summary,
    i.days,
    i.total_adults,
    i.total_children,
    i.actual_checked_in_at,
    i.actual_checked_out_at,
    i.currency_code,
    i.subtotal_before_tax_paise,
    i.tax_total_paise,
    i.grand_total_paise,
    i.net_paid_at_issue_paise,
    i.balance_due_at_issue_paise,
    i.issued_by,
    i.issued_at,
    i.voided_at,
    i.voided_by,
    i.void_reason,
    i.credit_note_id,
    i.replaces_invoice_id
  INTO
    _inv_id,
    _inv_org_id,
    _inv_prop_id,
    _inv_res_id,
    _inv_number,
    _inv_status,
    _inv_legal_name,
    _inv_gstin,
    _inv_prop_name,
    _inv_prop_addr,
    _inv_prop_phone,
    _inv_prop_email,
    _inv_guest_name,
    _inv_guest_mobile,
    _inv_rooms_summary,
    _inv_days,
    _inv_adults,
    _inv_children,
    _inv_checked_in_at,
    _inv_checked_out_at,
    _inv_currency,
    _inv_sub,
    _inv_tax,
    _inv_grand,
    _inv_net_paid_issue,
    _inv_bal_issue,
    _inv_issued_by,
    _inv_issued_at,
    _inv_voided_at,
    _inv_voided_by,
    _inv_void_reason,
    _inv_cn_id,
    _inv_replaces_id
  FROM public.invoices AS i
  WHERE i.id = _invoice_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or invoice not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_inv_org_id, _inv_prop_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting') THEN
    RAISE EXCEPTION 'Access denied or invoice not found' USING ERRCODE = '42501';
  END IF;

  IF _inv_cn_id IS NOT NULL THEN
    SELECT cn.credit_note_number
    INTO _inv_cn_number
    FROM public.credit_notes AS cn
    WHERE cn.org_id = _inv_org_id
      AND cn.property_id = _inv_prop_id
      AND cn.id = _inv_cn_id;
  END IF;

  IF _inv_replaces_id IS NOT NULL THEN
    SELECT ri.invoice_number
    INTO _inv_replaces_number
    FROM public.invoices AS ri
    WHERE ri.org_id = _inv_org_id
      AND ri.property_id = _inv_prop_id
      AND ri.id = _inv_replaces_id;
  END IF;

  SELECT ni.id, ni.invoice_number
  INTO _inv_replaced_by_id, _inv_replaced_by_no
  FROM public.invoices AS ni
  WHERE ni.org_id = _inv_org_id
    AND ni.property_id = _inv_prop_id
    AND ni.replaces_invoice_id = _inv_id
  ORDER BY ni.issued_at DESC, ni.id DESC
  LIMIT 1;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', l.id,
        'line_order', l.line_order,
        'line_kind', l.line_kind,
        'source_reservation_room_id', l.source_reservation_room_id,
        'source_folio_charge_id', l.source_folio_charge_id,
        'description', l.description,
        'quantity', l.quantity,
        'unit_amount_paise', l.unit_amount_paise,
        'amount_before_tax_paise', l.amount_before_tax_paise,
        'tax_rule_id', l.tax_rule_id,
        'tax_rule_name', l.tax_rule_name,
        'tax_rate_bps', l.tax_rate_bps,
        'tax_split_mode', l.tax_split_mode,
        'tax_component_1_label', l.tax_component_1_label,
        'tax_component_2_label', l.tax_component_2_label,
        'tax_sac_code', l.tax_sac_code,
        'tax_component_1_paise', l.tax_component_1_paise,
        'tax_component_2_paise', l.tax_component_2_paise,
        'tax_amount_paise', l.tax_amount_paise,
        'line_total_paise', l.line_total_paise
      )
      ORDER BY l.line_order ASC
    ),
    '[]'::jsonb
  )
  INTO _lines
  FROM public.invoice_lines AS l
  WHERE l.org_id = _inv_org_id
    AND l.property_id = _inv_prop_id
    AND l.invoice_id = _inv_id;

  SELECT
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', py.id,
          'invoice_id', py.invoice_id,
          'entry_kind', py.entry_kind,
          'payment_method', py.payment_method,
          'amount_paise', py.amount_paise,
          'currency_code', py.currency_code,
          'receipt_number', py.receipt_number,
          'reference_no', py.reference_no,
          'note', py.note,
          'received_at', py.received_at,
          'received_by', py.received_by
        )
        ORDER BY py.received_at ASC, py.id ASC
      ),
      '[]'::jsonb
    ),
    COALESCE(
      SUM(
        CASE
          WHEN py.entry_kind IN ('advance', 'settlement') THEN py.amount_paise::bigint
          ELSE -(py.amount_paise::bigint)
        END
      ),
      0
    )
  INTO _payments_after, _live_after_net
  FROM public.payments AS py
  WHERE py.org_id = _inv_org_id
    AND py.property_id = _inv_prop_id
    AND py.reservation_id = _inv_res_id
    AND (py.invoice_id = _inv_id OR py.received_at > _inv_issued_at);

  SELECT COALESCE(
    SUM(
      CASE
        WHEN py.entry_kind IN ('advance', 'settlement') THEN py.amount_paise::bigint
        ELSE -(py.amount_paise::bigint)
      END
    ),
    0
  )
  INTO _live_net_paid
  FROM public.payments AS py
  WHERE py.org_id = _inv_org_id
    AND py.property_id = _inv_prop_id
    AND py.reservation_id = _inv_res_id;

  SELECT COALESCE(MAX(pl.print_number), 0)::integer
  INTO _print_count
  FROM public.invoice_print_logs AS pl
  WHERE pl.org_id = _inv_org_id
    AND pl.property_id = _inv_prop_id
    AND pl.invoice_id = _inv_id;

  RETURN QUERY
  SELECT
    _inv_id AS out_invoice_id,
    _inv_org_id AS out_org_id,
    _inv_prop_id AS out_property_id,
    _inv_res_id AS out_reservation_id,
    _inv_number AS out_invoice_number,
    _inv_status AS out_status,
    _inv_legal_name AS out_hotel_legal_name,
    _inv_gstin AS out_hotel_gstin,
    _inv_prop_name AS out_property_name,
    _inv_prop_addr AS out_property_address,
    _inv_prop_phone AS out_property_phone,
    _inv_prop_email AS out_property_email,
    _inv_guest_name AS out_guest_name,
    _inv_guest_mobile AS out_guest_mobile,
    _inv_rooms_summary AS out_room_numbers_summary,
    _inv_days AS out_days,
    _inv_adults AS out_total_adults,
    _inv_children AS out_total_children,
    _inv_checked_in_at AS out_actual_checked_in_at,
    _inv_checked_out_at AS out_actual_checked_out_at,
    _inv_currency::text AS out_currency_code,
    _inv_sub AS out_subtotal_before_tax_paise,
    _inv_tax AS out_tax_total_paise,
    _inv_grand AS out_grand_total_paise,
    _inv_net_paid_issue AS out_net_paid_at_issue_paise,
    _inv_bal_issue AS out_balance_due_at_issue_paise,
    _inv_issued_by AS out_issued_by,
    _inv_issued_at AS out_issued_at,
    _inv_voided_at AS out_voided_at,
    _inv_voided_by AS out_voided_by,
    _inv_void_reason AS out_void_reason,
    _inv_cn_id AS out_credit_note_id,
    _inv_cn_number AS out_credit_note_number,
    _inv_replaces_id AS out_replaces_invoice_id,
    _inv_replaces_number AS out_replaces_invoice_number,
    _inv_replaced_by_id AS out_replaced_by_invoice_id,
    _inv_replaced_by_no AS out_replaced_by_invoice_number,
    _lines AS out_lines,
    _payments_after AS out_payments_after_issue,
    _live_net_paid AS out_live_net_paid_paise,
    _live_after_net AS out_live_payments_after_issue_paise,
    (_inv_grand - _live_net_paid) AS out_live_balance_due_paise,
    _print_count AS out_print_count;
END;
$$;

-- ------------------------------------------------------------
-- 7. RPC: get_credit_note
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_credit_note(
  _credit_note_id uuid
)
RETURNS TABLE (
  out_credit_note_id            uuid,
  out_org_id                    uuid,
  out_property_id               uuid,
  out_reservation_id            uuid,
  out_original_invoice_id       uuid,
  out_credit_note_number        text,
  out_original_invoice_number   text,
  out_replacement_invoice_id    uuid,
  out_replacement_invoice_number text,
  out_hotel_legal_name          text,
  out_hotel_gstin               text,
  out_property_name             text,
  out_property_address          text,
  out_property_phone            text,
  out_property_email            text,
  out_guest_name                text,
  out_guest_mobile              text,
  out_currency_code             text,
  out_subtotal_before_tax_paise bigint,
  out_tax_total_paise           bigint,
  out_total_paise               bigint,
  out_reason                    text,
  out_approved_by               uuid,
  out_issued_at                 timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id          uuid := auth.uid();
  _cn_id            uuid;
  _cn_org_id        uuid;
  _cn_prop_id       uuid;
  _cn_res_id        uuid;
  _cn_orig_inv_id   uuid;
  _cn_number        text;
  _cn_orig_inv_no   text;
  _cn_legal_name    text;
  _cn_gstin         text;
  _cn_prop_name     text;
  _cn_prop_addr     text;
  _cn_prop_phone    text;
  _cn_prop_email    text;
  _cn_guest_name    text;
  _cn_guest_mobile  text;
  _cn_currency      char(3);
  _cn_sub           bigint;
  _cn_tax           bigint;
  _cn_total         bigint;
  _cn_reason        text;
  _cn_approved_by   uuid;
  _cn_issued_at     timestamptz;
  _repl_inv_id      uuid;
  _repl_inv_no      text;
  _role             text;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT
    cn.id,
    cn.org_id,
    cn.property_id,
    cn.reservation_id,
    cn.original_invoice_id,
    cn.credit_note_number,
    cn.original_invoice_number,
    cn.hotel_legal_name,
    cn.hotel_gstin,
    cn.property_name,
    cn.property_address,
    cn.property_phone,
    cn.property_email,
    cn.guest_name,
    cn.guest_mobile,
    cn.currency_code,
    cn.subtotal_before_tax_paise,
    cn.tax_total_paise,
    cn.total_paise,
    cn.reason,
    cn.approved_by,
    cn.issued_at
  INTO
    _cn_id,
    _cn_org_id,
    _cn_prop_id,
    _cn_res_id,
    _cn_orig_inv_id,
    _cn_number,
    _cn_orig_inv_no,
    _cn_legal_name,
    _cn_gstin,
    _cn_prop_name,
    _cn_prop_addr,
    _cn_prop_phone,
    _cn_prop_email,
    _cn_guest_name,
    _cn_guest_mobile,
    _cn_currency,
    _cn_sub,
    _cn_tax,
    _cn_total,
    _cn_reason,
    _cn_approved_by,
    _cn_issued_at
  FROM public.credit_notes AS cn
  WHERE cn.id = _credit_note_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or credit note not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_cn_org_id, _cn_prop_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting') THEN
    RAISE EXCEPTION 'Access denied or credit note not found' USING ERRCODE = '42501';
  END IF;

  SELECT ri.id, ri.invoice_number
  INTO _repl_inv_id, _repl_inv_no
  FROM public.invoices AS ri
  WHERE ri.org_id = _cn_org_id
    AND ri.property_id = _cn_prop_id
    AND ri.replaces_invoice_id = _cn_orig_inv_id
  ORDER BY ri.issued_at DESC, ri.id DESC
  LIMIT 1;

  RETURN QUERY
  SELECT
    _cn_id AS out_credit_note_id,
    _cn_org_id AS out_org_id,
    _cn_prop_id AS out_property_id,
    _cn_res_id AS out_reservation_id,
    _cn_orig_inv_id AS out_original_invoice_id,
    _cn_number AS out_credit_note_number,
    _cn_orig_inv_no AS out_original_invoice_number,
    _repl_inv_id AS out_replacement_invoice_id,
    _repl_inv_no AS out_replacement_invoice_number,
    _cn_legal_name AS out_hotel_legal_name,
    _cn_gstin AS out_hotel_gstin,
    _cn_prop_name AS out_property_name,
    _cn_prop_addr AS out_property_address,
    _cn_prop_phone AS out_property_phone,
    _cn_prop_email AS out_property_email,
    _cn_guest_name AS out_guest_name,
    _cn_guest_mobile AS out_guest_mobile,
    _cn_currency::text AS out_currency_code,
    _cn_sub AS out_subtotal_before_tax_paise,
    _cn_tax AS out_tax_total_paise,
    _cn_total AS out_total_paise,
    _cn_reason AS out_reason,
    _cn_approved_by AS out_approved_by,
    _cn_issued_at AS out_issued_at;
END;
$$;

-- ------------------------------------------------------------
-- 8. SINGLE ACTIVE MANUAL CHARGE SUM RULE & UPDATED FOLIO RPCS
-- ------------------------------------------------------------

-- Single source of truth for active manual charges:
--   not voided AND (invoice_id IS NULL OR linked invoice has status = 'issued').
-- Charges attached to a voided invoice stay there for history only while their
-- carried-over uninvoiced copies remain active (prevents double counting).
CREATE OR REPLACE FUNCTION public.sum_active_manual_charges_paise(
  _org_id         uuid,
  _property_id    uuid,
  _reservation_id uuid
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(SUM(fc.amount_paise::bigint), 0)
  FROM public.folio_charges AS fc
  LEFT JOIN public.invoices AS inv
    ON inv.org_id = fc.org_id
   AND inv.property_id = fc.property_id
   AND inv.id = fc.invoice_id
  WHERE fc.org_id = _org_id
    AND fc.property_id = _property_id
    AND fc.reservation_id = _reservation_id
    AND fc.is_voided = false
    AND (fc.invoice_id IS NULL OR inv.status = 'issued');
$$;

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
  _ex_id               uuid;
  _ex_res_id           uuid;
  _ex_hash             text;
  _ex_kind             text;
  _ex_desc             text;
  _ex_amount           integer;
  _ex_reason           text;
  _ex_created_at       timestamptz;
  _fd_limit            integer := 0;
  _existing_active_sum bigint := 0;
  _new_id              uuid;
  _new_created_at      timestamptz;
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

  SELECT
    fc.id,
    fc.reservation_id,
    fc.idempotency_hash,
    fc.charge_kind,
    fc.description,
    fc.amount_paise,
    fc.reason,
    fc.created_at
  INTO
    _ex_id,
    _ex_res_id,
    _ex_hash,
    _ex_kind,
    _ex_desc,
    _ex_amount,
    _ex_reason,
    _ex_created_at
  FROM public.folio_charges AS fc
  WHERE fc.org_id = _res.org_id
    AND fc.property_id = _res.property_id
    AND fc.idempotency_key = _clean_key;

  IF FOUND THEN
    IF _ex_res_id <> _res.id THEN
      RAISE EXCEPTION 'Charge idempotency key already used for a different reservation'
        USING ERRCODE = '23505';
    END IF;
    IF _ex_hash <> _payload_hash THEN
      RAISE EXCEPTION 'Charge idempotency key already used with different details'
        USING ERRCODE = '23505';
    END IF;

    RETURN QUERY
    SELECT
      _ex_id AS out_charge_id,
      _ex_kind AS out_charge_kind,
      _ex_desc AS out_description,
      _ex_amount AS out_amount_paise,
      _ex_reason AS out_reason,
      _ex_created_at AS out_created_at,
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

    _existing_active_sum := public.sum_active_manual_charges_paise(
      _res.org_id,
      _res.property_id,
      _res.id
    );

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
  RETURNING id, created_at INTO _new_id, _new_created_at;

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
      'charge_id', _new_id,
      'charge_kind', _charge_kind,
      'description', _clean_desc,
      'amount_paise', _amount_paise
    ),
    _user_id
  );

  RETURN QUERY
  SELECT
    _new_id AS out_charge_id,
    _charge_kind AS out_charge_kind,
    _clean_desc AS out_description,
    _amount_paise AS out_amount_paise,
    _clean_rsn AS out_reason,
    _new_created_at AS out_created_at,
    false AS out_was_replay;
END;
$$;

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
          'invoice_status', inv.status,
          'is_active_in_folio', (NOT fc.is_voided AND (fc.invoice_id IS NULL OR inv.status = 'issued')),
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
    )
  INTO _manual_charges
  FROM public.folio_charges AS fc
  LEFT JOIN public.invoices AS inv
    ON inv.org_id = fc.org_id
   AND inv.property_id = fc.property_id
   AND inv.id = fc.invoice_id
  WHERE fc.org_id = _res.org_id
    AND fc.property_id = _res.property_id
    AND fc.reservation_id = _res.id;

  IF _charges_waived THEN
    _manual_sub := 0;
  ELSE
    _manual_sub := public.sum_active_manual_charges_paise(
      _res.org_id,
      _res.property_id,
      _res.id
    );
  END IF;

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
-- 9. EXECUTE PRIVILEGE HARDENING
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.guard_credit_notes_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_credit_notes_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_credit_note_changes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_invoices_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_invoice_changes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sum_active_manual_charges_paise(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.void_invoice_and_issue_credit_note(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_invoice_and_issue_credit_note(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.issue_invoice(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_invoice(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_invoice(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_invoice(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.get_credit_note(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_credit_note(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.add_folio_charge(uuid, text, text, integer, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_folio_charge(uuid, text, text, integer, text, text, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.get_reservation_folio(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_reservation_folio(uuid) TO authenticated;

COMMIT;
