-- Phase 1 Day 7: Hotel settings, property governance, and audit hardening
-- Do not edit 0001_phase1_foundation.sql or 0002_phase1_staff_hardening.sql.

BEGIN;

-- ------------------------------------------------------------
-- 1. COLUMN-LEVEL UPDATE GRANTS
-- ------------------------------------------------------------

REVOKE UPDATE ON public.organizations FROM authenticated;
GRANT UPDATE (name) ON public.organizations TO authenticated;

-- code, timezone, currency_code, org_id, id, created_at, updated_at are excluded
REVOKE UPDATE ON public.properties FROM authenticated;
GRANT UPDATE (
  name,
  address_line1,
  city,
  state,
  postal_code,
  country_code,
  phone,
  email,
  is_active
) ON public.properties TO authenticated;

-- org_id, property_id, extra_settings, updated_by, updated_at are excluded
REVOKE UPDATE ON public.hotel_settings FROM authenticated;
GRANT UPDATE (
  legal_name,
  gstin,
  check_in_time,
  check_out_time,
  cancellation_cutoff_hours,
  invoice_prefix,
  receipt_prefix,
  date_format
) ON public.hotel_settings TO authenticated;

-- ------------------------------------------------------------
-- 2. CHECK CONSTRAINTS ON hotel_settings AND properties
-- ------------------------------------------------------------

ALTER TABLE public.organizations
  ADD CONSTRAINT chk_organizations_name_len
    CHECK (char_length(name) <= 120);

ALTER TABLE public.hotel_settings
  ADD CONSTRAINT chk_hotel_settings_legal_name_len
    CHECK (legal_name IS NULL OR char_length(legal_name) <= 150),
  ADD CONSTRAINT chk_hotel_settings_gstin_format
    CHECK (
      gstin IS NULL
      OR gstin = ''
      OR (
        char_length(gstin) <= 15
        AND gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
      )
    ),
  ADD CONSTRAINT chk_hotel_settings_invoice_prefix
    CHECK (
      invoice_prefix IS NULL
      OR (
        char_length(invoice_prefix) <= 16
        AND invoice_prefix ~ '^[A-Z0-9][A-Z0-9_-]{0,15}$'
      )
    ),
  ADD CONSTRAINT chk_hotel_settings_receipt_prefix
    CHECK (
      receipt_prefix IS NULL
      OR (
        char_length(receipt_prefix) <= 16
        AND receipt_prefix ~ '^[A-Z0-9][A-Z0-9_-]{0,15}$'
      )
    ),
  ADD CONSTRAINT chk_hotel_settings_date_format
    CHECK (date_format IN ('DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'));

ALTER TABLE public.properties
  ADD CONSTRAINT chk_properties_name_len
    CHECK (char_length(name) <= 120),
  ADD CONSTRAINT chk_properties_address_line1_len
    CHECK (address_line1 IS NULL OR char_length(address_line1) <= 200),
  ADD CONSTRAINT chk_properties_city_len
    CHECK (city IS NULL OR char_length(city) <= 100),
  ADD CONSTRAINT chk_properties_state_len
    CHECK (state IS NULL OR char_length(state) <= 100),
  ADD CONSTRAINT chk_properties_postal_code_len
    CHECK (postal_code IS NULL OR char_length(postal_code) <= 20),
  ADD CONSTRAINT chk_properties_country_code_format
    CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT chk_properties_phone_len
    CHECK (phone IS NULL OR char_length(phone) <= 30),
  ADD CONSTRAINT chk_properties_email_format_len
    CHECK (
      email IS NULL
      OR (
        char_length(email) <= 254
        AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
      )
    );

-- ------------------------------------------------------------
-- 3. hotel_settings TRIGGERS: IMMUTABLE KEYS, SERVER updated_by, PREFIX AUDIT
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prevent_hotel_settings_key_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'org_id is immutable on hotel_settings';
  END IF;
  IF NEW.property_id IS DISTINCT FROM OLD.property_id THEN
    RAISE EXCEPTION 'property_id is immutable on hotel_settings';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_hotel_settings_immutable_keys
  BEFORE UPDATE ON public.hotel_settings
  FOR EACH ROW EXECUTE FUNCTION public.prevent_hotel_settings_key_change();

CREATE OR REPLACE FUNCTION public.set_hotel_settings_updated_by()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_hotel_settings_set_updated_by
  BEFORE INSERT OR UPDATE ON public.hotel_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_hotel_settings_updated_by();

CREATE OR REPLACE FUNCTION public.audit_hotel_settings_prefix_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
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
    'hotel_settings.prefix_changed',
    'hotel_settings',
    NEW.property_id,
    jsonb_build_object(
      'before', jsonb_build_object(
        'invoice_prefix', OLD.invoice_prefix,
        'receipt_prefix', OLD.receipt_prefix
      ),
      'after', jsonb_build_object(
        'invoice_prefix', NEW.invoice_prefix,
        'receipt_prefix', NEW.receipt_prefix
      )
    )
  );
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_hotel_settings_prefix_change
  AFTER UPDATE ON public.hotel_settings
  FOR EACH ROW
  WHEN (
    OLD.invoice_prefix IS DISTINCT FROM NEW.invoice_prefix
    OR OLD.receipt_prefix IS DISTINCT FROM NEW.receipt_prefix
  )
  EXECUTE FUNCTION public.audit_hotel_settings_prefix_change();

-- ------------------------------------------------------------
-- 4. properties GOVERNANCE TRIGGER: READ-ONLY IDENTITY/CONFIG & LAST-PROPERTY GUARD
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_properties_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _other_active_prop_count integer;
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'code is immutable on properties';
  END IF;
  IF NEW.timezone IS DISTINCT FROM OLD.timezone THEN
    RAISE EXCEPTION 'timezone is immutable on properties';
  END IF;
  IF NEW.currency_code IS DISTINCT FROM OLD.currency_code THEN
    RAISE EXCEPTION 'currency_code is immutable on properties';
  END IF;

  IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
    IF auth.uid() IS NOT NULL AND NOT public.is_org_admin(OLD.org_id) THEN
      RAISE EXCEPTION 'Only an organization owner or org_admin may change property active status';
    END IF;

    IF OLD.is_active = true AND NEW.is_active = false THEN
      -- Serialize concurrent property deactivations within the same organization
      PERFORM 1 FROM public.organizations AS o WHERE o.id = OLD.org_id FOR UPDATE;

      SELECT count(*)
      INTO _other_active_prop_count
      FROM public.properties AS p
      WHERE p.org_id = OLD.org_id
        AND p.is_active = true
        AND p.id <> OLD.id;

      IF _other_active_prop_count = 0 THEN
        RAISE EXCEPTION 'Cannot deactivate the last active property of an organization';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_properties_update
  BEFORE UPDATE ON public.properties
  FOR EACH ROW EXECUTE FUNCTION public.guard_properties_update();

-- ------------------------------------------------------------
-- 5. staff_invitations.created_at PINNING
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.pin_staff_invitation_created_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.created_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_staff_invitations_pin_created_at
  BEFORE INSERT ON public.staff_invitations
  FOR EACH ROW EXECUTE FUNCTION public.pin_staff_invitation_created_at();

-- ------------------------------------------------------------
-- 6. REVOKE DIRECT EXECUTE ON ALL NEW TRIGGER FUNCTIONS
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.prevent_hotel_settings_key_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_hotel_settings_updated_by() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_hotel_settings_prefix_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_properties_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pin_staff_invitation_created_at() FROM PUBLIC, anon, authenticated;

COMMIT;
