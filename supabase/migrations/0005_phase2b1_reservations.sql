-- Phase 2b-1: Guests, guest ID register, rolling-24h reservations, rate snapshots, allocations & history
-- Do not edit 0001, 0002, 0003, or 0004 migrations.

BEGIN;

-- ------------------------------------------------------------
-- 1. hotel_settings: stay_policy & turnaround_minutes
-- ------------------------------------------------------------

ALTER TABLE public.hotel_settings
  ADD COLUMN stay_policy text NOT NULL DEFAULT 'rolling_24h',
  ADD COLUMN turnaround_minutes integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT chk_hotel_settings_stay_policy
    CHECK (stay_policy IN ('rolling_24h', 'fixed_checkout')),
  ADD CONSTRAINT chk_hotel_settings_turnaround_minutes
    CHECK (turnaround_minutes BETWEEN 0 AND 240);

-- fixed_checkout is designed in schema but disabled until implemented in a future slice.
CREATE OR REPLACE FUNCTION public.guard_hotel_settings_stay_policy()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.stay_policy IS DISTINCT FROM 'rolling_24h' THEN
    RAISE EXCEPTION 'Only rolling_24h stay policy is enabled; fixed_checkout is not available yet'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_hotel_settings_guard_stay_policy
  BEFORE INSERT OR UPDATE ON public.hotel_settings
  FOR EACH ROW EXECUTE FUNCTION public.guard_hotel_settings_stay_policy();

GRANT UPDATE (stay_policy, turnaround_minutes) ON public.hotel_settings TO authenticated;

-- ------------------------------------------------------------
-- 2. GUESTS & GUEST IDENTITIES (1:1 ID split for accounting secrecy)
-- ------------------------------------------------------------

-- 2a. guests (mobile is NOT unique: repeat/shared numbers allowed; indexed for search)
CREATE TABLE public.guests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL,
  property_id  uuid NOT NULL,
  full_name    text NOT NULL,
  mobile       text NOT NULL,
  email        text,
  city         text,
  company_name text,
  notes        text,
  is_active    boolean NOT NULL DEFAULT true,
  created_by   uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by   uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_guests_org_prop_id UNIQUE (org_id, property_id, id),
  CONSTRAINT fk_guests_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,

  CONSTRAINT chk_guests_full_name_len CHECK (
    char_length(btrim(full_name)) > 0 AND char_length(full_name) <= 120
  ),
  CONSTRAINT chk_guests_mobile_format CHECK (mobile ~ '^\+?[0-9]{8,15}$'),
  CONSTRAINT chk_guests_email_format_len CHECK (
    email IS NULL
    OR (
      char_length(email) <= 254
      AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    )
  ),
  CONSTRAINT chk_guests_city_len CHECK (
    city IS NULL OR (char_length(btrim(city)) > 0 AND char_length(city) <= 100)
  ),
  CONSTRAINT chk_guests_company_len CHECK (
    company_name IS NULL OR (char_length(btrim(company_name)) > 0 AND char_length(company_name) <= 120)
  ),
  CONSTRAINT chk_guests_notes_len CHECK (notes IS NULL OR char_length(notes) <= 500)
);

CREATE INDEX idx_guests_prop_mobile ON public.guests (org_id, property_id, mobile);
CREATE INDEX idx_guests_prop_name ON public.guests (org_id, property_id, lower(full_name));

-- 2b. guest_identities (id_type + id_last4 ONLY; NO access for accounting or housekeeping)
CREATE TABLE public.guest_identities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL,
  property_id uuid NOT NULL,
  guest_id    uuid NOT NULL,
  id_type     text NOT NULL,
  id_last4    text NOT NULL,
  created_by  uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by  uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_guest_identities_guest UNIQUE (org_id, property_id, guest_id),
  CONSTRAINT fk_guest_identities_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_guest_identities_guest FOREIGN KEY (org_id, property_id, guest_id)
    REFERENCES public.guests(org_id, property_id, id) ON DELETE RESTRICT,

  CONSTRAINT chk_guest_identities_type CHECK (
    id_type IN ('aadhaar', 'passport', 'driving_licence', 'voter_id', 'pan', 'other')
  ),
  CONSTRAINT chk_guest_identities_last4 CHECK (id_last4 ~ '^[A-Za-z0-9]{4}$')
);

