-- ============================================================
-- Phase 3a Stage 2: Configurable Tax Rules, Locked Invoices & Print Logs
-- ============================================================
-- Strictly Stage 2 only (no credit notes, void, overstay charges, waive, or reports):
--   - property_tax_rules: half-open [min, max) tariff bands per 24h room,
--     manual_charges rule, non-overlapping GiST exclusion constraint, manager writes,
--     no deletes, NO hardcoded rates, NO default rows
--   - invoices: immutable snapshots from server records, gapless invoice_number,
--     at most one status='issued' invoice per reservation, idempotent
--   - invoice_lines: immutable per-line tax breakdown in exact integer math
--   - invoice_print_logs + record_invoice_print(): append-only print counter
--     returning 'ORIGINAL' for #1 and 'DUPLICATE' for #2+
--   - compute_line_tax_paise(): pure integer half-up rounding & exact split
--   - issue_invoice(): checked_out stays only, locks reservation FOR UPDATE,
--     links manual folio_charges via existing hms.allow_folio_invoice_link flag
--   - record_payment(): allows _invoice_id referencing an issued invoice of the
--     same reservation without editing the invoice
--   - get_invoice(): immutable invoice + lines + live payments after issue
--   - reservation_history: adds 'invoice_issued' event type

BEGIN;

-- ------------------------------------------------------------
-- 1. RESERVATION HISTORY & COMPOSITE UNIQUE KEY FOR FOLIO CHARGES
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
      'invoice_issued'
    )
  );

ALTER TABLE public.folio_charges
  ADD CONSTRAINT uq_folio_charges_org_prop_id
    UNIQUE (org_id, property_id, id);

-- ------------------------------------------------------------
-- 2. CONFIGURABLE TAX RULES (public.property_tax_rules)
-- ------------------------------------------------------------

CREATE TABLE public.property_tax_rules (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL,
  property_id       uuid NOT NULL,
  name              text NOT NULL,
  charge_scope      text NOT NULL,
  min_tariff_paise  bigint,
  max_tariff_paise  bigint,
  tax_rate_bps      integer NOT NULL,
  split_mode        text NOT NULL,
  component_1_label text,
  component_2_label text,
  sac_code          text,
  is_active         boolean NOT NULL DEFAULT true,
  created_by        uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by        uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_property_tax_rules_org_prop_id
    UNIQUE (org_id, property_id, id),
  CONSTRAINT fk_property_tax_rules_property
    FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_tax_rules_name_len CHECK (
    char_length(btrim(name)) > 0 AND char_length(name) <= 120
  ),
  CONSTRAINT chk_tax_rules_scope CHECK (
    charge_scope IN ('room', 'manual_charges')
  ),
  CONSTRAINT chk_tax_rules_band CHECK (
    (charge_scope = 'room'
      AND min_tariff_paise IS NOT NULL
      AND min_tariff_paise >= 0
      AND min_tariff_paise <= 100000000
      AND (
        max_tariff_paise IS NULL
        OR (max_tariff_paise > min_tariff_paise AND max_tariff_paise <= 100000001)
      ))
    OR
    (charge_scope = 'manual_charges'
      AND (min_tariff_paise IS NULL OR min_tariff_paise >= 0)
      AND (max_tariff_paise IS NULL OR max_tariff_paise >= 0))
  ),
  CONSTRAINT chk_tax_rules_rate_bps CHECK (
    tax_rate_bps BETWEEN 0 AND 10000
  ),
  CONSTRAINT chk_tax_rules_split_mode CHECK (
    split_mode IN ('single', 'equal_two_part')
  ),
  CONSTRAINT chk_tax_rules_component_labels CHECK (
    (split_mode = 'single'
      AND (component_1_label IS NULL OR (char_length(btrim(component_1_label)) > 0 AND char_length(component_1_label) <= 40))
      AND component_2_label IS NULL)
    OR
    (split_mode = 'equal_two_part'
      AND component_1_label IS NOT NULL
      AND char_length(btrim(component_1_label)) > 0
      AND char_length(component_1_label) <= 40
      AND component_2_label IS NOT NULL
      AND char_length(btrim(component_2_label)) > 0
      AND char_length(component_2_label) <= 40)
  ),
  CONSTRAINT chk_tax_rules_sac_len CHECK (
    sac_code IS NULL OR (char_length(btrim(sac_code)) > 0 AND char_length(sac_code) <= 20)
  ),
  CONSTRAINT excl_property_tax_rules_room_band EXCLUDE USING gist (
    property_id extensions.gist_uuid_ops WITH =,
    int8range(min_tariff_paise, max_tariff_paise, '[)') WITH &&
  ) WHERE (is_active = true AND charge_scope = 'room')
);

