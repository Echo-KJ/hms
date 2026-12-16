-- ============================================================
-- Phase 2c-1: Check-In, Check-Out, Stay Guests, Room Occupancy & Register
-- ============================================================
-- Extends Phase 2a & 2b-1 strictly in-place:
--   - hotel_settings: release_room_on_early_checkout
--   - reservations: actual check-in / check-out timestamps, due_out_at, overstay_minutes,
--     override reasons, check-in/out idempotency, lifecycle status ('checked_in', 'checked_out')
--   - reservation_rooms: composite unique key for stay_guests FK
--   - stay_guests: room occupant list (id_type + id_last4 ONLY), no client writes, no deletes,
--     privacy-safe audit logging (never logs id_last4)
--   - reservation_history: extended events ('checked_in', 'checked_out', 'guests_updated', 'room_changed')
--   - triggers: keep planned arrival/days/departure & snapshot rates immutable; allow controlled
--     same-type room swap & lifecycle transitions only via authorized SECURITY DEFINER flags;
--     allow checkout dirty handoff from any cleaning status via flagged path
--   - RPCs: check_in_reservation, check_out_reservation, update_stay_guests, list_room_occupancy,
--     plus updated create_reservation & list_available_rooms blocking on overdue checked_in stays

-- ------------------------------------------------------------
-- 1. HOTEL SETTINGS: EARLY CHECKOUT ALLOCATION POLICY
-- ------------------------------------------------------------

ALTER TABLE public.hotel_settings
  ADD COLUMN release_room_on_early_checkout boolean NOT NULL DEFAULT false;

GRANT INSERT (release_room_on_early_checkout),
      UPDATE (release_room_on_early_checkout)
  ON public.hotel_settings TO authenticated;

-- ------------------------------------------------------------
-- 2. RESERVATIONS & RESERVATION_ROOMS EXTENSIONS
-- ------------------------------------------------------------

ALTER TABLE public.reservations
  ADD COLUMN checked_in_at            timestamptz,
  ADD COLUMN due_out_at               timestamptz,
  ADD COLUMN checked_out_at           timestamptz,
  ADD COLUMN checked_in_by            uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN checked_out_by           uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN overstay_minutes         integer NOT NULL DEFAULT 0,
  ADD COLUMN checkin_override_reason  text,
  ADD COLUMN due_out_override_reason  text,
  ADD COLUMN checkin_idempotency_key  text,
  ADD COLUMN checkin_idempotency_hash text,
  ADD COLUMN checkout_idempotency_key text,
  ADD COLUMN checkout_idempotency_hash text,
  DROP CONSTRAINT chk_reservations_status,
  ADD CONSTRAINT chk_reservations_status CHECK (
    status IN ('reserved', 'checked_in', 'checked_out', 'cancelled', 'no_show')
  ),
  ADD CONSTRAINT chk_reservations_overstay_nonneg CHECK (
    overstay_minutes BETWEEN 0 AND 129600
  ),
  ADD CONSTRAINT chk_reservations_checkin_override_len CHECK (
    checkin_override_reason IS NULL
    OR (char_length(btrim(checkin_override_reason)) > 0 AND char_length(checkin_override_reason) <= 300)
  ),
  ADD CONSTRAINT chk_reservations_due_out_override_len CHECK (
    due_out_override_reason IS NULL
    OR (char_length(btrim(due_out_override_reason)) > 0 AND char_length(due_out_override_reason) <= 300)
  ),
  ADD CONSTRAINT chk_reservations_checkin_lifecycle CHECK (
    (status IN ('checked_in', 'checked_out')
      AND checked_in_at IS NOT NULL
      AND due_out_at IS NOT NULL
      AND due_out_at > checked_in_at)
    OR
    (status NOT IN ('checked_in', 'checked_out')
      AND checked_in_at IS NULL
      AND due_out_at IS NULL
      AND checked_out_at IS NULL)
  ),
  ADD CONSTRAINT chk_reservations_checkout_lifecycle CHECK (
    (status = 'checked_out' AND checked_out_at IS NOT NULL AND checked_out_at >= checked_in_at)
    OR
    (status <> 'checked_out' AND checked_out_at IS NULL)
  ),
  ADD CONSTRAINT chk_reservations_checkin_idemp_len CHECK (
    checkin_idempotency_key IS NULL
    OR char_length(btrim(checkin_idempotency_key)) BETWEEN 16 AND 128
  ),
  ADD CONSTRAINT chk_reservations_checkin_idemp_hash CHECK (
    (checkin_idempotency_key IS NULL AND checkin_idempotency_hash IS NULL)
    OR
    (checkin_idempotency_key IS NOT NULL AND checkin_idempotency_hash ~ '^[0-9a-f]{64}$')
  ),
  ADD CONSTRAINT chk_reservations_checkout_idemp_len CHECK (
    checkout_idempotency_key IS NULL
    OR char_length(btrim(checkout_idempotency_key)) BETWEEN 16 AND 128
  ),
  ADD CONSTRAINT chk_reservations_checkout_idemp_hash CHECK (
    (checkout_idempotency_key IS NULL AND checkout_idempotency_hash IS NULL)
    OR
    (checkout_idempotency_key IS NOT NULL AND checkout_idempotency_hash ~ '^[0-9a-f]{64}$')
  );

CREATE UNIQUE INDEX uq_reservations_prop_checkin_idemp
  ON public.reservations (org_id, property_id, checkin_idempotency_key)
  WHERE checkin_idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX uq_reservations_prop_checkout_idemp
  ON public.reservations (org_id, property_id, checkout_idempotency_key)
  WHERE checkout_idempotency_key IS NOT NULL;

CREATE INDEX idx_reservations_prop_checked_in_due
  ON public.reservations (org_id, property_id, due_out_at)
  WHERE status = 'checked_in';

CREATE INDEX idx_reservations_prop_checked_in_at
  ON public.reservations (org_id, property_id, checked_in_at)
  WHERE checked_in_at IS NOT NULL;

ALTER TABLE public.reservation_rooms
  ADD CONSTRAINT uq_reservation_rooms_res_id UNIQUE (org_id, property_id, reservation_id, id);

CREATE INDEX idx_reservation_rooms_prop_room
  ON public.reservation_rooms (org_id, property_id, room_id);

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
      'room_changed'
    )
  ),
  DROP CONSTRAINT chk_reservation_history_from,
  ADD CONSTRAINT chk_reservation_history_from CHECK (
    from_status IS NULL
    OR from_status IN ('reserved', 'checked_in', 'checked_out', 'cancelled', 'no_show')
  ),
  DROP CONSTRAINT chk_reservation_history_to,
  ADD CONSTRAINT chk_reservation_history_to CHECK (
    to_status IS NULL
    OR to_status IN ('reserved', 'checked_in', 'checked_out', 'cancelled', 'no_show')
  );

-- ------------------------------------------------------------
-- 3. STAY GUESTS TABLE (ADULTS & CHILDREN PER CHECKED-IN ROOM)
-- ------------------------------------------------------------

CREATE TABLE public.stay_guests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL,
  property_id         uuid NOT NULL,
  reservation_id      uuid NOT NULL,
  reservation_room_id uuid NOT NULL,
  full_name           text NOT NULL,
  guest_kind          text NOT NULL,
  is_primary          boolean NOT NULL DEFAULT false,
  is_active           boolean NOT NULL DEFAULT true,
  id_type             text,
  id_last4            text,
  created_by          uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by          uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT fk_stay_guests_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_stay_guests_res_room FOREIGN KEY (org_id, property_id, reservation_id, reservation_room_id)
    REFERENCES public.reservation_rooms(org_id, property_id, reservation_id, id) ON DELETE RESTRICT,

  CONSTRAINT chk_stay_guests_name_len CHECK (
    char_length(btrim(full_name)) > 0 AND char_length(full_name) <= 120
  ),
  CONSTRAINT chk_stay_guests_kind CHECK (guest_kind IN ('adult', 'child')),
  CONSTRAINT chk_stay_guests_primary_adult CHECK (NOT (is_primary AND guest_kind <> 'adult')),
  CONSTRAINT chk_stay_guests_id_type CHECK (
    id_type IS NULL
    OR id_type IN ('aadhaar', 'passport', 'driving_licence', 'voter_id', 'pan', 'other')
  ),
  CONSTRAINT chk_stay_guests_id_last4 CHECK (
    id_last4 IS NULL OR id_last4 ~ '^[A-Z0-9]{4}$'
  ),
  CONSTRAINT chk_stay_guests_id_pair CHECK (
    (id_type IS NULL AND id_last4 IS NULL)
    OR (id_type IS NOT NULL AND id_last4 IS NOT NULL)
  )
);

CREATE INDEX idx_stay_guests_reservation
  ON public.stay_guests (org_id, property_id, reservation_id);

CREATE INDEX idx_stay_guests_res_room
  ON public.stay_guests (org_id, property_id, reservation_room_id);

CREATE UNIQUE INDEX uq_stay_guests_one_primary
  ON public.stay_guests (org_id, property_id, reservation_id)
  WHERE is_primary = true AND is_active = true;

ALTER TABLE public.stay_guests ENABLE ROW LEVEL SECURITY;

-- Only front_desk and managers+ can inspect stay_guests (accounting & housekeeping get ZERO access)
CREATE POLICY stay_guests_select ON public.stay_guests
  FOR SELECT USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  );

REVOKE ALL ON public.stay_guests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.stay_guests TO authenticated;

-- ------------------------------------------------------------
-- 4. EXTENDED TRIGGERS (IMMUTABILITY, CHECKOUT DIRTY PATH, AUDIT PRIVACY)
-- ------------------------------------------------------------