-- ------------------------------------------------------------
-- 3. RESERVATIONS, RESERVATION_ROOMS & RESERVATION_HISTORY
-- ------------------------------------------------------------

-- 3a. reservations (status 'checked_in'/'checked_out' added in 2c; no editable money columns)
CREATE TABLE public.reservations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL,
  property_id         uuid NOT NULL,
  reservation_code    text NOT NULL,
  guest_id            uuid NOT NULL,
  booking_source      text NOT NULL,
  status              text NOT NULL DEFAULT 'reserved',
  stay_policy         text NOT NULL DEFAULT 'rolling_24h',
  turnaround_minutes  integer NOT NULL DEFAULT 0,
  arrival_at          timestamptz NOT NULL,
  days                integer NOT NULL,
  departure_at        timestamptz NOT NULL,
  special_requests    text,
  internal_notes      text,
  cancellation_reason text,
  cancelled_at        timestamptz,
  cancelled_by        uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  idempotency_key     text NOT NULL,
  idempotency_hash    text NOT NULL,
  created_by          uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by          uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_reservations_org_prop_id UNIQUE (org_id, property_id, id),
  CONSTRAINT uq_reservations_prop_code UNIQUE (org_id, property_id, reservation_code),
  CONSTRAINT uq_reservations_prop_idempotency UNIQUE (org_id, property_id, idempotency_key),
  CONSTRAINT fk_reservations_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_reservations_guest FOREIGN KEY (org_id, property_id, guest_id)
    REFERENCES public.guests(org_id, property_id, id) ON DELETE RESTRICT,

  -- 8 unambiguous uppercase chars (no 0/O/1/I/L)
  CONSTRAINT chk_reservations_code_format CHECK (
    reservation_code ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$'
  ),
  CONSTRAINT chk_reservations_source CHECK (booking_source IN ('phone', 'walk_in')),
  CONSTRAINT chk_reservations_status CHECK (status IN ('reserved', 'cancelled', 'no_show')),
  CONSTRAINT chk_reservations_stay_policy CHECK (stay_policy IN ('rolling_24h', 'fixed_checkout')),
  CONSTRAINT chk_reservations_turnaround CHECK (turnaround_minutes BETWEEN 0 AND 240),
  CONSTRAINT chk_reservations_days CHECK (days BETWEEN 1 AND 90),
  CONSTRAINT chk_reservations_departure CHECK (departure_at > arrival_at),
  CONSTRAINT chk_reservations_requests_len CHECK (
    special_requests IS NULL OR char_length(special_requests) <= 500
  ),
  CONSTRAINT chk_reservations_notes_len CHECK (
    internal_notes IS NULL OR char_length(internal_notes) <= 500
  ),
  CONSTRAINT chk_reservations_cancel_reason CHECK (
    (status = 'cancelled' AND cancellation_reason IS NOT NULL AND cancelled_at IS NOT NULL
      AND char_length(btrim(cancellation_reason)) > 0 AND char_length(cancellation_reason) <= 300)
    OR
    (status <> 'cancelled' AND cancellation_reason IS NULL)
  ),
  CONSTRAINT chk_reservations_idempotency_len CHECK (
    char_length(btrim(idempotency_key)) BETWEEN 16 AND 128
  ),
  CONSTRAINT chk_reservations_idempotency_hash CHECK (idempotency_hash ~ '^[0-9a-f]{64}$')
);