CREATE UNIQUE INDEX uq_property_tax_rules_active_manual
  ON public.property_tax_rules (org_id, property_id)
  WHERE is_active = true AND charge_scope = 'manual_charges';

CREATE INDEX idx_property_tax_rules_prop_scope_active
  ON public.property_tax_rules (org_id, property_id, charge_scope, is_active);

CREATE TRIGGER trg_property_tax_rules_updated_at
  BEFORE UPDATE ON public.property_tax_rules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.guard_property_tax_rules_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'property_tax_rules rows cannot be deleted; set is_active = false instead'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.updated_at := now();
    IF auth.uid() IS NOT NULL THEN
      NEW.created_by := auth.uid();
      NEW.updated_by := auth.uid();
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'property_tax_rules tenant and audit identity columns are immutable'
      USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_property_tax_rules_guard_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.property_tax_rules
  FOR EACH ROW EXECUTE FUNCTION public.guard_property_tax_rules_write();

CREATE TRIGGER trg_audit_property_tax_rules
  AFTER INSERT OR UPDATE ON public.property_tax_rules
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

ALTER TABLE public.property_tax_rules ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.property_tax_rules FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  org_id,
  property_id,
  name,
  charge_scope,
  min_tariff_paise,
  max_tariff_paise,
  tax_rate_bps,
  split_mode,
  component_1_label,
  component_2_label,
  sac_code,
  is_active,
  created_by,
  updated_by,
  created_at,
  updated_at
) ON public.property_tax_rules TO authenticated;
GRANT INSERT (
  org_id,
  property_id,
  name,
  charge_scope,
  min_tariff_paise,
  max_tariff_paise,
  tax_rate_bps,
  split_mode,
  component_1_label,
  component_2_label,
  sac_code,
  is_active
) ON public.property_tax_rules TO authenticated;
GRANT UPDATE (
  name,
  charge_scope,
  min_tariff_paise,
  max_tariff_paise,
  tax_rate_bps,
  split_mode,
  component_1_label,
  component_2_label,
  sac_code,
  is_active
) ON public.property_tax_rules TO authenticated;

CREATE POLICY property_tax_rules_select ON public.property_tax_rules
  FOR SELECT TO authenticated
  USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

CREATE POLICY property_tax_rules_insert ON public.property_tax_rules
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_property_manager(org_id, property_id)
  );

CREATE POLICY property_tax_rules_update ON public.property_tax_rules
  FOR UPDATE TO authenticated
  USING (
    public.is_property_manager(org_id, property_id)
  )
  WITH CHECK (
    public.is_property_manager(org_id, property_id)
  );

-- ------------------------------------------------------------
-- 3. LOCKED INVOICES (public.invoices)
-- ------------------------------------------------------------