CREATE TRIGGER trg_stay_guests_updated_at
  BEFORE UPDATE ON public.stay_guests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.guard_stay_guests_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  _res_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stay_guests records cannot be deleted' USING ERRCODE = '42501';
  END IF;

  IF current_setting('hms.allow_stay_guests_write', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'stay_guests can only be modified through check-in or update_stay_guests RPCs'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.org_id IS DISTINCT FROM OLD.org_id
       OR NEW.property_id IS DISTINCT FROM OLD.property_id
       OR NEW.reservation_id IS DISTINCT FROM OLD.reservation_id
       OR NEW.reservation_room_id IS DISTINCT FROM OLD.reservation_room_id
       OR NEW.is_primary IS DISTINCT FROM OLD.is_primary
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'stay_guests identity and link fields are immutable' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT r.status
  INTO _res_status
  FROM public.reservations AS r
  WHERE r.org_id = NEW.org_id
    AND r.property_id = NEW.property_id
    AND r.id = NEW.reservation_id;

  IF NOT FOUND OR _res_status <> 'checked_in' THEN
    RAISE EXCEPTION 'stay_guests can only be written while reservation is checked_in'
      USING ERRCODE = 'P0001';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.updated_at := now();
    IF auth.uid() IS NOT NULL THEN
      NEW.created_by := auth.uid();
      NEW.updated_by := auth.uid();
    END IF;
  ELSE
    IF auth.uid() IS NOT NULL THEN
      NEW.updated_by := auth.uid();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_stay_guests_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.stay_guests
  FOR EACH ROW EXECUTE FUNCTION public.guard_stay_guests_write();

-- Privacy-safe audit trigger for stay_guests (never copies id_last4 into audit_logs)
CREATE OR REPLACE FUNCTION public.audit_stay_guest_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _row      jsonb;
  _action   text;
  _metadata jsonb;
BEGIN
  _row := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;

  IF TG_OP = 'INSERT' THEN
    _action := 'stay_guests.created';
    _metadata := jsonb_build_object(
      'reservation_id', NEW.reservation_id,
      'reservation_room_id', NEW.reservation_room_id,
      'after', jsonb_build_object(
        'full_name', NEW.full_name,
        'guest_kind', NEW.guest_kind,
        'is_primary', NEW.is_primary,
        'is_active', NEW.is_active,
        'id_type', NEW.id_type,
        'id_last4_set', (NEW.id_last4 IS NOT NULL)
      )
    );
  ELSIF TG_OP = 'UPDATE' THEN
    _action := 'stay_guests.updated';
    _metadata := jsonb_build_object(
      'reservation_id', NEW.reservation_id,
      'reservation_room_id', NEW.reservation_room_id,
      'before', jsonb_build_object(
        'full_name', OLD.full_name,
        'guest_kind', OLD.guest_kind,
        'is_active', OLD.is_active,
        'id_type', OLD.id_type,
        'id_last4_set', (OLD.id_last4 IS NOT NULL)
      ),
      'after', jsonb_build_object(
        'full_name', NEW.full_name,
        'guest_kind', NEW.guest_kind,
        'is_active', NEW.is_active,
        'id_type', NEW.id_type,
        'id_last4_set', (NEW.id_last4 IS NOT NULL)
      ),
      'id_last4_changed', (NEW.id_last4 IS DISTINCT FROM OLD.id_last4)
    );
  ELSE
    _action := 'stay_guests.deleted';
    _metadata := jsonb_build_object(
      'reservation_id', OLD.reservation_id,
      'reservation_room_id', OLD.reservation_room_id,
      'before', jsonb_build_object(
        'full_name', OLD.full_name,
        'guest_kind', OLD.guest_kind,
        'id_type', OLD.id_type,
        'id_last4_set', (OLD.id_last4 IS NOT NULL)
      )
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
    (_row ->> 'org_id')::uuid,
    (_row ->> 'property_id')::uuid,
    auth.uid(),
    _action,
    'stay_guests',
    (_row ->> 'id')::uuid,
    _metadata
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_stay_guests
  AFTER INSERT OR UPDATE OR DELETE ON public.stay_guests
  FOR EACH ROW EXECUTE FUNCTION public.audit_stay_guest_changes();

-- Extend reservations UPDATE guard without weakening planned-field immutability
CREATE OR REPLACE FUNCTION public.guard_reservations_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  _allow_lifecycle boolean := COALESCE(current_setting('hms.allow_res_lifecycle_write', true) = 'on', false);
BEGIN
  -- Planned fields remain 100% immutable even inside RPCs
  IF NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.reservation_code IS DISTINCT FROM OLD.reservation_code
     OR NEW.guest_id IS DISTINCT FROM OLD.guest_id
     OR NEW.stay_policy IS DISTINCT FROM OLD.stay_policy
     OR NEW.turnaround_minutes IS DISTINCT FROM OLD.turnaround_minutes
     OR NEW.arrival_at IS DISTINCT FROM OLD.arrival_at
     OR NEW.days IS DISTINCT FROM OLD.days
     OR NEW.departure_at IS DISTINCT FROM OLD.departure_at
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.idempotency_hash IS DISTINCT FROM OLD.idempotency_hash
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Reservation immutable fields cannot be modified' USING ERRCODE = '42501';
  END IF;

  IF OLD.status NOT IN ('reserved', 'checked_in') THEN
    RAISE EXCEPTION 'Reservation in terminal status % cannot be modified', OLD.status
      USING ERRCODE = 'P0001';
  END IF;

  -- Lifecycle columns & status changes require the transaction-local GUC from authorized RPCs
  IF NOT _allow_lifecycle THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.checked_in_at IS DISTINCT FROM OLD.checked_in_at
       OR NEW.due_out_at IS DISTINCT FROM OLD.due_out_at
       OR NEW.checked_out_at IS DISTINCT FROM OLD.checked_out_at
       OR NEW.checked_in_by IS DISTINCT FROM OLD.checked_in_by
       OR NEW.checked_out_by IS DISTINCT FROM OLD.checked_out_by
       OR NEW.overstay_minutes IS DISTINCT FROM OLD.overstay_minutes
       OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason
       OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
       OR NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by
       OR NEW.checkin_override_reason IS DISTINCT FROM OLD.checkin_override_reason
       OR NEW.due_out_override_reason IS DISTINCT FROM OLD.due_out_override_reason
       OR NEW.checkin_idempotency_key IS DISTINCT FROM OLD.checkin_idempotency_key
       OR NEW.checkin_idempotency_hash IS DISTINCT FROM OLD.checkin_idempotency_hash
       OR NEW.checkout_idempotency_key IS DISTINCT FROM OLD.checkout_idempotency_key
       OR NEW.checkout_idempotency_hash IS DISTINCT FROM OLD.checkout_idempotency_hash
    THEN
      RAISE EXCEPTION 'Reservation lifecycle fields can only be updated via reservation RPCs'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NOT (
        (OLD.status = 'reserved' AND NEW.status IN ('checked_in', 'cancelled', 'no_show'))
        OR (OLD.status = 'checked_in' AND NEW.status = 'checked_out')
      ) THEN
        RAISE EXCEPTION 'Invalid reservation status transition from % to %', OLD.status, NEW.status
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF NEW.checked_in_at IS NOT NULL AND NEW.due_out_override_reason IS NULL THEN
      IF NEW.due_out_at IS DISTINCT FROM (NEW.checked_in_at + (NEW.days * interval '24 hours')) THEN
        RAISE EXCEPTION 'due_out_at must equal checked_in_at + days * 24 hours without an override'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

-- Update 0005 cancel_reservation & mark_reservation_no_show so they set hms.allow_res_lifecycle_write = 'on'
CREATE OR REPLACE FUNCTION public.cancel_reservation(
  _reservation_id uuid,
  _reason         text
)
RETURNS public.reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id      uuid := auth.uid();
  _res          public.reservations%ROWTYPE;
  _role         text;
  _clean_reason text;
  _updated      public.reservations%ROWTYPE;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  _clean_reason := btrim(COALESCE(_reason, ''));
  IF char_length(_clean_reason) = 0 OR char_length(_clean_reason) > 300 THEN
    RAISE EXCEPTION 'Cancellation reason (1-300 characters) is required' USING ERRCODE = '22023';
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

  IF _res.status <> 'reserved' THEN
    RAISE EXCEPTION 'Only reserved bookings can be cancelled (current status: %)', _res.status
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('hms.allow_res_lifecycle_write', 'on', true);

  UPDATE public.reservations AS r
  SET
    status = 'cancelled',
    cancellation_reason = _clean_reason,
    cancelled_at = now(),
    cancelled_by = _user_id,
    updated_by = _user_id
  WHERE r.id = _res.id
  RETURNING r.* INTO _updated;

  PERFORM set_config('hms.allow_res_lifecycle_write', '', true);

  UPDATE public.room_allocations AS a
  SET
    status = 'cancelled',
    release_note = _clean_reason
  WHERE a.org_id = _res.org_id
    AND a.property_id = _res.property_id
    AND a.reservation_id = _res.id
    AND a.status = 'active';

  INSERT INTO public.reservation_history (
    org_id,
    property_id,
    reservation_id,
    event_type,
    from_status,
    to_status,
    reason,
    actor_user_id
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    'cancelled',
    _res.status,
    'cancelled',
    _clean_reason,
    _user_id
  );

  RETURN _updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_reservation_no_show(
  _reservation_id uuid,
  _reason         text DEFAULT NULL
)
RETURNS public.reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id      uuid := auth.uid();
  _res          public.reservations%ROWTYPE;
  _role         text;
  _clean_reason text;
  _updated      public.reservations%ROWTYPE;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  _clean_reason := NULLIF(btrim(COALESCE(_reason, '')), '');
  IF _clean_reason IS NOT NULL AND char_length(_clean_reason) > 300 THEN
    RAISE EXCEPTION 'No-show note must be 300 characters or fewer' USING ERRCODE = '22023';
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

  IF _res.status <> 'reserved' THEN
    RAISE EXCEPTION 'Only reserved bookings can be marked no-show (current status: %)', _res.status
      USING ERRCODE = 'P0001';
  END IF;

  IF now() < _res.arrival_at THEN
    RAISE EXCEPTION 'Cannot mark a reservation as no-show before its expected arrival time'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('hms.allow_res_lifecycle_write', 'on', true);

  UPDATE public.reservations AS r
  SET
    status = 'no_show',
    updated_by = _user_id
  WHERE r.id = _res.id
  RETURNING r.* INTO _updated;

  PERFORM set_config('hms.allow_res_lifecycle_write', '', true);

  UPDATE public.room_allocations AS a
  SET
    status = 'cancelled',
    release_note = COALESCE(_clean_reason, 'Marked no-show')
  WHERE a.org_id = _res.org_id
    AND a.property_id = _res.property_id
    AND a.reservation_id = _res.id
    AND a.status = 'active';

  INSERT INTO public.reservation_history (
    org_id,
    property_id,
    reservation_id,
    event_type,
    from_status,
    to_status,
    reason,
    actor_user_id
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    'no_show',
    _res.status,
    'no_show',
    _clean_reason,
    _user_id
  );

  RETURN _updated;
END;
$$;

-- Extend reservation_rooms immutability trigger: keep all rate snapshots & DELETE locked;
-- allow ONLY room_id (same room_type_id), adults, children change via check_in_reservation
CREATE OR REPLACE FUNCTION public.prevent_reservation_rooms_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reservation_rooms cannot be deleted' USING ERRCODE = '42501';
  END IF;

  IF current_setting('hms.allow_checkin_room_update', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'reservation_rooms rate snapshots are immutable' USING ERRCODE = '42501';
  END IF;

  IF NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.reservation_id IS DISTINCT FROM OLD.reservation_id
     OR NEW.room_type_id IS DISTINCT FROM OLD.room_type_id
     OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
     OR NEW.snapshot_base_occupancy IS DISTINCT FROM OLD.snapshot_base_occupancy
     OR NEW.snapshot_rate_paise IS DISTINCT FROM OLD.snapshot_rate_paise
     OR NEW.snapshot_extra_adult_rate_paise IS DISTINCT FROM OLD.snapshot_extra_adult_rate_paise
     OR NEW.snapshot_extra_child_rate_paise IS DISTINCT FROM OLD.snapshot_extra_child_rate_paise
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'reservation_rooms rate snapshots and room type are immutable' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

-- Extend 0004 guard_rooms_update: add flagged checkout dirty handoff from ANY cleaning status
CREATE OR REPLACE FUNCTION public.guard_rooms_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _role                text;
  _rt_active           boolean;
  _allow_checkout_dirty boolean := COALESCE(current_setting('hms.allow_checkout_dirty', true) = 'on', false);
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'org_id is immutable on rooms' USING ERRCODE = '42501';
  END IF;
  IF NEW.property_id IS DISTINCT FROM OLD.property_id THEN
    RAISE EXCEPTION 'property_id is immutable on rooms' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL AND NOT _allow_checkout_dirty THEN
    _role := public.get_property_access_role(OLD.org_id, OLD.property_id);

    IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'housekeeping') THEN
      RAISE EXCEPTION 'You do not have permission to modify this room' USING ERRCODE = '42501';
    END IF;

    IF _role IN ('front_desk', 'housekeeping') THEN
      IF NEW.room_type_id IS DISTINCT FROM OLD.room_type_id
         OR NEW.room_number IS DISTINCT FROM OLD.room_number
         OR NEW.floor IS DISTINCT FROM OLD.floor
         OR NEW.wing IS DISTINCT FROM OLD.wing
         OR NEW.notes IS DISTINCT FROM OLD.notes
         OR NEW.is_active IS DISTINCT FROM OLD.is_active
      THEN
        RAISE EXCEPTION 'Role % may only change room cleaning status', _role USING ERRCODE = '42501';
      END IF;
    END IF;

    NEW.updated_by := auth.uid();
  ELSIF auth.uid() IS NOT NULL AND _allow_checkout_dirty THEN
    NEW.updated_by := auth.uid();
  END IF;

  -- Guard active room_type when assigning room_type_id or reactivating a room
  IF NEW.room_type_id IS DISTINCT FROM OLD.room_type_id
     OR (OLD.is_active = false AND NEW.is_active = true)
  THEN
    SELECT rt.is_active
    INTO _rt_active
    FROM public.room_types AS rt
    WHERE rt.org_id = NEW.org_id
      AND rt.property_id = NEW.property_id
      AND rt.id = NEW.room_type_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Room type does not belong to this property' USING ERRCODE = '23503';
    END IF;

    IF NOT _rt_active THEN
      RAISE EXCEPTION 'Cannot assign room to an inactive room type' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Prevent retiring a room while active current/future allocations exist
  IF OLD.is_active = true AND NEW.is_active = false THEN
    IF EXISTS (
      SELECT 1
      FROM public.room_allocations AS a
      WHERE a.org_id = OLD.org_id
        AND a.property_id = OLD.property_id
        AND a.room_id = OLD.id
        AND a.status = 'active'
        AND a.ends_at > now()
    ) THEN
      RAISE EXCEPTION 'Cannot deactivate a room with active or upcoming allocations' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Cleaning cycle state machine & role authorization
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT NEW.is_active THEN
      RAISE EXCEPTION 'Cannot change cleaning status of an inactive room' USING ERRCODE = 'P0001';
    END IF;

    IF _allow_checkout_dirty AND NEW.status = 'dirty' THEN
      -- Authorized checkout handoff marks the room dirty from any cleaning status
      NULL;
    ELSE
      IF NOT (
        (OLD.status = 'dirty' AND NEW.status = 'cleaning')
        OR (OLD.status = 'cleaning' AND NEW.status = 'cleaned')
        OR (OLD.status = 'cleaned' AND NEW.status = 'inspected')
        OR (OLD.status = 'inspected' AND NEW.status = 'available')
        OR (OLD.status = 'available' AND NEW.status = 'dirty')
      ) THEN
        RAISE EXCEPTION 'Invalid room status transition from % to %', OLD.status, NEW.status
          USING ERRCODE = 'P0001';
      END IF;

      IF auth.uid() IS NOT NULL THEN
        IF _role = 'housekeeping' AND NOT (
          (OLD.status = 'dirty' AND NEW.status = 'cleaning')
          OR (OLD.status = 'cleaning' AND NEW.status = 'cleaned')
        ) THEN
          RAISE EXCEPTION 'Housekeeping may only transition dirty -> cleaning -> cleaned'
            USING ERRCODE = '42501';
        END IF;

        IF _role = 'front_desk' AND NOT (
          (OLD.status = 'cleaned' AND NEW.status = 'inspected')
          OR (OLD.status = 'inspected' AND NEW.status = 'available')
          OR (OLD.status = 'available' AND NEW.status = 'dirty')
        ) THEN
          RAISE EXCEPTION 'Front desk may only transition cleaned -> inspected -> available -> dirty'
            USING ERRCODE = '42501';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------
-- 5. OVERDUE CHECKED-IN BLOCKING IN list_available_rooms & create_reservation
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.list_available_rooms(
  _property_id uuid,
  _arrival_at  timestamptz,
  _days        integer
)
RETURNS TABLE (
  out_id           uuid,
  out_room_number  text,
  out_floor        text,
  out_wing         text,
  out_room_type_id uuid
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id         uuid := auth.uid();
  _org_id          uuid;
  _prop_active     boolean;
  _role            text;
  _turnaround_mins integer;
  _window          tstzrange;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT p.org_id, p.is_active
  INTO _org_id, _prop_active
  FROM public.properties AS p
  WHERE p.id = _property_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or property not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_org_id, _property_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk') THEN
    RAISE EXCEPTION 'Access denied or property not found' USING ERRCODE = '42501';
  END IF;

  IF NOT _prop_active THEN
    RAISE EXCEPTION 'Property is inactive' USING ERRCODE = 'P0001';
  END IF;

  IF _arrival_at IS NULL THEN
    RAISE EXCEPTION 'Arrival timestamp is required' USING ERRCODE = '22023';
  END IF;

  IF _arrival_at > now() + interval '366 days' THEN
    RAISE EXCEPTION 'Arrival cannot be more than 366 days in the future' USING ERRCODE = '22023';
  END IF;

  IF _days IS NULL OR _days < 1 OR _days > 90 THEN
    RAISE EXCEPTION 'Stay length must be between 1 and 90 days' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(hs.turnaround_minutes, 0)
  INTO _turnaround_mins
  FROM public.hotel_settings AS hs
  WHERE hs.org_id = _org_id
    AND hs.property_id = _property_id;

  IF NOT FOUND THEN
    _turnaround_mins := 0;
  END IF;

  _window := tstzrange(
    _arrival_at,
    _arrival_at + (_days * interval '24 hours') + (_turnaround_mins * interval '1 minute'),
    '[)'
  );

  RETURN QUERY
  SELECT
    rm.id AS out_id,
    rm.room_number AS out_room_number,
    rm.floor AS out_floor,
    rm.wing AS out_wing,
    rm.room_type_id AS out_room_type_id
  FROM public.rooms AS rm
  JOIN public.room_types AS rt
    ON rt.org_id = rm.org_id
   AND rt.property_id = rm.property_id
   AND rt.id = rm.room_type_id
  WHERE rm.org_id = _org_id
    AND rm.property_id = _property_id
    AND rm.is_active = true
    AND rt.is_active = true
    AND NOT EXISTS (
      SELECT 1
      FROM public.room_allocations AS a
      WHERE a.room_id = rm.id
        AND a.status = 'active'
        AND tstzrange(a.starts_at, a.ends_at, '[)') && _window
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.reservation_rooms AS rr
      JOIN public.reservations AS res
        ON res.org_id = rr.org_id
       AND res.property_id = rr.property_id
       AND res.id = rr.reservation_id
      WHERE rr.org_id = rm.org_id
        AND rr.property_id = rm.property_id
        AND rr.room_id = rm.id
        AND res.status = 'checked_in'
        AND res.due_out_at < now()
        AND _arrival_at <= (now() + interval '12 hours')
    )
  ORDER BY rm.room_number;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_reservation(
  _property_id      uuid,
  _guest_id         uuid,
  _booking_source   text,
  _arrival_at       timestamptz,
  _days             integer,
  _rooms            jsonb,
  _idempotency_key  text,
  _special_requests text DEFAULT NULL,
  _internal_notes   text DEFAULT NULL
)
RETURNS TABLE (
  out_reservation_id   uuid,
  out_reservation_code text,
  out_status           text,
  out_arrival_at       timestamptz,
  out_departure_at     timestamptz,
  out_was_replay       boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id          uuid := auth.uid();
  _org_id           uuid;
  _prop_active      boolean;
  _currency_code    char(3);
  _role             text;
  _stay_policy      text;
  _turnaround_mins  integer;
  _departure_at     timestamptz;
  _alloc_ends_at    timestamptz;
  _clean_key        text;
  _clean_req        text;
  _clean_notes      text;
  _canonical_rooms  jsonb;
  _payload_hash     text;
  _existing         public.reservations%ROWTYPE;
  _res_code         text;
  _res_id           uuid;
  _res_room_id      uuid;
  _guest_active     boolean;
  _room_rec         RECORD;
  _room_db          public.rooms%ROWTYPE;
  _rt_db            public.room_types%ROWTYPE;
  _blocking_code    text;
  _item_count       integer;
  _distinct_count   integer;
  _attempt          integer := 0;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT p.org_id, p.is_active, p.currency_code
  INTO _org_id, _prop_active, _currency_code
  FROM public.properties AS p
  WHERE p.id = _property_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or property not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_org_id, _property_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk') THEN
    RAISE EXCEPTION 'Access denied or property not found' USING ERRCODE = '42501';
  END IF;

  IF NOT _prop_active THEN
    RAISE EXCEPTION 'Cannot create reservations for an inactive property' USING ERRCODE = 'P0001';
  END IF;

  IF _booking_source IS NULL OR _booking_source NOT IN ('phone', 'walk_in') THEN
    RAISE EXCEPTION 'Booking source must be phone or walk_in' USING ERRCODE = '22023';
  END IF;

  IF _arrival_at IS NULL THEN
    RAISE EXCEPTION 'Arrival timestamp is required' USING ERRCODE = '22023';
  END IF;

  IF _arrival_at > now() + interval '366 days' THEN
    RAISE EXCEPTION 'Arrival cannot be more than 366 days in the future' USING ERRCODE = '22023';
  END IF;

  IF _days IS NULL OR _days < 1 OR _days > 90 THEN
    RAISE EXCEPTION 'Stay length must be between 1 and 90 days' USING ERRCODE = '22023';
  END IF;

  _clean_key := btrim(COALESCE(_idempotency_key, ''));
  IF char_length(_clean_key) < 16 OR char_length(_clean_key) > 128 THEN
    RAISE EXCEPTION 'Valid idempotency key (16-128 chars) is required' USING ERRCODE = '22023';
  END IF;

  _clean_req := NULLIF(btrim(COALESCE(_special_requests, '')), '');
  IF _clean_req IS NOT NULL AND char_length(_clean_req) > 500 THEN
    RAISE EXCEPTION 'Special requests must be 500 characters or fewer' USING ERRCODE = '23514';
  END IF;

  _clean_notes := NULLIF(btrim(COALESCE(_internal_notes, '')), '');
  IF _clean_notes IS NOT NULL AND char_length(_clean_notes) > 500 THEN
    RAISE EXCEPTION 'Internal notes must be 500 characters or fewer' USING ERRCODE = '23514';
  END IF;

  IF _rooms IS NULL OR jsonb_typeof(_rooms) <> 'array' THEN
    RAISE EXCEPTION 'At least one room must be selected' USING ERRCODE = '22023';
  END IF;

  _item_count := jsonb_array_length(_rooms);
  IF _item_count < 1 OR _item_count > 25 THEN
    RAISE EXCEPTION 'A reservation must contain between 1 and 25 rooms' USING ERRCODE = '22023';
  END IF;

  WITH parsed AS (
    SELECT
      (elem ->> 'room_id')::uuid AS room_id,
      COALESCE((elem ->> 'adults')::integer, 0) AS adults,
      COALESCE((elem ->> 'children')::integer, 0) AS children
    FROM jsonb_array_elements(_rooms) AS elem
  )
  SELECT
    count(DISTINCT room_id),
    jsonb_agg(
      jsonb_build_object('room_id', room_id, 'adults', adults, 'children', children)
      ORDER BY room_id
    )
  INTO _distinct_count, _canonical_rooms
  FROM parsed;

  IF _distinct_count <> _item_count THEN
    RAISE EXCEPTION 'Each room can only appear once in a reservation' USING ERRCODE = '22023';
  END IF;

  SELECT
    COALESCE(hs.stay_policy, 'rolling_24h'),
    COALESCE(hs.turnaround_minutes, 0)
  INTO _stay_policy, _turnaround_mins
  FROM public.hotel_settings AS hs
  WHERE hs.org_id = _org_id
    AND hs.property_id = _property_id;

  IF NOT FOUND THEN
    _stay_policy := 'rolling_24h';
    _turnaround_mins := 0;
  END IF;

  IF _stay_policy <> 'rolling_24h' THEN
    RAISE EXCEPTION 'Property stay policy % is not supported', _stay_policy USING ERRCODE = 'P0001';
  END IF;

  _departure_at := _arrival_at + (_days * interval '24 hours');
  _alloc_ends_at := _departure_at + (_turnaround_mins * interval '1 minute');

  _payload_hash := encode(
    sha256(
      convert_to(
        concat_ws(
          '|',
          _org_id::text,
          _property_id::text,
          _guest_id::text,
          _booking_source,
          to_char(_arrival_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          _days::text,
          _canonical_rooms::text,
          COALESCE(_clean_req, ''),
          COALESCE(_clean_notes, '')
        ),
        'UTF8'
      )
    ),
    'hex'
  );

  PERFORM pg_advisory_xact_lock(
    hashtext(_org_id::text || ':' || _property_id::text || ':' || _clean_key)
  );

  SELECT r.*
  INTO _existing
  FROM public.reservations AS r
  WHERE r.org_id = _org_id
    AND r.property_id = _property_id
    AND r.idempotency_key = _clean_key;

  IF FOUND THEN
    IF _existing.idempotency_hash <> _payload_hash THEN
      RAISE EXCEPTION 'Idempotency key already used for a different reservation payload'
        USING ERRCODE = '23505';
    END IF;
    RETURN QUERY
    SELECT
      _existing.id AS out_reservation_id,
      _existing.reservation_code AS out_reservation_code,
      _existing.status AS out_status,
      _existing.arrival_at AS out_arrival_at,
      _existing.departure_at AS out_departure_at,
      true AS out_was_replay;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.properties AS p
  WHERE p.org_id = _org_id
    AND p.id = _property_id
    AND p.is_active = true
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot create reservations for an inactive property' USING ERRCODE = 'P0001';
  END IF;

  SELECT g.is_active
  INTO _guest_active
  FROM public.guests AS g
  WHERE g.org_id = _org_id
    AND g.property_id = _property_id
    AND g.id = _guest_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected guest does not belong to this property' USING ERRCODE = '23503';
  END IF;

  IF NOT _guest_active THEN
    RAISE EXCEPTION 'Selected guest profile is inactive' USING ERRCODE = 'P0001';
  END IF;

  LOOP
    _attempt := _attempt + 1;
    _res_code := public.generate_reservation_code();
    EXIT WHEN NOT EXISTS (
      SELECT 1
      FROM public.reservations AS r
      WHERE r.org_id = _org_id
        AND r.property_id = _property_id
        AND r.reservation_code = _res_code
    );
    IF _attempt >= 25 THEN
      RAISE EXCEPTION 'Unable to allocate unique reservation code' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  INSERT INTO public.reservations (
    org_id,
    property_id,
    reservation_code,
    guest_id,
    booking_source,
    status,
    stay_policy,
    turnaround_minutes,
    arrival_at,
    days,
    departure_at,
    special_requests,
    internal_notes,
    idempotency_key,
    idempotency_hash,
    created_by,
    updated_by
  )
  VALUES (
    _org_id,
    _property_id,
    _res_code,
    _guest_id,
    _booking_source,
    'reserved',
    _stay_policy,
    _turnaround_mins,
    _arrival_at,
    _days,
    _departure_at,
    _clean_req,
    _clean_notes,
    _clean_key,
    _payload_hash,
    _user_id,
    _user_id
  )
  RETURNING id INTO _res_id;

  FOR _room_rec IN
    SELECT
      (elem ->> 'room_id')::uuid AS room_id,
      (elem ->> 'adults')::integer AS adults,
      (elem ->> 'children')::integer AS children
    FROM jsonb_array_elements(_canonical_rooms) AS elem
  LOOP
    IF _room_rec.adults < 1 OR _room_rec.adults > 20 OR _room_rec.children < 0 OR _room_rec.children > 20 THEN
      RAISE EXCEPTION 'Invalid occupancy count on selected room' USING ERRCODE = '22023';
    END IF;

    SELECT rm.*
    INTO _room_db
    FROM public.rooms AS rm
    WHERE rm.org_id = _org_id
      AND rm.property_id = _property_id
      AND rm.id = _room_rec.room_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected room does not belong to this property' USING ERRCODE = '23503';
    END IF;

    IF NOT _room_db.is_active THEN
      RAISE EXCEPTION 'Room % is retired and cannot be booked', _room_db.room_number
        USING ERRCODE = 'P0001';
    END IF;

    -- Block booking if an overdue checked_in stay still holds this room (windows within 12h)
    IF _arrival_at <= (now() + interval '12 hours') THEN
      SELECT r.reservation_code
      INTO _blocking_code
      FROM public.reservation_rooms AS rr
      JOIN public.reservations AS r
        ON r.org_id = rr.org_id
       AND r.property_id = rr.property_id
       AND r.id = rr.reservation_id
      WHERE rr.org_id = _org_id
        AND rr.property_id = _property_id
        AND rr.room_id = _room_db.id
        AND r.status = 'checked_in'
        AND r.due_out_at < now()
      LIMIT 1;

      IF FOUND THEN
        RAISE EXCEPTION 'Room % is currently occupied by overdue reservation % (not yet checked out)',
          _room_db.room_number, _blocking_code
          USING ERRCODE = '23P01';
      END IF;
    END IF;

    SELECT rt.*
    INTO _rt_db
    FROM public.room_types AS rt
    WHERE rt.org_id = _org_id
      AND rt.property_id = _property_id
      AND rt.id = _room_db.room_type_id
    FOR SHARE;

    IF NOT FOUND OR NOT _rt_db.is_active THEN
      RAISE EXCEPTION 'Room type for room % is inactive', _room_db.room_number
        USING ERRCODE = 'P0001';
    END IF;

    IF _room_rec.adults > _rt_db.max_adults
       OR _room_rec.children > _rt_db.max_children
       OR (_room_rec.adults + _room_rec.children) > _rt_db.max_occupancy
    THEN
      RAISE EXCEPTION 'Guest count (% adults, % children) exceeds capacity of room %',
        _room_rec.adults, _room_rec.children, _room_db.room_number
        USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.reservation_rooms (
      org_id,
      property_id,
      reservation_id,
      room_id,
      room_type_id,
      adults,
      children,
      currency_code,
      snapshot_base_occupancy,
      snapshot_rate_paise,
      snapshot_extra_adult_rate_paise,
      snapshot_extra_child_rate_paise
    )
    VALUES (
      _org_id,
      _property_id,
      _res_id,
      _room_db.id,
      _rt_db.id,
      _room_rec.adults::smallint,
      _room_rec.children::smallint,
      _currency_code,
      _rt_db.base_occupancy,
      _rt_db.base_rate_paise,
      _rt_db.extra_adult_rate_paise,
      _rt_db.extra_child_rate_paise
    )
    RETURNING id INTO _res_room_id;

    INSERT INTO public.room_allocations (
      org_id,
      property_id,
      room_id,
      kind,
      block_type,
      reservation_id,
      reservation_room_id,
      starts_at,
      ends_at,
      reason,
      status
    )
    VALUES (
      _org_id,
      _property_id,
      _room_db.id,
      'stay',
      NULL,
      _res_id,
      _res_room_id,
      _arrival_at,
      _alloc_ends_at,
      'Reservation ' || _res_code,
      'active'
    );
  END LOOP;

  INSERT INTO public.reservation_history (
    org_id,
    property_id,
    reservation_id,
    event_type,
    from_status,
    to_status,
    details,
    actor_user_id
  )
  VALUES (
    _org_id,
    _property_id,
    _res_id,
    'created',
    NULL,
    'reserved',
    jsonb_build_object(
      'reservation_code', _res_code,
      'booking_source', _booking_source,
      'arrival_at', _arrival_at,
      'days', _days,
      'departure_at', _departure_at,
      'turnaround_minutes', _turnaround_mins,
      'room_count', _item_count
    ),
    _user_id
  );

  RETURN QUERY
  SELECT
    _res_id AS out_reservation_id,
    _res_code AS out_reservation_code,
    'reserved'::text AS out_status,
    _arrival_at AS out_arrival_at,
    _departure_at AS out_departure_at,
    false AS out_was_replay;
END;
$$;

-- ------------------------------------------------------------
-- 6. CHECK-IN, STAY GUESTS UPDATE, CHECK-OUT & ROOM OCCUPANCY RPCS
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.check_in_reservation(
  _reservation_id               uuid,
  _idempotency_key              text,
  _room_assignments             jsonb DEFAULT '[]'::jsonb,
  _primary_id_type              text DEFAULT NULL,
  _primary_id_last4             text DEFAULT NULL,
  _allow_dirty_override         boolean DEFAULT false,
  _allow_missing_id_override    boolean DEFAULT false,
  _allow_early_checkin_override boolean DEFAULT false,
  _keep_planned_due_out         boolean DEFAULT false,
  _override_reason              text DEFAULT NULL
)
RETURNS TABLE (
  out_reservation_id uuid,
  out_status         text,
  out_checked_in_at  timestamptz,
  out_due_out_at     timestamptz,
  out_was_replay     boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id            uuid := auth.uid();
  _res                public.reservations%ROWTYPE;
  _role               text;
  _clean_key          text;
  _clean_reason       text;
  _clean_id_type      text;
  _clean_id_last4     text;
  _is_manager         boolean;
  _checked_in_at      timestamptz;
  _due_out_at         timestamptz;
  _alloc_ends_at      timestamptz;
  _payload_hash       text;
  _primary_guest      public.guests%ROWTYPE;
  _primary_identity   public.guest_identities%ROWTYPE;
  _has_primary_id     boolean := false;
  _rr                 public.reservation_rooms%ROWTYPE;
  _assign_elem        jsonb;
  _target_room_id     uuid;
  _adults             integer;
  _children           integer;
  _guests_json        jsonb;
  _guest_elem         jsonb;
  _room_db            public.rooms%ROWTYPE;
  _old_room_db        public.rooms%ROWTYPE;
  _rt_db              public.room_types%ROWTYPE;
  _blocking_code      text;
  _blocking_until     timestamptz;
  _conflict_kind      text;
  _primary_assigned   boolean := false;
  _primary_guest_row  boolean;
  _guest_kind         text;
  _guest_name         text;
  _guest_id_type      text;
  _guest_id_last4     text;
  _adult_entries         integer;
  _child_entries         integer;
  _first_room_adults     integer := 0;
  _first_room_max_adults integer := 0;
  _g_idx                 integer;
  _rr_first_id           uuid;
  _due_out_reason        text := NULL;
  _checkin_reason        text := NULL;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  _clean_key := btrim(COALESCE(_idempotency_key, ''));
  IF char_length(_clean_key) < 16 OR char_length(_clean_key) > 128 THEN
    RAISE EXCEPTION 'Valid check-in idempotency key (16-128 chars) is required' USING ERRCODE = '22023';
  END IF;

  _clean_reason := NULLIF(btrim(COALESCE(_override_reason, '')), '');
  IF _clean_reason IS NOT NULL AND char_length(_clean_reason) > 300 THEN
    RAISE EXCEPTION 'Override reason must be 300 characters or fewer' USING ERRCODE = '22023';
  END IF;

  _clean_id_type := NULLIF(btrim(COALESCE(_primary_id_type, '')), '');
  _clean_id_last4 := NULLIF(upper(btrim(COALESCE(_primary_id_last4, ''))), '');
  IF (_clean_id_type IS NULL) <> (_clean_id_last4 IS NULL) THEN
    RAISE EXCEPTION 'Both ID type and last 4 characters are required when adding primary ID'
      USING ERRCODE = '22023';
  END IF;
  IF _clean_id_last4 IS NOT NULL AND _clean_id_last4 !~ '^[A-Z0-9]{4}$' THEN
    RAISE EXCEPTION 'Primary ID last 4 must be exactly 4 alphanumeric characters' USING ERRCODE = '23514';
  END IF;

  IF _room_assignments IS NULL OR jsonb_typeof(_room_assignments) <> 'array' THEN
    RAISE EXCEPTION 'Room assignments must be a JSON array' USING ERRCODE = '22023';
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
  _is_manager := (_role IN ('owner', 'org_admin', 'property_manager'));

  _payload_hash := encode(
    sha256(
      convert_to(
        concat_ws(
          '|',
          _res.id::text,
          _room_assignments::text,
          COALESCE(_clean_id_type, ''),
          COALESCE(_clean_id_last4, ''),
          _allow_dirty_override::text,
          _allow_missing_id_override::text,
          _allow_early_checkin_override::text,
          _keep_planned_due_out::text,
          COALESCE(_clean_reason, '')
        ),
        'UTF8'
      )
    ),
    'hex'
  );

  PERFORM pg_advisory_xact_lock(
    hashtext(_res.org_id::text || ':' || _res.property_id::text || ':ci:' || _clean_key)
  );

  -- Refresh _res in case concurrent call completed
  SELECT r.* INTO _res FROM public.reservations AS r WHERE r.id = _reservation_id;

  IF _res.checkin_idempotency_key = _clean_key THEN
    IF _res.checkin_idempotency_hash <> _payload_hash THEN
      RAISE EXCEPTION 'Check-in idempotency key already used with different details'
        USING ERRCODE = '23505';
    END IF;
    RETURN QUERY
    SELECT
      _res.id AS out_reservation_id,
      _res.status AS out_status,
      _res.checked_in_at AS out_checked_in_at,
      _res.due_out_at AS out_due_out_at,
      true AS out_was_replay;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.reservations AS r2
    WHERE r2.org_id = _res.org_id
      AND r2.property_id = _res.property_id
      AND r2.checkin_idempotency_key = _clean_key
  ) THEN
    RAISE EXCEPTION 'Check-in idempotency key already used for a different reservation'
      USING ERRCODE = '23505';
  END IF;

  IF _res.status <> 'reserved' THEN
    RAISE EXCEPTION 'Only reserved bookings can be checked in (current status: %)', _res.status
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1
  FROM public.properties AS p
  WHERE p.org_id = _res.org_id
    AND p.id = _res.property_id
    AND p.is_active = true
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot check in reservations for an inactive property' USING ERRCODE = 'P0001';
  END IF;

  -- Check 12-hour pre-arrival check-in window
  IF now() < (_res.arrival_at - interval '12 hours') THEN
    IF NOT _allow_early_checkin_override THEN
      RAISE EXCEPTION 'Check-in is only allowed starting 12 hours before expected arrival'
        USING ERRCODE = 'P0001';
    END IF;
    IF NOT _is_manager THEN
      RAISE EXCEPTION 'Only owner, org_admin, or property_manager can override early check-in'
        USING ERRCODE = '42501';
    END IF;
    IF _clean_reason IS NULL THEN
      RAISE EXCEPTION 'An override reason is required for early check-in' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Fetch primary guest & optional ID
  SELECT g.* INTO _primary_guest
  FROM public.guests AS g
  WHERE g.org_id = _res.org_id
    AND g.property_id = _res.property_id
    AND g.id = _res.guest_id;

  IF _clean_id_type IS NOT NULL THEN
    INSERT INTO public.guest_identities (
      org_id,
      property_id,
      guest_id,
      id_type,
      id_last4
    )
    VALUES (
      _res.org_id,
      _res.property_id,
      _res.guest_id,
      _clean_id_type,
      _clean_id_last4
    )
    ON CONFLICT (org_id, property_id, guest_id) DO UPDATE
    SET
      id_type = EXCLUDED.id_type,
      id_last4 = EXCLUDED.id_last4,
      updated_by = _user_id
    RETURNING * INTO _primary_identity;
    _has_primary_id := true;
  ELSE
    SELECT gi.*
    INTO _primary_identity
    FROM public.guest_identities AS gi
    WHERE gi.org_id = _res.org_id
      AND gi.property_id = _res.property_id
      AND gi.guest_id = _res.guest_id
    ORDER BY gi.updated_at DESC, gi.created_at DESC
    LIMIT 1;

    IF FOUND THEN
      _has_primary_id := true;
    END IF;
  END IF;

  IF NOT _has_primary_id THEN
    IF NOT _allow_missing_id_override THEN
      RAISE EXCEPTION 'Primary guest ID type and last 4 characters are required before check-in'
        USING ERRCODE = 'P0001';
    END IF;
    IF NOT _is_manager THEN
      RAISE EXCEPTION 'Only owner, org_admin, or property_manager can override missing primary ID'
        USING ERRCODE = '42501';
    END IF;
    IF _clean_reason IS NULL THEN
      RAISE EXCEPTION 'An override reason is required when primary ID is missing' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF jsonb_array_length(_room_assignments) > 0 THEN
    IF EXISTS (
      SELECT 1
      FROM jsonb_array_elements(_room_assignments) AS elem
      WHERE NULLIF(btrim(COALESCE(elem ->> 'reservation_room_id', '')), '') IS NULL
    ) THEN
      RAISE EXCEPTION 'Each room assignment must include a valid reservation_room_id'
        USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM jsonb_array_elements(_room_assignments) AS elem
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.reservation_rooms AS rr_chk
        WHERE rr_chk.org_id = _res.org_id
          AND rr_chk.property_id = _res.property_id
          AND rr_chk.reservation_id = _res.id
          AND rr_chk.id = NULLIF(btrim(COALESCE(elem ->> 'reservation_room_id', '')), '')::uuid
      )
    ) THEN
      RAISE EXCEPTION 'Room assignment contains a reservation_room_id that does not belong to this reservation'
        USING ERRCODE = '23503';
    END IF;

    IF (
      SELECT count(*) <> count(DISTINCT (NULLIF(btrim(COALESCE(elem ->> 'reservation_room_id', '')), '')::uuid))
      FROM jsonb_array_elements(_room_assignments) AS elem
    ) THEN
      RAISE EXCEPTION 'Duplicate reservation_room_id in room assignments'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  _checked_in_at := now();

  IF _keep_planned_due_out THEN
    IF NOT _is_manager THEN
      RAISE EXCEPTION 'Only owner, org_admin, or property_manager can keep planned check-out time'
        USING ERRCODE = '42501';
    END IF;
    IF _clean_reason IS NULL THEN
      RAISE EXCEPTION 'A reason is required to keep planned check-out time' USING ERRCODE = '22023';
    END IF;
    IF _res.departure_at <= _checked_in_at THEN
      RAISE EXCEPTION 'Planned check-out time has already passed; cannot keep planned check-out'
        USING ERRCODE = 'P0001';
    END IF;
    _due_out_at := _res.departure_at;
    _due_out_reason := _clean_reason;
  ELSE
    _due_out_at := _checked_in_at + (_res.days * interval '24 hours');
  END IF;

  IF _allow_dirty_override OR _allow_missing_id_override OR _allow_early_checkin_override THEN
    _checkin_reason := _clean_reason;
  END IF;

  _alloc_ends_at := _due_out_at + (_res.turnaround_minutes * interval '1 minute');

  PERFORM set_config('hms.allow_res_lifecycle_write', 'on', true);
  PERFORM set_config('hms.allow_checkin_room_update', 'on', true);
  PERFORM set_config('hms.allow_stay_guests_write', 'on', true);

  UPDATE public.reservations AS r
  SET
    status = 'checked_in',
    checked_in_at = _checked_in_at,
    due_out_at = _due_out_at,
    checked_in_by = _user_id,
    checkin_override_reason = _checkin_reason,
    due_out_override_reason = _due_out_reason,
    checkin_idempotency_key = _clean_key,
    checkin_idempotency_hash = _payload_hash,
    updated_by = _user_id
  WHERE r.id = _res.id;

  -- Pick first reserved room in deterministic order to host primary stay_guest record if none specified
  SELECT rr_first.id
  INTO _rr_first_id
  FROM public.reservation_rooms AS rr_first
  WHERE rr_first.org_id = _res.org_id
    AND rr_first.property_id = _res.property_id
    AND rr_first.reservation_id = _res.id
  ORDER BY rr_first.created_at, rr_first.id
  LIMIT 1;

  -- Process each reservation room deterministically
  FOR _rr IN
    SELECT *
    FROM public.reservation_rooms AS rr
    WHERE rr.org_id = _res.org_id
      AND rr.property_id = _res.property_id
      AND rr.reservation_id = _res.id
    ORDER BY rr.created_at, rr.id
    FOR UPDATE
  LOOP
    SELECT elem
    INTO _assign_elem
    FROM jsonb_array_elements(_room_assignments) AS elem
    WHERE NULLIF(btrim(COALESCE(elem ->> 'reservation_room_id', '')), '')::uuid = _rr.id
    LIMIT 1;

    _target_room_id := COALESCE(NULLIF(btrim(COALESCE(_assign_elem ->> 'room_id', '')), '')::uuid, _rr.room_id);
    _adults := COALESCE((_assign_elem ->> 'adults')::integer, _rr.adults);
    _children := COALESCE((_assign_elem ->> 'children')::integer, _rr.children);
    _guests_json := COALESCE(_assign_elem -> 'stay_guests', '[]'::jsonb);

    IF _guests_json IS NULL OR jsonb_typeof(_guests_json) <> 'array' THEN
      RAISE EXCEPTION 'stay_guests entry must be a JSON array' USING ERRCODE = '22023';
    END IF;

    -- Lock target room
    SELECT rm.*
    INTO _room_db
    FROM public.rooms AS rm
    WHERE rm.org_id = _res.org_id
      AND rm.property_id = _res.property_id
      AND rm.id = _target_room_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected room does not belong to this property' USING ERRCODE = '23503';
    END IF;

    IF NOT _room_db.is_active THEN
      RAISE EXCEPTION 'Room % is retired and cannot be checked in', _room_db.room_number
        USING ERRCODE = 'P0001';
    END IF;

    IF _room_db.room_type_id IS DISTINCT FROM _rr.room_type_id THEN
      RAISE EXCEPTION 'Cannot switch to room % of a different room type (requires Slice 2c-2)',
        _room_db.room_number
        USING ERRCODE = 'P0001';
    END IF;

    -- Check room physical readiness
    IF _room_db.status <> 'available' THEN
      IF NOT _allow_dirty_override THEN
        RAISE EXCEPTION 'Room % is not ready for check-in (current status: %)',
          _room_db.room_number, _room_db.status
          USING ERRCODE = 'P0001';
      END IF;
      IF NOT _is_manager THEN
        RAISE EXCEPTION 'Only owner, org_admin, or property_manager can override room readiness'
          USING ERRCODE = '42501';
      END IF;
      IF _clean_reason IS NULL THEN
        RAISE EXCEPTION 'An override reason is required to check in to a non-available room'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- Check capacity of room type
    SELECT rt.*
    INTO _rt_db
    FROM public.room_types AS rt
    WHERE rt.org_id = _res.org_id
      AND rt.property_id = _res.property_id
      AND rt.id = _rr.room_type_id;

    IF _adults < 1 OR _adults > _rt_db.max_adults
       OR _children < 0 OR _children > _rt_db.max_children
       OR (_adults + _children) > _rt_db.max_occupancy
    THEN
      RAISE EXCEPTION 'Guest count (% adults, % children) exceeds capacity of room %',
        _adults, _children, _room_db.room_number
        USING ERRCODE = '23514';
    END IF;

    -- Overdue / active checked_in stay check on target room
    SELECT r2.reservation_code, r2.due_out_at
    INTO _blocking_code, _blocking_until
    FROM public.reservation_rooms AS rr2
    JOIN public.reservations AS r2
      ON r2.org_id = rr2.org_id
     AND r2.property_id = rr2.property_id
     AND r2.id = rr2.reservation_id
    WHERE rr2.org_id = _res.org_id
      AND rr2.property_id = _res.property_id
      AND rr2.room_id = _room_db.id
      AND r2.id <> _res.id
      AND r2.status = 'checked_in'
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'Room % is still occupied by checked-in reservation % (due out %)',
        _room_db.room_number, _blocking_code, _blocking_until
        USING ERRCODE = '23P01';
    END IF;

    -- If room changed (same room_type_id), record room_changed history event
    IF _target_room_id IS DISTINCT FROM _rr.room_id THEN
      SELECT rm_old.* INTO _old_room_db
      FROM public.rooms AS rm_old
      WHERE rm_old.id = _rr.room_id;

      INSERT INTO public.reservation_history (
        org_id,
        property_id,
        reservation_id,
        event_type,
        from_status,
        to_status,
        details,
        actor_user_id
      )
      VALUES (
        _res.org_id,
        _res.property_id,
        _res.id,
        'room_changed',
        'reserved',
        'checked_in',
        jsonb_build_object(
          'reservation_room_id', _rr.id,
          'previous_room_id', _rr.room_id,
          'previous_room_number', _old_room_db.room_number,
          'new_room_id', _target_room_id,
          'new_room_number', _room_db.room_number
        ),
        _user_id
      );
    END IF;

    IF _target_room_id IS DISTINCT FROM _rr.room_id
       OR _adults IS DISTINCT FROM _rr.adults
       OR _children IS DISTINCT FROM _rr.children
    THEN
      UPDATE public.reservation_rooms
      SET
        room_id = _target_room_id,
        adults = _adults::smallint,
        children = _children::smallint
      WHERE id = _rr.id;
    END IF;

    -- Release the old stay allocation row (never mutate its room_id or window)
    UPDATE public.room_allocations AS a
    SET
      status = 'released',
      release_note = 'Superseded at check-in for reservation ' || _res.reservation_code
    WHERE a.org_id = _res.org_id
      AND a.property_id = _res.property_id
      AND a.reservation_id = _res.id
      AND a.reservation_room_id = _rr.id
      AND a.kind = 'stay'
      AND a.status = 'active';

    -- Insert new actual-stay allocation, surfacing conflicting reservation_code cleanly on 23P01
    BEGIN
      INSERT INTO public.room_allocations (
        org_id,
        property_id,
        room_id,
        kind,
        block_type,
        reservation_id,
        reservation_room_id,
        starts_at,
        ends_at,
        reason,
        status
      )
      VALUES (
        _res.org_id,
        _res.property_id,
        _room_db.id,
        'stay',
        NULL,
        _res.id,
        _rr.id,
        _checked_in_at,
        _alloc_ends_at,
        'Checked in ' || _res.reservation_code,
        'active'
      );
    EXCEPTION WHEN exclusion_violation THEN
      SELECT a2.kind, r2.reservation_code, a2.ends_at
      INTO _conflict_kind, _blocking_code, _blocking_until
      FROM public.room_allocations AS a2
      LEFT JOIN public.reservations AS r2
        ON r2.id = a2.reservation_id
      WHERE a2.room_id = _room_db.id
        AND a2.status = 'active'
        AND tstzrange(a2.starts_at, a2.ends_at, '[)') && tstzrange(_checked_in_at, _alloc_ends_at, '[)')
      ORDER BY a2.starts_at ASC
      LIMIT 1;

      IF _conflict_kind = 'stay' AND _blocking_code IS NOT NULL THEN
        RAISE EXCEPTION 'Check-in window on room % collides with booking % (starts/holds until %)',
          _room_db.room_number, _blocking_code, _blocking_until
          USING ERRCODE = '23P01';
      ELSE
        RAISE EXCEPTION 'Check-in window on room % collides with an active maintenance block',
          _room_db.room_number
          USING ERRCODE = '23P01';
      END IF;
    END;

    -- Insert stay_guests rows for this room
    _adult_entries := 0;
    _child_entries := 0;

    IF jsonb_array_length(_guests_json) > 0 THEN
      FOR _g_idx IN 0 .. (jsonb_array_length(_guests_json) - 1) LOOP
        _guest_elem := _guests_json -> _g_idx;
        _guest_name := btrim(COALESCE(_guest_elem ->> 'full_name', ''));
        _guest_kind := COALESCE(NULLIF(btrim(_guest_elem ->> 'guest_kind'), ''), 'adult');
        _primary_guest_row := COALESCE((_guest_elem ->> 'is_primary')::boolean, false);
        _guest_id_type := NULLIF(btrim(COALESCE(_guest_elem ->> 'id_type', '')), '');
        _guest_id_last4 := NULLIF(upper(btrim(COALESCE(_guest_elem ->> 'id_last4', ''))), '');

        IF char_length(_guest_name) = 0 OR char_length(_guest_name) > 120 THEN
          RAISE EXCEPTION 'Guest full name (1-120 chars) is required for every stay guest' USING ERRCODE = '22023';
        END IF;

        IF _guest_kind = 'adult' THEN
          _adult_entries := _adult_entries + 1;
        ELSIF _guest_kind = 'child' THEN
          _child_entries := _child_entries + 1;
        ELSE
          RAISE EXCEPTION 'stay_guests guest_kind must be adult or child' USING ERRCODE = '22023';
        END IF;

        IF _primary_guest_row THEN
          IF _primary_assigned THEN
            RAISE EXCEPTION 'Only one primary guest record is allowed per reservation' USING ERRCODE = '22023';
          END IF;
          _primary_assigned := true;
          IF _guest_id_type IS NULL AND _has_primary_id THEN
            _guest_id_type := _primary_identity.id_type;
            _guest_id_last4 := _primary_identity.id_last4;
          END IF;
        END IF;

        INSERT INTO public.stay_guests (
          org_id,
          property_id,
          reservation_id,
          reservation_room_id,
          full_name,
          guest_kind,
          is_primary,
          id_type,
          id_last4
        )
        VALUES (
          _res.org_id,
          _res.property_id,
          _res.id,
          _rr.id,
          _guest_name,
          _guest_kind,
          _primary_guest_row,
          _guest_id_type,
          _guest_id_last4
        );
      END LOOP;

      IF _adult_entries < 1 THEN
        RAISE EXCEPTION 'At least one named adult is required for room %',
          _room_db.room_number
          USING ERRCODE = '22023';
      END IF;

      IF _adult_entries > _adults OR _child_entries > _children THEN
        RAISE EXCEPTION 'Stay guest entries exceed confirmed room occupancy (% adults, % children)',
          _adults, _children
          USING ERRCODE = '23514';
      END IF;
    ELSIF _rr.id = _rr_first_id AND NOT _primary_assigned THEN
      -- Copy primary guest and primary guest_identity row into stay_guests automatically
      _primary_assigned := true;
      _adult_entries := 1;
      INSERT INTO public.stay_guests (
        org_id,
        property_id,
        reservation_id,
        reservation_room_id,
        full_name,
        guest_kind,
        is_primary,
        id_type,
        id_last4
      )
      VALUES (
        _res.org_id,
        _res.property_id,
        _res.id,
        _rr.id,
        _primary_guest.full_name,
        'adult',
        true,
        CASE WHEN _has_primary_id THEN _primary_identity.id_type ELSE NULL END,
        CASE WHEN _has_primary_id THEN _primary_identity.id_last4 ELSE NULL END
      );
    ELSE
      RAISE EXCEPTION 'At least one named adult is required for room %',
        _room_db.room_number
        USING ERRCODE = '22023';
    END IF;

    IF _rr.id = _rr_first_id THEN
      _first_room_adults := _adult_entries;
      _first_room_max_adults := _adults;
    END IF;
  END LOOP;

  -- Ensure primary stay_guest row exists on check-in if custom arrays omitted is_primary
  IF NOT _primary_assigned AND _rr_first_id IS NOT NULL THEN
    IF (_first_room_adults + 1) > _first_room_max_adults THEN
      RAISE EXCEPTION 'A primary adult guest must be designated or adult count increased for the first room'
        USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.stay_guests (
      org_id,
      property_id,
      reservation_id,
      reservation_room_id,
      full_name,
      guest_kind,
      is_primary,
      id_type,
      id_last4
    )
    VALUES (
      _res.org_id,
      _res.property_id,
      _res.id,
      _rr_first_id,
      _primary_guest.full_name,
      'adult',
      true,
      CASE WHEN _has_primary_id THEN _primary_identity.id_type ELSE NULL END,
      CASE WHEN _has_primary_id THEN _primary_identity.id_last4 ELSE NULL END
    );
  END IF;

  INSERT INTO public.reservation_history (
    org_id,
    property_id,
    reservation_id,
    event_type,
    from_status,
    to_status,
    reason,
    details,
    actor_user_id
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    'checked_in',
    'reserved',
    'checked_in',
    COALESCE(_due_out_reason, _checkin_reason),
    jsonb_build_object(
      'checked_in_at', _checked_in_at,
      'due_out_at', _due_out_at,
      'kept_planned_due_out', _keep_planned_due_out,
      'dirty_override', _allow_dirty_override,
      'missing_id_override', _allow_missing_id_override,
      'early_checkin_override', _allow_early_checkin_override
    ),
    _user_id
  );

  PERFORM set_config('hms.allow_res_lifecycle_write', '', true);
  PERFORM set_config('hms.allow_checkin_room_update', '', true);
  PERFORM set_config('hms.allow_stay_guests_write', '', true);

  RETURN QUERY
  SELECT
    _res.id AS out_reservation_id,
    'checked_in'::text AS out_status,
    _checked_in_at AS out_checked_in_at,
    _due_out_at AS out_due_out_at,
    false AS out_was_replay;
END;
$$;

-- update_stay_guests: works ONLY while reservation is checked_in; adds companions / updates typos / deactivates (no DELETE)
CREATE OR REPLACE FUNCTION public.update_stay_guests(
  _reservation_room_id uuid,
  _guests              jsonb,
  _note                text DEFAULT NULL
)
RETURNS SETOF public.stay_guests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id       uuid := auth.uid();
  _rr            public.reservation_rooms%ROWTYPE;
  _res           public.reservations%ROWTYPE;
  _role          text;
  _clean_note    text;
  _elem          jsonb;
  _existing_sg   public.stay_guests%ROWTYPE;
  _sg_id         uuid;
  _full_name     text;
  _guest_kind    text;
  _is_active     boolean;
  _id_type       text;
  _id_last4      text;
  _adult_count   integer;
  _child_count   integer;
  _idx           integer;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF _guests IS NULL OR jsonb_typeof(_guests) <> 'array' OR jsonb_array_length(_guests) = 0 THEN
    RAISE EXCEPTION 'At least one guest update entry is required' USING ERRCODE = '22023';
  END IF;

  _clean_note := NULLIF(btrim(COALESCE(_note, '')), '');
  IF _clean_note IS NOT NULL AND char_length(_clean_note) > 300 THEN
    RAISE EXCEPTION 'Note must be 300 characters or fewer' USING ERRCODE = '22023';
  END IF;

  SELECT rr.* INTO _rr
  FROM public.reservation_rooms AS rr
  WHERE rr.id = _reservation_room_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or reservation room not found' USING ERRCODE = '42501';
  END IF;

  SELECT r.* INTO _res
  FROM public.reservations AS r
  WHERE r.org_id = _rr.org_id
    AND r.property_id = _rr.property_id
    AND r.id = _rr.reservation_id
  FOR UPDATE;

  _role := public.get_property_access_role(_res.org_id, _res.property_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk') THEN
    RAISE EXCEPTION 'Access denied or reservation room not found' USING ERRCODE = '42501';
  END IF;

  IF _res.status <> 'checked_in' THEN
    RAISE EXCEPTION 'Stay guests can only be updated while reservation is checked_in'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('hms.allow_stay_guests_write', 'on', true);

  FOR _idx IN 0 .. (jsonb_array_length(_guests) - 1) LOOP
    _elem := _guests -> _idx;
    _sg_id := NULLIF(btrim(COALESCE(_elem ->> 'id', '')), '')::uuid;

    IF _sg_id IS NOT NULL THEN
      SELECT sg.*
      INTO _existing_sg
      FROM public.stay_guests AS sg
      WHERE sg.id = _sg_id
        AND sg.org_id = _res.org_id
        AND sg.property_id = _res.property_id
        AND sg.reservation_id = _res.id
        AND sg.reservation_room_id = _rr.id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Stay guest record does not belong to this reservation room'
          USING ERRCODE = '23503';
      END IF;

      _full_name := CASE
        WHEN _elem ? 'full_name' THEN btrim(COALESCE(_elem ->> 'full_name', ''))
        ELSE _existing_sg.full_name
      END;
      _guest_kind := CASE
        WHEN _elem ? 'guest_kind' THEN COALESCE(NULLIF(btrim(_elem ->> 'guest_kind'), ''), 'adult')
        ELSE _existing_sg.guest_kind
      END;
      _is_active := CASE
        WHEN _elem ? 'is_active' THEN COALESCE((_elem ->> 'is_active')::boolean, true)
        ELSE _existing_sg.is_active
      END;
      _id_type := CASE
        WHEN _elem ? 'id_type' THEN NULLIF(btrim(COALESCE(_elem ->> 'id_type', '')), '')
        ELSE _existing_sg.id_type
      END;
      _id_last4 := CASE
        WHEN _elem ? 'id_last4' THEN NULLIF(upper(btrim(COALESCE(_elem ->> 'id_last4', ''))), '')
        ELSE _existing_sg.id_last4
      END;

      UPDATE public.stay_guests AS sg
      SET
        full_name = _full_name,
        guest_kind = _guest_kind,
        is_active = _is_active,
        id_type = _id_type,
        id_last4 = _id_last4
      WHERE sg.id = _existing_sg.id;
    ELSE
      _full_name := btrim(COALESCE(_elem ->> 'full_name', ''));
      _guest_kind := COALESCE(NULLIF(btrim(_elem ->> 'guest_kind'), ''), 'adult');
      _is_active := COALESCE((_elem ->> 'is_active')::boolean, true);
      _id_type := NULLIF(btrim(COALESCE(_elem ->> 'id_type', '')), '');
      _id_last4 := NULLIF(upper(btrim(COALESCE(_elem ->> 'id_last4', ''))), '');

      INSERT INTO public.stay_guests (
        org_id,
        property_id,
        reservation_id,
        reservation_room_id,
        full_name,
        guest_kind,
        is_primary,
        is_active,
        id_type,
        id_last4
      )
      VALUES (
        _res.org_id,
        _res.property_id,
        _res.id,
        _rr.id,
        _full_name,
        _guest_kind,
        false,
        _is_active,
        _id_type,
        _id_last4
      );
    END IF;
  END LOOP;

  SELECT
    count(*) FILTER (WHERE sg.guest_kind = 'adult' AND sg.is_active),
    count(*) FILTER (WHERE sg.guest_kind = 'child' AND sg.is_active)
  INTO _adult_count, _child_count
  FROM public.stay_guests AS sg
  WHERE sg.org_id = _res.org_id
    AND sg.property_id = _res.property_id
    AND sg.reservation_room_id = _rr.id;

  IF _adult_count < 1 THEN
    RAISE EXCEPTION 'At least one active adult guest is required in each room'
      USING ERRCODE = '23514';
  END IF;

  IF _adult_count > _rr.adults OR _child_count > _rr.children THEN
    RAISE EXCEPTION 'Active stay guests (% adults, % children) exceed room count (% adults, % children)',
      _adult_count, _child_count, _rr.adults, _rr.children
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.stay_guests AS sg
    WHERE sg.org_id = _res.org_id
      AND sg.property_id = _res.property_id
      AND sg.reservation_id = _res.id
      AND sg.is_primary = true
      AND sg.is_active = true
  ) THEN
    RAISE EXCEPTION 'Primary stay guest must remain active' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.reservation_history (
    org_id,
    property_id,
    reservation_id,
    event_type,
    from_status,
    to_status,
    reason,
    details,
    actor_user_id
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    'guests_updated',
    'checked_in',
    'checked_in',
    _clean_note,
    jsonb_build_object(
      'reservation_room_id', _rr.id,
      'active_adults', _adult_count,
      'active_children', _child_count
    ),
    _user_id
  );

  PERFORM set_config('hms.allow_stay_guests_write', '', true);

  RETURN QUERY
  SELECT sg.*
  FROM public.stay_guests AS sg
  WHERE sg.org_id = _res.org_id
    AND sg.property_id = _res.property_id
    AND sg.reservation_room_id = _rr.id
  ORDER BY sg.is_primary DESC, sg.created_at ASC, sg.id ASC;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_out_reservation(
  _reservation_id  uuid,
  _idempotency_key text
)
RETURNS TABLE (
  out_reservation_id   uuid,
  out_status           text,
  out_checked_out_at   timestamptz,
  out_overstay_minutes integer,
  out_was_replay       boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id           uuid := auth.uid();
  _res               public.reservations%ROWTYPE;
  _role              text;
  _clean_key         text;
  _payload_hash      text;
  _checked_out_at    timestamptz;
  _overstay_mins     integer;
  _release_early     boolean := false;
  _rr                RECORD;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  _clean_key := btrim(COALESCE(_idempotency_key, ''));
  IF char_length(_clean_key) < 16 OR char_length(_clean_key) > 128 THEN
    RAISE EXCEPTION 'Valid check-out idempotency key (16-128 chars) is required' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO _res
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
    sha256(convert_to(_res.id::text || '|checkout', 'UTF8')),
    'hex'
  );

  PERFORM pg_advisory_xact_lock(
    hashtext(_res.org_id::text || ':' || _res.property_id::text || ':co:' || _clean_key)
  );

  SELECT r.* INTO _res FROM public.reservations AS r WHERE r.id = _reservation_id;

  IF _res.checkout_idempotency_key = _clean_key THEN
    IF _res.checkout_idempotency_hash <> _payload_hash THEN
      RAISE EXCEPTION 'Check-out idempotency key already used with different payload'
        USING ERRCODE = '23505';
    END IF;
    RETURN QUERY
    SELECT
      _res.id AS out_reservation_id,
      _res.status AS out_status,
      _res.checked_out_at AS out_checked_out_at,
      _res.overstay_minutes AS out_overstay_minutes,
      true AS out_was_replay;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.reservations AS r2
    WHERE r2.org_id = _res.org_id
      AND r2.property_id = _res.property_id
      AND r2.checkout_idempotency_key = _clean_key
  ) THEN
    RAISE EXCEPTION 'Check-out idempotency key already used for a different reservation'
      USING ERRCODE = '23505';
  END IF;

  IF _res.status <> 'checked_in' THEN
    RAISE EXCEPTION 'Only checked-in stays can be checked out (current status: %)', _res.status
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(hs.release_room_on_early_checkout, false)
  INTO _release_early
  FROM public.hotel_settings AS hs
  WHERE hs.org_id = _res.org_id
    AND hs.property_id = _res.property_id;

  IF NOT FOUND THEN
    _release_early := false;
  END IF;

  _checked_out_at := now();
  _overstay_mins := GREATEST(
    0,
    floor(extract(epoch FROM (_checked_out_at - _res.due_out_at)) / 60)::integer
  );

  PERFORM set_config('hms.allow_res_lifecycle_write', 'on', true);

  UPDATE public.reservations AS r
  SET
    status = 'checked_out',
    checked_out_at = _checked_out_at,
    checked_out_by = _user_id,
    overstay_minutes = _overstay_mins,
    checkout_idempotency_key = _clean_key,
    checkout_idempotency_hash = _payload_hash,
    updated_by = _user_id
  WHERE r.id = _res.id;

  PERFORM set_config('hms.allow_res_lifecycle_write', '', true);

  -- Release room_allocations on on-time/late checkout, or on early checkout when property setting is true
  IF _checked_out_at >= _res.due_out_at OR _release_early THEN
    UPDATE public.room_allocations AS a
    SET
      status = 'released',
      release_note = CASE
        WHEN _checked_out_at < _res.due_out_at THEN 'Early checkout released for ' || _res.reservation_code
        ELSE 'Checked out ' || _res.reservation_code
      END
    WHERE a.org_id = _res.org_id
      AND a.property_id = _res.property_id
      AND a.reservation_id = _res.id
      AND a.kind = 'stay'
      AND a.status = 'active';
  END IF;

  -- Mark all rooms in this stay physically dirty in the same transaction through the room status pipeline
  PERFORM set_config('hms.allow_checkout_dirty', 'on', true);
  PERFORM set_config('hms.status_note', 'Checked out ' || _res.reservation_code, true);

  FOR _rr IN
    SELECT rm.id, rm.status
    FROM public.reservation_rooms AS rr
    JOIN public.rooms AS rm
      ON rm.org_id = rr.org_id
     AND rm.property_id = rr.property_id
     AND rm.id = rr.room_id
    WHERE rr.org_id = _res.org_id
      AND rr.property_id = _res.property_id
      AND rr.reservation_id = _res.id
    ORDER BY rm.id
    FOR UPDATE OF rm
  LOOP
    IF _rr.status <> 'dirty' THEN
      UPDATE public.rooms AS rm
      SET status = 'dirty'
      WHERE rm.id = _rr.id;
    END IF;
  END LOOP;

  PERFORM set_config('hms.allow_checkout_dirty', '', true);
  PERFORM set_config('hms.status_note', '', true);

  INSERT INTO public.reservation_history (
    org_id,
    property_id,
    reservation_id,
    event_type,
    from_status,
    to_status,
    details,
    actor_user_id
  )
  VALUES (
    _res.org_id,
    _res.property_id,
    _res.id,
    'checked_out',
    'checked_in',
    'checked_out',
    jsonb_build_object(
      'checked_out_at', _checked_out_at,
      'due_out_at', _res.due_out_at,
      'overstay_minutes', _overstay_mins,
      'allocation_released', (_checked_out_at >= _res.due_out_at OR _release_early)
    ),
    _user_id
  );

  RETURN QUERY
  SELECT
    _res.id AS out_reservation_id,
    'checked_out'::text AS out_status,
    _checked_out_at AS out_checked_out_at,
    _overstay_mins AS out_overstay_minutes,
    false AS out_was_replay;
END;
$$;

-- Privacy-safe room occupancy state for all property roles (zero guest/reservation PII)
CREATE OR REPLACE FUNCTION public.list_room_occupancy(
  _property_id uuid
)
RETURNS TABLE (
  out_room_id         uuid,
  out_occupancy_state text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id     uuid := auth.uid();
  _org_id      uuid;
  _tz          text;
  _today_date  date;
  _day_start   timestamptz;
  _day_end     timestamptz;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT p.org_id, p.timezone
  INTO _org_id, _tz
  FROM public.properties AS p
  WHERE p.id = _property_id;

  IF NOT FOUND OR NOT public.has_property_access(_org_id, _property_id) THEN
    RAISE EXCEPTION 'Access denied or property not found' USING ERRCODE = '42501';
  END IF;

  _today_date := (now() AT TIME ZONE _tz)::date;
  _day_start := (_today_date::timestamp AT TIME ZONE _tz);
  _day_end := ((_today_date + 1)::timestamp AT TIME ZONE _tz);

  RETURN QUERY
  SELECT
    rm.id AS out_room_id,
    CASE
      WHEN EXISTS (
        SELECT 1
        FROM public.reservation_rooms AS rr
        JOIN public.reservations AS r
          ON r.org_id = rr.org_id
         AND r.property_id = rr.property_id
         AND r.id = rr.reservation_id
        WHERE rr.org_id = _org_id
          AND rr.property_id = _property_id
          AND rr.room_id = rm.id
          AND r.status = 'checked_in'
          AND r.due_out_at < now()
      ) THEN 'overdue'::text
      WHEN EXISTS (
        SELECT 1
        FROM public.reservation_rooms AS rr
        JOIN public.reservations AS r
          ON r.org_id = rr.org_id
         AND r.property_id = rr.property_id
         AND r.id = rr.reservation_id
        WHERE rr.org_id = _org_id
          AND rr.property_id = _property_id
          AND rr.room_id = rm.id
          AND r.status = 'checked_in'
          AND r.due_out_at >= now()
          AND r.due_out_at >= _day_start
          AND r.due_out_at < _day_end
      ) THEN 'due_out_today'::text
      WHEN EXISTS (
        SELECT 1
        FROM public.reservation_rooms AS rr
        JOIN public.reservations AS r
          ON r.org_id = rr.org_id
         AND r.property_id = rr.property_id
         AND r.id = rr.reservation_id
        WHERE rr.org_id = _org_id
          AND rr.property_id = _property_id
          AND rr.room_id = rm.id
          AND r.status = 'checked_in'
      ) THEN 'occupied'::text
      WHEN EXISTS (
        SELECT 1
        FROM public.reservation_rooms AS rr
        JOIN public.reservations AS r
          ON r.org_id = rr.org_id
         AND r.property_id = rr.property_id
         AND r.id = rr.reservation_id
        WHERE rr.org_id = _org_id
          AND rr.property_id = _property_id
          AND rr.room_id = rm.id
          AND r.status = 'reserved'
          AND r.arrival_at >= _day_start
          AND r.arrival_at < _day_end
      ) THEN 'reserved_today'::text
      ELSE 'vacant'::text
    END AS out_occupancy_state
  FROM public.rooms AS rm
  WHERE rm.org_id = _org_id
    AND rm.property_id = _property_id
    AND rm.is_active = true
  ORDER BY rm.room_number;
END;
$$;

-- ------------------------------------------------------------
-- 7. FUNCTION PERMISSIONS
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.guard_stay_guests_write() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_stay_guest_changes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_reservations_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_reservation_rooms_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_rooms_update() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.check_in_reservation(
  uuid, text, jsonb, text, text, boolean, boolean, boolean, boolean, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_in_reservation(
  uuid, text, jsonb, text, text, boolean, boolean, boolean, boolean, text
) TO authenticated;

REVOKE ALL ON FUNCTION public.update_stay_guests(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_stay_guests(uuid, jsonb, text) TO authenticated;

REVOKE ALL ON FUNCTION public.check_out_reservation(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_out_reservation(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.list_room_occupancy(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_room_occupancy(uuid) TO authenticated;