CREATE INDEX idx_reservations_prop_arrival ON public.reservations (org_id, property_id, arrival_at);
CREATE INDEX idx_reservations_prop_departure ON public.reservations (org_id, property_id, departure_at);
CREATE INDEX idx_reservations_prop_status ON public.reservations (org_id, property_id, status);
CREATE INDEX idx_reservations_guest ON public.reservations (org_id, property_id, guest_id);

-- 3b. reservation_rooms (immutable catalog rate snapshot per reserved room; override columns deferred to 2b-2)
CREATE TABLE public.reservation_rooms (
  id                              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                          uuid NOT NULL,
  property_id                     uuid NOT NULL,
  reservation_id                  uuid NOT NULL,
  room_id                         uuid NOT NULL,
  room_type_id                    uuid NOT NULL,
  adults                          smallint NOT NULL,
  children                        smallint NOT NULL DEFAULT 0,
  currency_code                   char(3) NOT NULL,
  snapshot_base_occupancy         smallint NOT NULL,
  snapshot_rate_paise             integer NOT NULL,
  snapshot_extra_adult_rate_paise integer NOT NULL,
  snapshot_extra_child_rate_paise integer NOT NULL,
  created_by                      uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by                      uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at                      timestamptz NOT NULL DEFAULT now(),
  updated_at                      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_reservation_rooms_org_prop_id UNIQUE (org_id, property_id, id),
  CONSTRAINT uq_reservation_rooms_res_room UNIQUE (org_id, property_id, reservation_id, room_id),
  CONSTRAINT fk_reservation_rooms_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_reservation_rooms_reservation FOREIGN KEY (org_id, property_id, reservation_id)
    REFERENCES public.reservations(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_reservation_rooms_room FOREIGN KEY (org_id, property_id, room_id)
    REFERENCES public.rooms(org_id, property_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_reservation_rooms_room_type FOREIGN KEY (org_id, property_id, room_type_id)
    REFERENCES public.room_types(org_id, property_id, id) ON DELETE RESTRICT,

  CONSTRAINT chk_reservation_rooms_adults CHECK (adults BETWEEN 1 AND 20),
  CONSTRAINT chk_reservation_rooms_children CHECK (children BETWEEN 0 AND 20),
  CONSTRAINT chk_reservation_rooms_currency CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_reservation_rooms_base_occ CHECK (snapshot_base_occupancy BETWEEN 1 AND 20),
  CONSTRAINT chk_reservation_rooms_rate CHECK (snapshot_rate_paise BETWEEN 0 AND 100000000),
  CONSTRAINT chk_reservation_rooms_extra_adult CHECK (snapshot_extra_adult_rate_paise BETWEEN 0 AND 100000000),
  CONSTRAINT chk_reservation_rooms_extra_child CHECK (snapshot_extra_child_rate_paise BETWEEN 0 AND 100000000)
);

CREATE INDEX idx_reservation_rooms_reservation ON public.reservation_rooms (org_id, property_id, reservation_id);

-- 3c. reservation_history (append-only, written by SECURITY DEFINER RPCs only)
CREATE TABLE public.reservation_history (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL,
  property_id    uuid NOT NULL,
  reservation_id uuid NOT NULL,
  event_type     text NOT NULL,
  from_status    text,
  to_status      text,
  reason         text,
  details        jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_user_id  uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT fk_reservation_history_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_reservation_history_reservation FOREIGN KEY (org_id, property_id, reservation_id)
    REFERENCES public.reservations(org_id, property_id, id) ON DELETE RESTRICT,

  CONSTRAINT chk_reservation_history_event CHECK (
    event_type IN ('created', 'cancelled', 'no_show', 'details_updated')
  ),
  CONSTRAINT chk_reservation_history_from CHECK (
    from_status IS NULL OR from_status IN ('reserved', 'cancelled', 'no_show')
  ),
  CONSTRAINT chk_reservation_history_to CHECK (
    to_status IS NULL OR to_status IN ('reserved', 'cancelled', 'no_show')
  ),
  CONSTRAINT chk_reservation_history_reason_len CHECK (
    reason IS NULL OR char_length(reason) <= 300
  )
);

CREATE INDEX idx_reservation_history_res_created
  ON public.reservation_history (org_id, property_id, reservation_id, created_at DESC, id DESC);

-- ------------------------------------------------------------
-- 4. EXTEND room_allocations FOR kind = 'stay' (zero table rewrite)
-- ------------------------------------------------------------

ALTER TABLE public.room_allocations
  ADD COLUMN reservation_id uuid,
  ADD COLUMN reservation_room_id uuid,
  ADD CONSTRAINT fk_room_allocations_reservation FOREIGN KEY (org_id, property_id, reservation_id)
    REFERENCES public.reservations(org_id, property_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_room_allocations_reservation_room FOREIGN KEY (org_id, property_id, reservation_room_id)
    REFERENCES public.reservation_rooms(org_id, property_id, id) ON DELETE RESTRICT,
  DROP CONSTRAINT chk_room_allocations_kind,
  ADD CONSTRAINT chk_room_allocations_kind CHECK (kind IN ('block', 'stay')),
  DROP CONSTRAINT chk_room_allocations_kind_fields,
  ADD CONSTRAINT chk_room_allocations_kind_fields CHECK (
    (kind = 'block'
      AND block_type IS NOT NULL
      AND reason IS NOT NULL
      AND reservation_id IS NULL
      AND reservation_room_id IS NULL)
    OR
    (kind = 'stay'
      AND reservation_id IS NOT NULL
      AND reservation_room_id IS NOT NULL
      AND block_type IS NULL)
  );

CREATE INDEX idx_room_allocations_reservation
  ON public.room_allocations (org_id, property_id, reservation_id);

-- Keep trg_guard_room_allocations_update from 0004 untouched; add companion immutability guard for new FK columns.
CREATE OR REPLACE FUNCTION public.prevent_room_allocation_res_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.reservation_id IS DISTINCT FROM OLD.reservation_id
     OR NEW.reservation_room_id IS DISTINCT FROM OLD.reservation_room_id
  THEN
    RAISE EXCEPTION 'Allocation reservation links are immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_room_allocations_immutable_res
  BEFORE UPDATE ON public.room_allocations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_room_allocation_res_change();

-- Tighten room_allocations RLS: housekeeping can see maintenance blocks only (never guest stays);
-- direct client UPDATEs are restricted to kind = 'block' (stay cancellations go via RPCs).
DROP POLICY room_allocations_select ON public.room_allocations;
CREATE POLICY room_allocations_select ON public.room_allocations
  FOR SELECT USING (
    (kind = 'block' AND public.has_property_access(org_id, property_id))
    OR (
      kind = 'stay'
      AND public.get_property_access_role(org_id, property_id)
        IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
    )
  );

DROP POLICY room_allocations_update ON public.room_allocations;
CREATE POLICY room_allocations_update ON public.room_allocations
  FOR UPDATE USING (
    public.is_property_manager(org_id, property_id)
    AND kind = 'block'
  )
  WITH CHECK (
    public.is_property_manager(org_id, property_id)
    AND kind = 'block'
  );

-- ------------------------------------------------------------
-- 5. TRIGGERS (updated_at, immutability, server pins, audit)
-- ------------------------------------------------------------

CREATE TRIGGER trg_guests_updated_at
  BEFORE UPDATE ON public.guests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_guest_identities_updated_at
  BEFORE UPDATE ON public.guest_identities
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_reservations_updated_at
  BEFORE UPDATE ON public.reservations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_reservation_rooms_updated_at
  BEFORE UPDATE ON public.reservation_rooms
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 5a. guests guards
CREATE OR REPLACE FUNCTION public.guard_guests_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _prop_active boolean;
BEGIN
  NEW.created_at := now();
  NEW.updated_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := auth.uid();
    NEW.updated_by := auth.uid();
  END IF;

  SELECT p.is_active
  INTO _prop_active
  FROM public.properties AS p
  WHERE p.org_id = NEW.org_id
    AND p.id = NEW.property_id
  FOR SHARE;

  IF NOT FOUND OR NOT _prop_active THEN
    RAISE EXCEPTION 'Cannot add guests to an inactive property' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_guests_insert
  BEFORE INSERT ON public.guests
  FOR EACH ROW EXECUTE FUNCTION public.guard_guests_insert();

CREATE OR REPLACE FUNCTION public.guard_guests_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'org_id, property_id, and creation metadata are immutable on guests'
      USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_guests_update
  BEFORE UPDATE ON public.guests
  FOR EACH ROW EXECUTE FUNCTION public.guard_guests_update();

-- 5b. guest_identities guards
CREATE OR REPLACE FUNCTION public.guard_guest_identities_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.created_at := now();
  NEW.updated_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := auth.uid();
    NEW.updated_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_guest_identities_insert
  BEFORE INSERT ON public.guest_identities
  FOR EACH ROW EXECUTE FUNCTION public.guard_guest_identities_insert();

CREATE OR REPLACE FUNCTION public.guard_guest_identities_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.guest_id IS DISTINCT FROM OLD.guest_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Guest identity ownership keys are immutable' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_guest_identities_update
  BEFORE UPDATE ON public.guest_identities
  FOR EACH ROW EXECUTE FUNCTION public.guard_guest_identities_update();

-- 5c. reservations guards
CREATE OR REPLACE FUNCTION public.guard_reservations_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.departure_at IS DISTINCT FROM (NEW.arrival_at + (NEW.days * interval '24 hours')) THEN
    RAISE EXCEPTION 'departure_at must equal arrival_at + days * 24 hours'
      USING ERRCODE = '23514';
  END IF;

  NEW.created_at := now();
  NEW.updated_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := auth.uid();
    NEW.updated_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_reservations_insert
  BEFORE INSERT ON public.reservations
  FOR EACH ROW EXECUTE FUNCTION public.guard_reservations_insert();

CREATE OR REPLACE FUNCTION public.guard_reservations_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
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

  IF OLD.status <> 'reserved' THEN
    RAISE EXCEPTION 'Only reserved bookings can be modified (current status: %)', OLD.status
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status NOT IN ('cancelled', 'no_show') THEN
      RAISE EXCEPTION 'Invalid reservation status transition from % to %', OLD.status, NEW.status
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_reservations_update
  BEFORE UPDATE ON public.reservations
  FOR EACH ROW EXECUTE FUNCTION public.guard_reservations_update();

-- 5d. reservation_rooms guards (snapshot rates & structure immutable in 2b-1)
CREATE OR REPLACE FUNCTION public.guard_reservation_rooms_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.created_at := now();
  NEW.updated_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := auth.uid();
    NEW.updated_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_reservation_rooms_insert
  BEFORE INSERT ON public.reservation_rooms
  FOR EACH ROW EXECUTE FUNCTION public.guard_reservation_rooms_insert();

CREATE OR REPLACE FUNCTION public.prevent_reservation_rooms_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'reservation_rooms rate snapshots are immutable' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_reservation_rooms_immutable
  BEFORE UPDATE OR DELETE ON public.reservation_rooms
  FOR EACH ROW EXECUTE FUNCTION public.prevent_reservation_rooms_mutation();

-- 5e. reservation_history immutability guard
CREATE OR REPLACE FUNCTION public.prevent_reservation_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'reservation_history is append-only and cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_reservation_history_immutable
  BEFORE UPDATE OR DELETE ON public.reservation_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_reservation_history_mutation();

-- 5f. Audit triggers (shared audit_table_changes for normal tables; privacy-safe trigger for guest_identities)
CREATE OR REPLACE FUNCTION public.audit_guest_identity_changes()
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
    _action := 'guest_identities.created';
    _metadata := jsonb_build_object(
      'guest_id', NEW.guest_id,
      'after', jsonb_build_object(
        'id_type', NEW.id_type,
        'id_last4_set', true
      )
    );
  ELSIF TG_OP = 'UPDATE' THEN
    _action := 'guest_identities.updated';
    _metadata := jsonb_build_object(
      'guest_id', NEW.guest_id,
      'before', jsonb_build_object(
        'id_type', OLD.id_type,
        'id_last4_set', true
      ),
      'after', jsonb_build_object(
        'id_type', NEW.id_type,
        'id_last4_set', true
      ),
      'id_last4_changed', (NEW.id_last4 IS DISTINCT FROM OLD.id_last4)
    );
  ELSE
    _action := 'guest_identities.deleted';
    _metadata := jsonb_build_object(
      'guest_id', OLD.guest_id,
      'before', jsonb_build_object(
        'id_type', OLD.id_type,
        'id_last4_set', true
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
    'guest_identities',
    (_row ->> 'id')::uuid,
    _metadata
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_guests
  AFTER INSERT OR UPDATE OR DELETE ON public.guests
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

CREATE TRIGGER trg_audit_guest_identities
  AFTER INSERT OR UPDATE OR DELETE ON public.guest_identities
  FOR EACH ROW EXECUTE FUNCTION public.audit_guest_identity_changes();

CREATE TRIGGER trg_audit_reservations
  AFTER INSERT OR UPDATE OR DELETE ON public.reservations
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

CREATE TRIGGER trg_audit_reservation_rooms
  AFTER INSERT OR UPDATE OR DELETE ON public.reservation_rooms
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

-- ------------------------------------------------------------
-- 6. ROW LEVEL SECURITY POLICIES
-- ------------------------------------------------------------

ALTER TABLE public.guests              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guest_identities    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservation_rooms   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservation_history ENABLE ROW LEVEL SECURITY;

-- guests (accounting read-only; housekeeping none)
CREATE POLICY guests_select ON public.guests
  FOR SELECT USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

CREATE POLICY guests_insert ON public.guests
  FOR INSERT WITH CHECK (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  );

CREATE POLICY guests_update ON public.guests
  FOR UPDATE USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  )
  WITH CHECK (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  );

-- guest_identities (front_desk & managers+ only; accounting & housekeeping have ZERO access)
CREATE POLICY guest_identities_select ON public.guest_identities
  FOR SELECT USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  );

CREATE POLICY guest_identities_insert ON public.guest_identities
  FOR INSERT WITH CHECK (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  );

CREATE POLICY guest_identities_update ON public.guest_identities
  FOR UPDATE USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  )
  WITH CHECK (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  );

-- reservations (accounting read-only; housekeeping none; creates go via create_reservation RPC)
CREATE POLICY reservations_select ON public.reservations
  FOR SELECT USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

CREATE POLICY reservations_update ON public.reservations
  FOR UPDATE USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  )
  WITH CHECK (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk')
  );

-- reservation_rooms (read via RLS; writes ONLY via create_reservation RPC)
CREATE POLICY reservation_rooms_select ON public.reservation_rooms
  FOR SELECT USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

-- reservation_history (read via RLS; writes ONLY via SECURITY DEFINER RPCs)
CREATE POLICY reservation_history_select ON public.reservation_history
  FOR SELECT USING (
    public.get_property_access_role(org_id, property_id)
      IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
  );

-- ------------------------------------------------------------
-- 7. INTERNAL CODE HELPER & SECURITY DEFINER RPCS
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.generate_reservation_code()
RETURNS text
LANGUAGE plpgsql
VOLATILE
SET search_path = public, pg_temp
AS $$
DECLARE
  _alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  _bytes    bytea;
  _code     text := '';
  _i        integer;
  _idx      integer;
BEGIN
  _bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  FOR _i IN 0..7 LOOP
    _idx := (get_byte(_bytes, _i) % 31) + 1;
    _code := _code || substr(_alphabet, _idx, 1);
  END LOOP;
  RETURN _code;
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

  -- Canonicalize & sort room selections to prevent deadlocks and detect duplicate rooms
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

  -- Serialize idempotency check for (org_id, property_id, idempotency_key)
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

  -- Lock active property & guest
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

  -- Generate unused 8-char reservation code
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
    IF _attempt >= 10 THEN
      RAISE EXCEPTION 'Could not allocate a unique reservation code' USING ERRCODE = 'P0001';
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
    idempotency_hash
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
    _payload_hash
  )
  RETURNING id INTO _res_id;

  -- Lock rooms in deterministic room_id order, snapshot room_type rates, and create stay allocations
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

  UPDATE public.reservations AS r
  SET
    status = 'cancelled',
    cancellation_reason = _clean_reason,
    cancelled_at = now(),
    cancelled_by = _user_id,
    updated_by = _user_id
  WHERE r.id = _res.id
  RETURNING r.* INTO _updated;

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

  UPDATE public.reservations AS r
  SET
    status = 'no_show',
    updated_by = _user_id
  WHERE r.id = _res.id
  RETURNING r.* INTO _updated;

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
  ORDER BY rm.room_number;