CREATE TABLE public.invoices (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL,
  property_id                uuid NOT NULL,
  reservation_id             uuid NOT NULL,
  invoice_number             text NOT NULL,
  status                     text NOT NULL DEFAULT 'issued',
  hotel_legal_name           text,
  hotel_gstin                text,
  property_name              text NOT NULL,
  property_address           text,
  property_phone             text,
  property_email             text,
  guest_name                 text NOT NULL,
  guest_mobile               text NOT NULL,
  room_numbers_summary       text NOT NULL,
  days                       integer NOT NULL,
  total_adults               integer NOT NULL,
  total_children             integer NOT NULL,
  actual_checked_in_at       timestamptz NOT NULL,
  actual_checked_out_at      timestamptz NOT NULL,
  currency_code              char(3) NOT NULL,
  subtotal_before_tax_paise  bigint NOT NULL,
  tax_total_paise            bigint NOT NULL,
  grand_total_paise          bigint NOT NULL,
  net_paid_at_issue_paise    bigint NOT NULL,
  balance_due_at_issue_paise bigint NOT NULL,
  issued_by                  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  issued_at                  timestamptz NOT NULL DEFAULT now(),
  idempotency_key            text NOT NULL,
  idempotency_hash           text NOT NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_invoices_org_prop_id
    UNIQUE (org_id, property_id, id),
  CONSTRAINT fk_invoices_property
    FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_invoices_reservation
    FOREIGN KEY (org_id, property_id, reservation_id)
    REFERENCES public.reservations(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_invoices_number_len CHECK (
    char_length(btrim(invoice_number)) BETWEEN 3 AND 40
  ),
  CONSTRAINT chk_invoices_status CHECK (
    status IN ('issued', 'voided')
  ),
  CONSTRAINT chk_invoices_days CHECK (days BETWEEN 1 AND 90),
  CONSTRAINT chk_invoices_adults CHECK (total_adults >= 0),
  CONSTRAINT chk_invoices_children CHECK (total_children >= 0),
  CONSTRAINT chk_invoices_stay_times CHECK (actual_checked_out_at >= actual_checked_in_at),
  CONSTRAINT chk_invoices_currency CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_invoices_subtotal_nonneg CHECK (subtotal_before_tax_paise >= 0),
  CONSTRAINT chk_invoices_tax_nonneg CHECK (tax_total_paise >= 0),
  CONSTRAINT chk_invoices_grand_total CHECK (
    grand_total_paise = subtotal_before_tax_paise + tax_total_paise
  ),
  CONSTRAINT chk_invoices_net_paid_nonneg CHECK (net_paid_at_issue_paise >= 0),
  CONSTRAINT chk_invoices_balance_due CHECK (
    balance_due_at_issue_paise = grand_total_paise - net_paid_at_issue_paise
  ),
  CONSTRAINT chk_invoices_idemp_len CHECK (
    char_length(btrim(idempotency_key)) BETWEEN 16 AND 128
  ),
  CONSTRAINT chk_invoices_idemp_hash CHECK (idempotency_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX uq_invoices_prop_number
  ON public.invoices (org_id, property_id, invoice_number);

CREATE UNIQUE INDEX uq_invoices_prop_idempotency
  ON public.invoices (org_id, property_id, idempotency_key);

CREATE UNIQUE INDEX uq_invoices_active_per_reservation
  ON public.invoices (org_id, property_id, reservation_id)
  WHERE status = 'issued';

CREATE INDEX idx_invoices_prop_issued
  ON public.invoices (org_id, property_id, issued_at DESC, id DESC);

-- Composite FKs linking payments & manual folio_charges to issued invoices
ALTER TABLE public.payments
  ADD CONSTRAINT fk_payments_invoice
    FOREIGN KEY (org_id, property_id, invoice_id)
    REFERENCES public.invoices(org_id, property_id, id) ON DELETE RESTRICT;

ALTER TABLE public.folio_charges
  ADD CONSTRAINT fk_folio_charges_invoice
    FOREIGN KEY (org_id, property_id, invoice_id)
    REFERENCES public.invoices(org_id, property_id, id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.guard_invoices_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT COALESCE(current_setting('hms.allow_invoice_write', true) = 'on', false) THEN
    RAISE EXCEPTION 'invoices can only be created via issue_invoice()'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status <> 'issued' THEN
    RAISE EXCEPTION 'New invoices must be created with status issued'
      USING ERRCODE = '22023';
  END IF;

  NEW.issued_at := now();
  NEW.created_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.issued_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_invoices_guard_insert
  BEFORE INSERT ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.guard_invoices_insert();

CREATE OR REPLACE FUNCTION public.prevent_invoices_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'invoices are locked and cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_invoices_immutable
  BEFORE UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.prevent_invoices_mutation();

-- Privacy-safe audit trigger for invoices: omits idempotency_key & idempotency_hash
CREATE OR REPLACE FUNCTION public.audit_invoice_changes()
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
    'invoices.issued',
    'invoices',
    NEW.id,
    jsonb_build_object('after', _clean)
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_invoices
  AFTER INSERT ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.audit_invoice_changes();

ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.invoices FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  org_id,
  property_id,
  reservation_id,
  invoice_number,
  status,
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
  issued_at,
  created_at
) ON public.invoices TO authenticated;

CREATE POLICY invoices_select ON public.invoices
  FOR SELECT TO authenticated
  USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

-- ------------------------------------------------------------
-- 4. IMMUTABLE INVOICE LINES (public.invoice_lines)
-- ------------------------------------------------------------

CREATE TABLE public.invoice_lines (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL,
  property_id                uuid NOT NULL,
  invoice_id                 uuid NOT NULL,
  line_order                 integer NOT NULL,
  line_kind                  text NOT NULL,
  source_reservation_room_id uuid,
  source_folio_charge_id     uuid,
  description                text NOT NULL,
  quantity                   integer NOT NULL,
  unit_amount_paise          bigint NOT NULL,
  amount_before_tax_paise    bigint NOT NULL,
  tax_rule_id                uuid NOT NULL,
  tax_rule_name              text NOT NULL,
  tax_rate_bps               integer NOT NULL,
  tax_split_mode             text NOT NULL,
  tax_component_1_label      text,
  tax_component_2_label      text,
  tax_sac_code               text,
  tax_component_1_paise      bigint NOT NULL,
  tax_component_2_paise      bigint NOT NULL,
  tax_amount_paise           bigint NOT NULL,
  line_total_paise           bigint NOT NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_invoice_lines_order
    UNIQUE (org_id, property_id, invoice_id, line_order),
  CONSTRAINT fk_invoice_lines_property
    FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_invoice_lines_invoice
    FOREIGN KEY (org_id, property_id, invoice_id)
    REFERENCES public.invoices(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_invoice_lines_tax_rule
    FOREIGN KEY (org_id, property_id, tax_rule_id)
    REFERENCES public.property_tax_rules(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_invoice_lines_res_room
    FOREIGN KEY (org_id, property_id, source_reservation_room_id)
    REFERENCES public.reservation_rooms(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_invoice_lines_folio_charge
    FOREIGN KEY (org_id, property_id, source_folio_charge_id)
    REFERENCES public.folio_charges(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_invoice_lines_order CHECK (line_order >= 1),
  CONSTRAINT chk_invoice_lines_kind CHECK (
    line_kind IN ('room', 'extra_person', 'manual')
  ),
  CONSTRAINT chk_invoice_lines_desc_len CHECK (
    char_length(btrim(description)) > 0 AND char_length(description) <= 300
  ),
  CONSTRAINT chk_invoice_lines_qty CHECK (quantity >= 1),
  CONSTRAINT chk_invoice_lines_unit_nonneg CHECK (unit_amount_paise >= 0),
  CONSTRAINT chk_invoice_lines_before_tax_nonneg CHECK (amount_before_tax_paise >= 0),
  CONSTRAINT chk_invoice_lines_amount_eq_qty_unit CHECK (
    amount_before_tax_paise = quantity::bigint * unit_amount_paise
  ),
  CONSTRAINT chk_invoice_lines_tax_rate CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  CONSTRAINT chk_invoice_lines_split_mode CHECK (
    tax_split_mode IN ('single', 'equal_two_part')
  ),
  CONSTRAINT chk_invoice_lines_comp1_nonneg CHECK (tax_component_1_paise >= 0),
  CONSTRAINT chk_invoice_lines_comp2_nonneg CHECK (tax_component_2_paise >= 0),
  CONSTRAINT chk_invoice_lines_tax_sum CHECK (
    tax_amount_paise = tax_component_1_paise + tax_component_2_paise
  ),
  CONSTRAINT chk_invoice_lines_total_sum CHECK (
    line_total_paise = amount_before_tax_paise + tax_amount_paise
  )
);

CREATE INDEX idx_invoice_lines_invoice
  ON public.invoice_lines (org_id, property_id, invoice_id, line_order);

CREATE OR REPLACE FUNCTION public.guard_invoice_lines_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT COALESCE(current_setting('hms.allow_invoice_write', true) = 'on', false) THEN
    RAISE EXCEPTION 'invoice_lines can only be created via issue_invoice()'
      USING ERRCODE = '42501';
  END IF;

  NEW.created_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_invoice_lines_guard_insert
  BEFORE INSERT ON public.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_lines_insert();

CREATE OR REPLACE FUNCTION public.prevent_invoice_lines_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'invoice_lines are immutable and cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_invoice_lines_immutable
  BEFORE UPDATE OR DELETE ON public.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION public.prevent_invoice_lines_mutation();

CREATE TRIGGER trg_audit_invoice_lines
  AFTER INSERT ON public.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

ALTER TABLE public.invoice_lines ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.invoice_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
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
  line_total_paise,
  created_at
) ON public.invoice_lines TO authenticated;

CREATE POLICY invoice_lines_select ON public.invoice_lines
  FOR SELECT TO authenticated
  USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

-- ------------------------------------------------------------
-- 5. APPEND-ONLY PRINT LOGS (public.invoice_print_logs)
-- ------------------------------------------------------------

CREATE TABLE public.invoice_print_logs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL,
  property_id  uuid NOT NULL,
  invoice_id   uuid NOT NULL,
  print_number integer NOT NULL,
  copy_label   text NOT NULL,
  printed_by   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  printed_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_invoice_print_logs_num
    UNIQUE (org_id, property_id, invoice_id, print_number),
  CONSTRAINT fk_invoice_print_logs_property
    FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_invoice_print_logs_invoice
    FOREIGN KEY (org_id, property_id, invoice_id)
    REFERENCES public.invoices(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_print_logs_num_pos CHECK (print_number >= 1),
  CONSTRAINT chk_print_logs_label CHECK (
    (print_number = 1 AND copy_label = 'ORIGINAL')
    OR
    (print_number > 1 AND copy_label = 'DUPLICATE')
  )
);

CREATE INDEX idx_invoice_print_logs_invoice
  ON public.invoice_print_logs (org_id, property_id, invoice_id, print_number);

CREATE OR REPLACE FUNCTION public.guard_invoice_print_logs_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT COALESCE(current_setting('hms.allow_invoice_print_log', true) = 'on', false) THEN
    RAISE EXCEPTION 'invoice_print_logs can only be written via record_invoice_print()'
      USING ERRCODE = '42501';
  END IF;

  NEW.printed_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.printed_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_invoice_print_logs_guard_insert
  BEFORE INSERT ON public.invoice_print_logs
  FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_print_logs_insert();

CREATE OR REPLACE FUNCTION public.prevent_invoice_print_logs_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'invoice_print_logs is append-only and cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_invoice_print_logs_immutable
  BEFORE UPDATE OR DELETE ON public.invoice_print_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_invoice_print_logs_mutation();

CREATE TRIGGER trg_audit_invoice_print_logs
  AFTER INSERT ON public.invoice_print_logs
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

ALTER TABLE public.invoice_print_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.invoice_print_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  org_id,
  property_id,
  invoice_id,
  print_number,
  copy_label,
  printed_by,
  printed_at
) ON public.invoice_print_logs TO authenticated;

CREATE POLICY invoice_print_logs_select ON public.invoice_print_logs
  FOR SELECT TO authenticated
  USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

-- ------------------------------------------------------------
-- 6. PURE INTEGER TAX HELPER (HALF-UP ROUNDING, EXACT SPLIT)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.compute_line_tax_paise(
  _amount_before_tax_paise bigint,
  _tax_rate_bps            integer,
  _split_mode              text
)
RETURNS TABLE (
  out_tax_amount_paise  bigint,
  out_component_1_paise bigint,
  out_component_2_paise bigint
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  _tax   bigint;
  _comp1 bigint;
  _comp2 bigint;
BEGIN
  IF _amount_before_tax_paise IS NULL OR _amount_before_tax_paise < 0 THEN
    RAISE EXCEPTION 'amount_before_tax_paise must be non-negative'
      USING ERRCODE = '22023';
  END IF;
  IF _tax_rate_bps IS NULL OR _tax_rate_bps < 0 OR _tax_rate_bps > 10000 THEN
    RAISE EXCEPTION 'tax_rate_bps must be between 0 and 10000'
      USING ERRCODE = '22023';
  END IF;
  IF _split_mode NOT IN ('single', 'equal_two_part') THEN
    RAISE EXCEPTION 'split_mode must be single or equal_two_part'
      USING ERRCODE = '22023';
  END IF;

  -- Exact integer half-up rounding: floor((amount * bps + 5000) / 10000)
  _tax := ((_amount_before_tax_paise * _tax_rate_bps::bigint) + 5000) / 10000;

  IF _split_mode = 'equal_two_part' THEN
    _comp1 := _tax / 2;
    _comp2 := _tax - _comp1;
  ELSE
    _comp1 := _tax;
    _comp2 := 0;
  END IF;

  RETURN QUERY
  SELECT
    _tax AS out_tax_amount_paise,
    _comp1 AS out_component_1_paise,
    _comp2 AS out_component_2_paise;
END;
$$;

-- Internal-only helper: selects and FOR SHARE locks the single active room tax rule
-- matching the room's per-24h amount (centralizes the tariff band selector in one place).
CREATE OR REPLACE FUNCTION public.select_room_tax_rule(
  _org_id              uuid,
  _property_id         uuid,
  _per_24h_total_paise bigint
)
RETURNS TABLE (
  out_id                uuid,
  out_name              text,
  out_tax_rate_bps      integer,
  out_split_mode        text,
  out_component_1_label text,
  out_component_2_label text,
  out_sac_code          text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    tr.id AS out_id,
    tr.name AS out_name,
    tr.tax_rate_bps AS out_tax_rate_bps,
    tr.split_mode AS out_split_mode,
    tr.component_1_label AS out_component_1_label,
    tr.component_2_label AS out_component_2_label,
    tr.sac_code AS out_sac_code
  FROM public.property_tax_rules AS tr
  WHERE tr.org_id = _org_id
    AND tr.property_id = _property_id
    AND tr.is_active = true
    AND tr.charge_scope = 'room'
    AND _per_24h_total_paise >= tr.min_tariff_paise
    AND (tr.max_tariff_paise IS NULL OR _per_24h_total_paise < tr.max_tariff_paise)
  LIMIT 1
  FOR SHARE;
$$;

-- ------------------------------------------------------------
-- 7. RPC: issue_invoice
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

  -- Verify no non-voided manual charge is already linked to another invoice
  SELECT COUNT(*)::integer
  INTO _linked_charge_cnt
  FROM public.folio_charges AS fc
  WHERE fc.org_id = _res.org_id
    AND fc.property_id = _res.property_id
    AND fc.reservation_id = _res.id
    AND fc.is_voided = false
    AND fc.invoice_id IS NOT NULL;

  IF _linked_charge_cnt > 0 THEN
    RAISE EXCEPTION 'One or more manual charges are already linked to an invoice'
      USING ERRCODE = 'P0001';
  END IF;

  -- Validate that every room line and manual charge matches an active tax rule BEFORE issuing invoice number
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

  -- Check manual_charges tax rule if any non-voided manual charges exist
  PERFORM 1
  FROM public.folio_charges AS fc
  WHERE fc.org_id = _res.org_id
    AND fc.property_id = _res.property_id
    AND fc.reservation_id = _res.id
    AND fc.is_voided = false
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

  -- Insert room invoice lines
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

  -- Insert manual folio charge invoice lines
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

  -- Link all non-voided manual folio_charges to the issued invoice using the 0007 flag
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
-- 8. UPDATE record_payment TO ALLOW LINKING _invoice_id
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
  _user_id              uuid := auth.uid();
  _res                  public.reservations%ROWTYPE;
  _prop_currency        char(3);
  _prop_active          boolean;
  _role                 text;
  _clean_key            text;
  _clean_ref            text;
  _clean_note           text;
  _payload_hash         text;
  _existing_id          uuid;
  _existing_res_id      uuid;
  _existing_hash        text;
  _existing_kind        text;
  _existing_method      text;
  _existing_amount      integer;
  _existing_currency    char(3);
  _existing_receipt     text;
  _existing_received_at timestamptz;
  _net_paid             bigint;
  _receipt_no           text := NULL;
  _inv_status           text;
  _inserted_id          uuid;
  _inserted_received_at timestamptz;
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

  SELECT
    p.id,
    p.reservation_id,
    p.idempotency_hash,
    p.entry_kind,
    p.payment_method,
    p.amount_paise,
    p.currency_code,
    p.receipt_number,
    p.received_at
  INTO
    _existing_id,
    _existing_res_id,
    _existing_hash,
    _existing_kind,
    _existing_method,
    _existing_amount,
    _existing_currency,
    _existing_receipt,
    _existing_received_at
  FROM public.payments AS p
  WHERE p.org_id = _res.org_id
    AND p.property_id = _res.property_id
    AND p.idempotency_key = _clean_key;

  IF FOUND THEN
    IF _existing_res_id <> _res.id THEN
      RAISE EXCEPTION 'Payment idempotency key already used for a different reservation'
        USING ERRCODE = '23505';
    END IF;
    IF _existing_hash <> _payload_hash THEN
      RAISE EXCEPTION 'Payment idempotency key already used with different details'
        USING ERRCODE = '23505';
    END IF;

    RETURN QUERY
    SELECT
      _existing_id AS out_payment_id,
      _existing_kind AS out_entry_kind,
      _existing_method AS out_payment_method,
      _existing_amount AS out_amount_paise,
      _existing_currency::text AS out_currency_code,
      _existing_receipt AS out_receipt_number,
      _existing_received_at AS out_received_at,
      true AS out_was_replay;
    RETURN;
  END IF;

  SELECT pr.currency_code, pr.is_active
  INTO _prop_currency, _prop_active
  FROM public.properties AS pr
  WHERE pr.org_id = _res.org_id
    AND pr.id = _res.property_id
  FOR SHARE;

  IF NOT FOUND OR NOT _prop_active THEN
    RAISE EXCEPTION 'Cannot record payments for an inactive property'
      USING ERRCODE = 'P0001';
  END IF;

  IF _invoice_id IS NOT NULL THEN
    SELECT i.status
    INTO _inv_status
    FROM public.invoices AS i
    WHERE i.org_id = _res.org_id
      AND i.property_id = _res.property_id
      AND i.reservation_id = _res.id
      AND i.id = _invoice_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice does not exist for this reservation'
        USING ERRCODE = '23503';
    END IF;

    IF _inv_status <> 'issued' THEN
      RAISE EXCEPTION 'Payments can only be linked to an issued invoice'
        USING ERRCODE = 'P0001';
    END IF;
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
    _invoice_id,
    _entry_kind,
    _payment_method,
    _amount_paise,
    _prop_currency,
    _receipt_no,
    _clean_ref,
    _clean_note,
    _user_id,
    _clean_key,
    _payload_hash
  )
  RETURNING id, received_at INTO _inserted_id, _inserted_received_at;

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
      'payment_id', _inserted_id,
      'invoice_id', _invoice_id,
      'entry_kind', _entry_kind,
      'payment_method', _payment_method,
      'amount_paise', _amount_paise,
      'receipt_number', _receipt_no
    ),
    _user_id
  );

  RETURN QUERY
  SELECT
    _inserted_id AS out_payment_id,
    _entry_kind AS out_entry_kind,
    _payment_method AS out_payment_method,
    _amount_paise AS out_amount_paise,
    _prop_currency::text AS out_currency_code,
    _receipt_no AS out_receipt_number,
    _inserted_received_at AS out_received_at,
    false AS out_was_replay;
END;
$$;

-- ------------------------------------------------------------
-- 9. RPC: record_invoice_print
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_invoice_print(
  _invoice_id uuid
)
RETURNS TABLE (
  out_print_log_id uuid,
  out_invoice_id   uuid,
  out_print_count  integer,
  out_label        text,
  out_printed_at   timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id      uuid := auth.uid();
  _org_id       uuid;
  _property_id  uuid;
  _role         text;
  _next_num     integer;
  _label        text;
  _new_log_id   uuid;
  _new_print_at timestamptz;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  -- Lock invoice row so simultaneous print loads assign consecutive print numbers
  SELECT i.org_id, i.property_id
  INTO _org_id, _property_id
  FROM public.invoices AS i
  WHERE i.id = _invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or invoice not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_org_id, _property_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk') THEN
    RAISE EXCEPTION 'Access denied or invoice not found' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(MAX(pl.print_number), 0) + 1
  INTO _next_num
  FROM public.invoice_print_logs AS pl
  WHERE pl.org_id = _org_id
    AND pl.property_id = _property_id
    AND pl.invoice_id = _invoice_id;

  _label := CASE WHEN _next_num = 1 THEN 'ORIGINAL' ELSE 'DUPLICATE' END;

  PERFORM set_config('hms.allow_invoice_print_log', 'on', true);

  INSERT INTO public.invoice_print_logs (
    org_id,
    property_id,
    invoice_id,
    print_number,
    copy_label,
    printed_by
  )
  VALUES (
    _org_id,
    _property_id,
    _invoice_id,
    _next_num,
    _label,
    _user_id
  )
  RETURNING id, printed_at INTO _new_log_id, _new_print_at;

  PERFORM set_config('hms.allow_invoice_print_log', 'off', true);

  RETURN QUERY
  SELECT
    _new_log_id AS out_print_log_id,
    _invoice_id AS out_invoice_id,
    _next_num AS out_print_count,
    _label AS out_label,
    _new_print_at AS out_printed_at;
END;
$$;

-- ------------------------------------------------------------
-- 10. RPC: get_invoice (immutable invoice + lines + live payments after issue)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_invoice(
  _invoice_id uuid
)
RETURNS TABLE (
  out_invoice_id                    uuid,
  out_org_id                        uuid,
  out_property_id                   uuid,
  out_reservation_id                uuid,
  out_invoice_number                text,
  out_status                        text,
  out_hotel_legal_name              text,
  out_hotel_gstin                   text,
  out_property_name                 text,
  out_property_address              text,
  out_property_phone                text,
  out_property_email                text,
  out_guest_name                    text,
  out_guest_mobile                  text,
  out_room_numbers_summary          text,
  out_days                          integer,
  out_total_adults                  integer,
  out_total_children                integer,
  out_actual_checked_in_at          timestamptz,
  out_actual_checked_out_at         timestamptz,
  out_currency_code                 text,
  out_subtotal_before_tax_paise     bigint,
  out_tax_total_paise               bigint,
  out_grand_total_paise             bigint,
  out_net_paid_at_issue_paise       bigint,
  out_balance_due_at_issue_paise    bigint,
  out_issued_by                     uuid,
  out_issued_at                     timestamptz,
  out_lines                         jsonb,
  out_payments_after_issue          jsonb,
  out_live_net_paid_paise           bigint,
  out_live_payments_after_issue_paise bigint,
  out_live_balance_due_paise        bigint,
  out_print_count                   integer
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
    i.issued_at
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
    _inv_issued_at
  FROM public.invoices AS i
  WHERE i.id = _invoice_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or invoice not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_inv_org_id, _inv_prop_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting') THEN
    RAISE EXCEPTION 'Access denied or invoice not found' USING ERRCODE = '42501';
  END IF;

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
    _lines AS out_lines,
    _payments_after AS out_payments_after_issue,
    _live_net_paid AS out_live_net_paid_paise,
    _live_after_net AS out_live_payments_after_issue_paise,
    (_inv_grand - _live_net_paid) AS out_live_balance_due_paise,
    _print_count AS out_print_count;
END;
$$;

-- ------------------------------------------------------------
-- 11. EXECUTE PRIVILEGE HARDENING
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.guard_property_tax_rules_write() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_invoices_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_invoices_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_invoice_changes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_invoice_lines_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_invoice_lines_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_invoice_print_logs_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_invoice_print_logs_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.select_room_tax_rule(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.compute_line_tax_paise(bigint, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_line_tax_paise(bigint, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.issue_invoice(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_invoice(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.record_payment(uuid, text, text, integer, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_payment(uuid, text, text, integer, text, text, text, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.record_invoice_print(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_invoice_print(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.get_invoice(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_invoice(uuid) TO authenticated;

COMMIT;