END;
$$;

-- ------------------------------------------------------------
-- 8. TABLE, COLUMN & FUNCTION PERMISSIONS
-- ------------------------------------------------------------

REVOKE ALL ON public.guests              FROM PUBLIC, anon;
REVOKE ALL ON public.guest_identities    FROM PUBLIC, anon;
REVOKE ALL ON public.reservations        FROM PUBLIC, anon;
REVOKE ALL ON public.reservation_rooms   FROM PUBLIC, anon;
REVOKE ALL ON public.reservation_history FROM PUBLIC, anon;

REVOKE ALL ON public.guests FROM authenticated;
GRANT SELECT ON public.guests TO authenticated;
GRANT INSERT (
  org_id,
  property_id,
  full_name,
  mobile,
  email,
  city,
  company_name,
  notes
) ON public.guests TO authenticated;
GRANT UPDATE (
  full_name,
  mobile,
  email,
  city,
  company_name,
  notes,
  is_active
) ON public.guests TO authenticated;

REVOKE ALL ON public.guest_identities FROM authenticated;
GRANT SELECT ON public.guest_identities TO authenticated;
GRANT INSERT (
  org_id,
  property_id,
  guest_id,
  id_type,
  id_last4
) ON public.guest_identities TO authenticated;
GRANT UPDATE (
  id_type,
  id_last4
) ON public.guest_identities TO authenticated;

REVOKE ALL ON public.reservations FROM authenticated;
GRANT SELECT ON public.reservations TO authenticated;
GRANT UPDATE (
  booking_source,
  special_requests,
  internal_notes
) ON public.reservations TO authenticated;

REVOKE ALL ON public.reservation_rooms FROM authenticated;
GRANT SELECT ON public.reservation_rooms TO authenticated;

REVOKE ALL ON public.reservation_history FROM authenticated;
GRANT SELECT ON public.reservation_history TO authenticated;

-- Trigger & internal helper functions: not directly callable by clients
REVOKE ALL ON FUNCTION public.guard_hotel_settings_stay_policy() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_room_allocation_res_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_guests_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_guests_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_guest_identities_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_guest_identities_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_reservations_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_reservations_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_reservation_rooms_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_reservation_rooms_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_reservation_history_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_guest_identity_changes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.generate_reservation_code() FROM PUBLIC, anon, authenticated;

-- Public RPCs: authenticated only
REVOKE ALL ON FUNCTION public.create_reservation(uuid, uuid, text, timestamptz, integer, jsonb, text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_reservation(uuid, uuid, text, timestamptz, integer, jsonb, text, text, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_reservation(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_reservation(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.mark_reservation_no_show(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_reservation_no_show(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.list_available_rooms(uuid, timestamptz, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_available_rooms(uuid, timestamptz, integer) TO authenticated;

COMMIT;
