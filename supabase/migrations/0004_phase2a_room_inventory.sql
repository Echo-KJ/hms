-- Phase 2a: Room inventory (room types, rooms, cleaning status history, room allocations)
-- Do not edit 0001, 0002, or 0003 migrations.

BEGIN;

-- ------------------------------------------------------------
-- 0. EXTENSIONS
-- ------------------------------------------------------------

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

-- ------------------------------------------------------------
-- 1. IMMUTABLE CHECK HELPER & ROLE HELPER
-- ------------------------------------------------------------

-- PostgreSQL CHECK constraints cannot contain subqueries, so amenities validation lives in an IMMUTABLE helper.
CREATE OR REPLACE FUNCTION public.is_valid_amenities(_val jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN _val IS NULL OR jsonb_typeof(_val) <> 'array' THEN false
    WHEN jsonb_array_length(_val) > 30 THEN false
    ELSE NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(_val) = 'array' THEN _val ELSE '[]'::jsonb END
      ) AS elem
      WHERE jsonb_typeof(elem) <> 'string'
         OR char_length(btrim(elem #>> '{}')) = 0
         OR char_length(elem #>> '{}') > 40
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.get_property_access_role(_org_id uuid, _property_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.role
  FROM public.staff_memberships AS m
  WHERE m.org_id = _org_id
    AND m.user_id = auth.uid()
    AND m.is_active = true
    AND (
      (m.property_id IS NULL AND m.role IN ('owner', 'org_admin'))
      OR m.property_id = _property_id
    )
  ORDER BY CASE m.role
    WHEN 'owner' THEN 1
    WHEN 'org_admin' THEN 2
    WHEN 'property_manager' THEN 3
    WHEN 'front_desk' THEN 4
    WHEN 'housekeeping' THEN 5
    WHEN 'accounting' THEN 6
    ELSE 99
  END
  LIMIT 1;
$$;

-- ------------------------------------------------------------
-- 2. TABLES
-- ------------------------------------------------------------

-- 2a. room_types
CREATE TABLE public.room_types (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL,
  property_id            uuid NOT NULL,
  code                   text NOT NULL,
  name                   text NOT NULL,
  description            text,
  base_occupancy         smallint NOT NULL DEFAULT 2,
  max_occupancy          smallint NOT NULL DEFAULT 3,
  max_adults             smallint NOT NULL DEFAULT 2,
  max_children           smallint NOT NULL DEFAULT 1,
  base_rate_paise        integer NOT NULL,
  extra_adult_rate_paise integer NOT NULL DEFAULT 0,
  extra_child_rate_paise integer NOT NULL DEFAULT 0,
  amenities              jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active              boolean NOT NULL DEFAULT true,
  updated_by             uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_room_types_org_prop_id UNIQUE (org_id, property_id, id),
  CONSTRAINT uq_room_types_property_code UNIQUE (org_id, property_id, code),
  CONSTRAINT fk_room_types_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,

  CONSTRAINT chk_room_types_code_format CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
  CONSTRAINT chk_room_types_name_len CHECK (char_length(btrim(name)) > 0 AND char_length(name) <= 80),
  CONSTRAINT chk_room_types_description_len CHECK (description IS NULL OR char_length(description) <= 500),
  CONSTRAINT chk_room_types_base_occupancy CHECK (base_occupancy BETWEEN 1 AND 20),
  CONSTRAINT chk_room_types_max_occupancy CHECK (max_occupancy BETWEEN 1 AND 20 AND max_occupancy >= base_occupancy),
  CONSTRAINT chk_room_types_max_adults CHECK (max_adults BETWEEN 1 AND 20 AND max_adults <= max_occupancy),
  CONSTRAINT chk_room_types_max_children CHECK (max_children BETWEEN 0 AND 20 AND max_children <= max_occupancy),
  CONSTRAINT chk_room_types_base_rate CHECK (base_rate_paise >= 0 AND base_rate_paise <= 100000000),
  CONSTRAINT chk_room_types_extra_adult_rate CHECK (extra_adult_rate_paise >= 0 AND extra_adult_rate_paise <= 100000000),
  CONSTRAINT chk_room_types_extra_child_rate CHECK (extra_child_rate_paise >= 0 AND extra_child_rate_paise <= 100000000),
  CONSTRAINT chk_room_types_amenities CHECK (public.is_valid_amenities(amenities))
);

CREATE INDEX idx_room_types_org_prop_active ON public.room_types (org_id, property_id, is_active);

-- 2b. rooms
CREATE TABLE public.rooms (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL,
  property_id  uuid NOT NULL,
  room_type_id uuid NOT NULL,
  room_number  text NOT NULL,
  floor        text,
  wing         text,
  notes        text,
  status       text NOT NULL DEFAULT 'dirty',
  is_active    boolean NOT NULL DEFAULT true,
  updated_by   uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_rooms_org_prop_id UNIQUE (org_id, property_id, id),
  CONSTRAINT fk_rooms_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_rooms_room_type FOREIGN KEY (org_id, property_id, room_type_id)
    REFERENCES public.room_types(org_id, property_id, id) ON DELETE RESTRICT,

  CONSTRAINT chk_rooms_number_format CHECK (room_number ~ '^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,19}$'),
  CONSTRAINT chk_rooms_floor_format CHECK (floor IS NULL OR floor ~ '^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,19}$'),
  CONSTRAINT chk_rooms_wing_format CHECK (wing IS NULL OR wing ~ '^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,39}$'),
  CONSTRAINT chk_rooms_notes_len CHECK (notes IS NULL OR char_length(notes) <= 500),
  CONSTRAINT chk_rooms_status CHECK (status IN ('available', 'dirty', 'cleaning', 'cleaned', 'inspected'))
);

-- Retired room numbers (is_active = false) remain reserved and cannot be reused; reactivate the retired room instead.
CREATE UNIQUE INDEX uq_rooms_property_number
  ON public.rooms (org_id, property_id, lower(btrim(room_number)));
CREATE INDEX idx_rooms_org_prop_status ON public.rooms (org_id, property_id, status) WHERE is_active = true;
CREATE INDEX idx_rooms_room_type ON public.rooms (org_id, property_id, room_type_id);

-- 2c. room_status_logs (append-only cleaning history)
CREATE TABLE public.room_status_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL,
  property_id uuid NOT NULL,
  room_id     uuid NOT NULL,
  from_status text,
  to_status   text NOT NULL,
  changed_by  uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT fk_room_status_logs_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_room_status_logs_room FOREIGN KEY (org_id, property_id, room_id)
    REFERENCES public.rooms(org_id, property_id, id) ON DELETE RESTRICT,

  CONSTRAINT chk_room_status_logs_from CHECK (
    from_status IS NULL OR from_status IN ('available', 'dirty', 'cleaning', 'cleaned', 'inspected')
  ),
  CONSTRAINT chk_room_status_logs_to CHECK (
    to_status IN ('available', 'dirty', 'cleaning', 'cleaned', 'inspected')
  ),
  CONSTRAINT chk_room_status_logs_note_len CHECK (note IS NULL OR char_length(note) <= 300)
);

CREATE INDEX idx_room_status_logs_room_created
  ON public.room_status_logs (org_id, property_id, room_id, created_at DESC, id DESC);

-- 2d. room_allocations (unified slot table: 'block' in 2a; 'stay' + reservation_id added in 2b)
CREATE TABLE public.room_allocations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL,
  property_id  uuid NOT NULL,
  room_id      uuid NOT NULL,
  kind         text NOT NULL,
  block_type   text,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  reason       text,
  status       text NOT NULL DEFAULT 'active',
  created_by   uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  released_by  uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  released_at  timestamptz,
  release_note text,
  updated_by   uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT fk_room_allocations_property FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_room_allocations_room FOREIGN KEY (org_id, property_id, room_id)
    REFERENCES public.rooms(org_id, property_id, id) ON DELETE RESTRICT,

  CONSTRAINT chk_room_allocations_kind CHECK (kind IN ('block')),
  CONSTRAINT chk_room_allocations_block_type CHECK (
    block_type IS NULL OR block_type IN ('out_of_service', 'out_of_order')
  ),
  CONSTRAINT chk_room_allocations_window CHECK (ends_at > starts_at),
  CONSTRAINT chk_room_allocations_reason CHECK (
    reason IS NULL OR (char_length(btrim(reason)) > 0 AND char_length(reason) <= 300)
  ),
  CONSTRAINT chk_room_allocations_status CHECK (status IN ('active', 'released', 'cancelled')),
  CONSTRAINT chk_room_allocations_release_note CHECK (
    release_note IS NULL OR (char_length(btrim(release_note)) > 0 AND char_length(release_note) <= 300)
  ),
  CONSTRAINT chk_room_allocations_kind_fields CHECK (
    kind = 'block' AND block_type IS NOT NULL AND reason IS NOT NULL
  ),
  CONSTRAINT excl_room_allocations_active EXCLUDE USING gist (
    room_id extensions.gist_uuid_ops WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (status = 'active')
);

CREATE INDEX idx_room_allocations_prop_active_window
  ON public.room_allocations (org_id, property_id, starts_at, ends_at)
  WHERE status = 'active';

-- ------------------------------------------------------------
-- 3. TRIGGERS (updated_at, immutability, domain guards, status log, audit)
-- ------------------------------------------------------------

CREATE TRIGGER trg_room_types_updated_at
  BEFORE UPDATE ON public.room_types
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_rooms_updated_at
  BEFORE UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_room_allocations_updated_at
  BEFORE UPDATE ON public.room_allocations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 3a. room_types insert & update guards
CREATE OR REPLACE FUNCTION public.guard_room_types_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.created_at := now();
  NEW.updated_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_room_types_insert
  BEFORE INSERT ON public.room_types
  FOR EACH ROW EXECUTE FUNCTION public.guard_room_types_insert();

CREATE OR REPLACE FUNCTION public.guard_room_types_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'org_id is immutable on room_types' USING ERRCODE = '42501';
  END IF;
  IF NEW.property_id IS DISTINCT FROM OLD.property_id THEN
    RAISE EXCEPTION 'property_id is immutable on room_types' USING ERRCODE = '42501';
  END IF;
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'code is immutable on room_types' USING ERRCODE = '42501';
  END IF;

  IF OLD.is_active = true AND NEW.is_active = false THEN
    IF EXISTS (
      SELECT 1
      FROM public.rooms AS r
      WHERE r.org_id = OLD.org_id
        AND r.property_id = OLD.property_id
        AND r.room_type_id = OLD.id
        AND r.is_active = true
    ) THEN
      RAISE EXCEPTION 'Cannot deactivate a room type while active rooms reference it' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_room_types_update
  BEFORE UPDATE ON public.room_types
  FOR EACH ROW EXECUTE FUNCTION public.guard_room_types_update();

-- 3b. rooms insert & update guards
CREATE OR REPLACE FUNCTION public.guard_rooms_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _prop_active boolean;
  _rt_active   boolean;
BEGIN
  NEW.created_at := now();
  NEW.updated_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;

  IF NEW.status NOT IN ('dirty', 'available') THEN
    RAISE EXCEPTION 'Initial room status must be dirty or available' USING ERRCODE = 'P0001';
  END IF;

  SELECT p.is_active
  INTO _prop_active
  FROM public.properties AS p
  WHERE p.org_id = NEW.org_id
    AND p.id = NEW.property_id
  FOR SHARE;

  IF NOT FOUND OR NOT _prop_active THEN
    RAISE EXCEPTION 'Cannot create rooms for an inactive property' USING ERRCODE = 'P0001';
  END IF;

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

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_rooms_insert
  BEFORE INSERT ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.guard_rooms_insert();

CREATE OR REPLACE FUNCTION public.guard_rooms_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _role      text;
  _rt_active boolean;
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'org_id is immutable on rooms' USING ERRCODE = '42501';
  END IF;
  IF NEW.property_id IS DISTINCT FROM OLD.property_id THEN
    RAISE EXCEPTION 'property_id is immutable on rooms' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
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

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_rooms_update
  BEFORE UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.guard_rooms_update();

-- 3c. Append-only room_status_logs writer & immutability guard
CREATE OR REPLACE FUNCTION public.log_room_status_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _note text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NULL;
  END IF;

  _note := NULLIF(btrim(COALESCE(current_setting('hms.status_note', true), '')), '');

  INSERT INTO public.room_status_logs (
    org_id,
    property_id,
    room_id,
    from_status,
    to_status,
    changed_by,
    note
  )
  VALUES (
    NEW.org_id,
    NEW.property_id,
    NEW.id,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.status END,
    NEW.status,
    auth.uid(),
    _note
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_rooms_log_status
  AFTER INSERT OR UPDATE OF status ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.log_room_status_change();

CREATE OR REPLACE FUNCTION public.prevent_room_status_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'room_status_logs is append-only and cannot be modified or deleted' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_room_status_logs_immutable
  BEFORE UPDATE OR DELETE ON public.room_status_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_room_status_log_mutation();

-- 3d. room_allocations insert & update guards
CREATE OR REPLACE FUNCTION public.guard_room_allocations_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _room_active boolean;
  _prop_active boolean;
BEGIN
  NEW.created_at := now();
  NEW.updated_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := auth.uid();
    NEW.updated_by := auth.uid();
  END IF;

  IF NEW.status <> 'active' THEN
    RAISE EXCEPTION 'New room allocations must start with active status' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.starts_at < now() - interval '1 day' THEN
    RAISE EXCEPTION 'Allocation start time cannot be more than 1 day in the past' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.ends_at > NEW.starts_at + interval '366 days' THEN
    RAISE EXCEPTION 'Allocation duration cannot exceed 366 days' USING ERRCODE = 'P0001';
  END IF;

  NEW.released_by := NULL;
  NEW.released_at := NULL;
  NEW.release_note := NULL;

  SELECT p.is_active
  INTO _prop_active
  FROM public.properties AS p
  WHERE p.org_id = NEW.org_id
    AND p.id = NEW.property_id
  FOR SHARE;

  IF NOT FOUND OR NOT _prop_active THEN
    RAISE EXCEPTION 'Cannot create allocations for an inactive property' USING ERRCODE = 'P0001';
  END IF;

  SELECT r.is_active
  INTO _room_active
  FROM public.rooms AS r
  WHERE r.org_id = NEW.org_id
    AND r.property_id = NEW.property_id
    AND r.id = NEW.room_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room does not belong to this property' USING ERRCODE = '23503';
  END IF;

  IF NOT _room_active THEN
    RAISE EXCEPTION 'Cannot allocate or block an inactive room' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_room_allocations_insert
  BEFORE INSERT ON public.room_allocations
  FOR EACH ROW EXECUTE FUNCTION public.guard_room_allocations_insert();

CREATE OR REPLACE FUNCTION public.guard_room_allocations_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.room_id IS DISTINCT FROM OLD.room_id
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.block_type IS DISTINCT FROM OLD.block_type
     OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
     OR NEW.ends_at IS DISTINCT FROM OLD.ends_at
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Allocation identity and window fields are immutable' USING ERRCODE = '42501';
  END IF;

  IF OLD.status <> 'active' THEN
    RAISE EXCEPTION 'Only active allocations can be released or cancelled' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status NOT IN ('released', 'cancelled') THEN
    RAISE EXCEPTION 'Active allocations can only transition to released or cancelled' USING ERRCODE = 'P0001';
  END IF;

  NEW.released_at := now();
  IF auth.uid() IS NOT NULL THEN
    NEW.released_by := auth.uid();
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_room_allocations_update
  BEFORE UPDATE ON public.room_allocations
  FOR EACH ROW EXECUTE FUNCTION public.guard_room_allocations_update();

-- 3e. Automatic audit triggers (reuses 0001 public.audit_table_changes)
CREATE TRIGGER trg_audit_room_types
  AFTER INSERT OR UPDATE OR DELETE ON public.room_types
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

CREATE TRIGGER trg_audit_rooms
  AFTER INSERT OR UPDATE OR DELETE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

CREATE TRIGGER trg_audit_room_allocations
  AFTER INSERT OR UPDATE OR DELETE ON public.room_allocations
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

-- ------------------------------------------------------------
-- 4. ROW LEVEL SECURITY POLICIES
-- ------------------------------------------------------------

ALTER TABLE public.room_types       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_status_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_allocations ENABLE ROW LEVEL SECURITY;

-- room_types
CREATE POLICY room_types_select ON public.room_types
  FOR SELECT USING (public.has_property_access(org_id, property_id));

CREATE POLICY room_types_insert ON public.room_types
  FOR INSERT WITH CHECK (public.is_property_manager(org_id, property_id));

CREATE POLICY room_types_update ON public.room_types
  FOR UPDATE USING (public.is_property_manager(org_id, property_id))
  WITH CHECK (public.is_property_manager(org_id, property_id));

-- rooms
CREATE POLICY rooms_select ON public.rooms
  FOR SELECT USING (public.has_property_access(org_id, property_id));

CREATE POLICY rooms_insert ON public.rooms
  FOR INSERT WITH CHECK (public.is_property_manager(org_id, property_id));

CREATE POLICY rooms_update ON public.rooms
  FOR UPDATE USING (public.is_property_manager(org_id, property_id))
  WITH CHECK (public.is_property_manager(org_id, property_id));

-- room_status_logs (read via RLS; writes ONLY via trg_rooms_log_status)
CREATE POLICY room_status_logs_select ON public.room_status_logs
  FOR SELECT USING (public.has_property_access(org_id, property_id));

-- room_allocations
CREATE POLICY room_allocations_select ON public.room_allocations
  FOR SELECT USING (public.has_property_access(org_id, property_id));

CREATE POLICY room_allocations_insert ON public.room_allocations
  FOR INSERT WITH CHECK (
    public.is_property_manager(org_id, property_id)
    AND kind = 'block'
    AND status = 'active'
  );

CREATE POLICY room_allocations_update ON public.room_allocations
  FOR UPDATE USING (public.is_property_manager(org_id, property_id))
  WITH CHECK (public.is_property_manager(org_id, property_id));

-- ------------------------------------------------------------
-- 5. SECURITY DEFINER RPCS (transition_room_status, bulk_create_rooms)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.transition_room_status(
  _room_id         uuid,
  _expected_status text,
  _to_status       text,
  _note            text DEFAULT NULL
)
RETURNS public.rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id uuid := auth.uid();
  _room    public.rooms%ROWTYPE;
  _role    text;
  _updated public.rooms%ROWTYPE;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF _note IS NOT NULL AND char_length(_note) > 300 THEN
    RAISE EXCEPTION 'Status note must be 300 characters or fewer' USING ERRCODE = '22023';
  END IF;

  IF _expected_status IS NULL OR _expected_status NOT IN ('available', 'dirty', 'cleaning', 'cleaned', 'inspected') THEN
    RAISE EXCEPTION 'Invalid expected room status' USING ERRCODE = '22023';
  END IF;

  IF _to_status IS NULL OR _to_status NOT IN ('available', 'dirty', 'cleaning', 'cleaned', 'inspected') THEN
    RAISE EXCEPTION 'Invalid target room status' USING ERRCODE = '22023';
  END IF;

  SELECT r.*
  INTO _room
  FROM public.rooms AS r
  WHERE r.id = _room_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied or room not found' USING ERRCODE = '42501';
  END IF;

  _role := public.get_property_access_role(_room.org_id, _room.property_id);
  IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'housekeeping') THEN
    RAISE EXCEPTION 'Access denied or room not found' USING ERRCODE = '42501';
  END IF;

  IF NOT _room.is_active THEN
    RAISE EXCEPTION 'Cannot change status of an inactive room' USING ERRCODE = 'P0001';
  END IF;

  IF _room.status IS DISTINCT FROM _expected_status THEN
    RAISE EXCEPTION 'Room status changed concurrently: expected %, current status is %',
      _expected_status, _room.status
      USING ERRCODE = 'P0001';
  END IF;

  IF _to_status = _expected_status THEN
    RAISE EXCEPTION 'Room is already in status %', _to_status USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('hms.status_note', COALESCE(_note, ''), true);

  UPDATE public.rooms AS r
  SET status = _to_status
  WHERE r.id = _room.id
  RETURNING r.* INTO _updated;

  PERFORM set_config('hms.status_note', '', true);

  RETURN _updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.bulk_create_rooms(
  _property_id    uuid,
  _room_type_id   uuid,
  _floor          text DEFAULT NULL,
  _prefix         text DEFAULT NULL,
  _start_number   integer DEFAULT 1,
  _end_number     integer DEFAULT 1,
  _pad_width      smallint DEFAULT 0,
  _wing           text DEFAULT NULL,
  _initial_status text DEFAULT 'dirty'
)
RETURNS SETOF public.rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id     uuid := auth.uid();
  _org_id      uuid;
  _prop_active boolean;
  _rt_active   boolean;
  _clean_floor text;
  _clean_wing  text;
  _clean_pref  text;
  _status      text;
  _count       integer;
  _conflicts   text;
  _bad_numbers text;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT p.org_id, p.is_active
  INTO _org_id, _prop_active
  FROM public.properties AS p
  WHERE p.id = _property_id;

  IF NOT FOUND OR NOT public.is_property_manager(_org_id, _property_id) THEN
    RAISE EXCEPTION 'Only owner, org_admin, or property_manager may bulk create rooms'
      USING ERRCODE = '42501';
  END IF;

  IF NOT _prop_active THEN
    RAISE EXCEPTION 'Cannot create rooms for an inactive property' USING ERRCODE = 'P0001';
  END IF;

  _status := COALESCE(_initial_status, 'dirty');
  IF _status NOT IN ('dirty', 'available') THEN
    RAISE EXCEPTION 'Initial status must be dirty or available' USING ERRCODE = '22023';
  END IF;

  IF _start_number IS NULL OR _end_number IS NULL OR _start_number < 0 OR _end_number < _start_number THEN
    RAISE EXCEPTION 'Invalid room number range' USING ERRCODE = '22023';
  END IF;

  _count := (_end_number - _start_number) + 1;
  IF _count < 1 OR _count > 100 THEN
    RAISE EXCEPTION 'Bulk create accepts between 1 and 100 rooms at a time' USING ERRCODE = '22023';
  END IF;

  IF _pad_width IS NULL OR _pad_width < 0 OR _pad_width > 5 THEN
    RAISE EXCEPTION 'Zero-padding width must be between 0 and 5' USING ERRCODE = '22023';
  END IF;

  _clean_floor := NULLIF(_floor, '');
  IF _clean_floor IS NOT NULL AND _clean_floor !~ '^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,19}$' THEN
    RAISE EXCEPTION 'Invalid floor format' USING ERRCODE = '23514';
  END IF;

  _clean_wing := NULLIF(_wing, '');
  IF _clean_wing IS NOT NULL AND _clean_wing !~ '^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,39}$' THEN
    RAISE EXCEPTION 'Invalid wing format' USING ERRCODE = '23514';
  END IF;

  _clean_pref := NULLIF(_prefix, '');
  IF _clean_pref IS NOT NULL AND _clean_pref !~ '^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,19}$' THEN
    RAISE EXCEPTION 'Invalid prefix format' USING ERRCODE = '23514';
  END IF;

  SELECT rt.is_active
  INTO _rt_active
  FROM public.room_types AS rt
  WHERE rt.org_id = _org_id
    AND rt.property_id = _property_id
    AND rt.id = _room_type_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room type does not belong to this property' USING ERRCODE = '23503';
  END IF;

  IF NOT _rt_active THEN
    RAISE EXCEPTION 'Cannot assign rooms to an inactive room type' USING ERRCODE = 'P0001';
  END IF;

  -- Validate every generated room_number against the table regex
  SELECT string_agg(gen_num, ', ')
  INTO _bad_numbers
  FROM (
    SELECT
      COALESCE(_clean_pref, '') ||
      CASE WHEN _pad_width > 0 THEN lpad(n::text, _pad_width, '0') ELSE n::text END AS gen_num
    FROM generate_series(_start_number, _end_number) AS n
  ) AS candidates
  WHERE gen_num !~ '^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,19}$';

  IF _bad_numbers IS NOT NULL THEN
    RAISE EXCEPTION 'Generated room numbers exceed 20 chars or have invalid characters: %', _bad_numbers
      USING ERRCODE = '23514';
  END IF;

  -- Check pre-existing collisions cleanly in one pass
  SELECT string_agg(r.room_number, ', ' ORDER BY r.room_number)
  INTO _conflicts
  FROM public.rooms AS r
  JOIN (
    SELECT
      COALESCE(_clean_pref, '') ||
      CASE WHEN _pad_width > 0 THEN lpad(n::text, _pad_width, '0') ELSE n::text END AS gen_num
    FROM generate_series(_start_number, _end_number) AS n
  ) AS candidates
    ON lower(btrim(r.room_number)) = lower(btrim(candidates.gen_num))
  WHERE r.org_id = _org_id
    AND r.property_id = _property_id;

  IF _conflicts IS NOT NULL THEN
    RAISE EXCEPTION 'Rooms already exist: %', _conflicts USING ERRCODE = '23505';
  END IF;

  BEGIN
    RETURN QUERY
    INSERT INTO public.rooms (
      org_id,
      property_id,
      room_type_id,
      room_number,
      floor,
      wing,
      status
    )
    SELECT
      _org_id,
      _property_id,
      _room_type_id,
      COALESCE(_clean_pref, '') ||
        CASE WHEN _pad_width > 0 THEN lpad(n::text, _pad_width, '0') ELSE n::text END,
      _clean_floor,
      _clean_wing,
      _status
    FROM generate_series(_start_number, _end_number) AS n
    RETURNING *;
  EXCEPTION
    WHEN unique_violation THEN
      RAISE EXCEPTION 'One or more room numbers in this range were just created concurrently. Please refresh and retry.'
        USING ERRCODE = '23505';
  END;
END;
$$;

-- ------------------------------------------------------------
-- 6. TABLE, COLUMN & FUNCTION PERMISSIONS
-- ------------------------------------------------------------

REVOKE ALL ON public.room_types       FROM PUBLIC, anon;
REVOKE ALL ON public.rooms            FROM PUBLIC, anon;
REVOKE ALL ON public.room_status_logs FROM PUBLIC, anon;
REVOKE ALL ON public.room_allocations FROM PUBLIC, anon;

REVOKE ALL ON public.room_types FROM authenticated;
GRANT SELECT ON public.room_types TO authenticated;
GRANT INSERT (
  org_id,
  property_id,
  code,
  name,
  description,
  base_occupancy,
  max_occupancy,
  max_adults,
  max_children,
  base_rate_paise,
  extra_adult_rate_paise,
  extra_child_rate_paise,
  amenities
) ON public.room_types TO authenticated;
GRANT UPDATE (
  name,
  description,
  base_occupancy,
  max_occupancy,
  max_adults,
  max_children,
  base_rate_paise,
  extra_adult_rate_paise,
  extra_child_rate_paise,
  amenities,
  is_active
) ON public.room_types TO authenticated;

REVOKE ALL ON public.rooms FROM authenticated;
GRANT SELECT ON public.rooms TO authenticated;
GRANT INSERT (
  org_id,
  property_id,
  room_type_id,
  room_number,
  floor,
  wing,
  notes,
  status
) ON public.rooms TO authenticated;
GRANT UPDATE (
  room_type_id,
  room_number,
  floor,
  wing,
  notes,
  is_active
) ON public.rooms TO authenticated;

REVOKE ALL ON public.room_status_logs FROM authenticated;
GRANT SELECT ON public.room_status_logs TO authenticated;

REVOKE ALL ON public.room_allocations FROM authenticated;
GRANT SELECT ON public.room_allocations TO authenticated;
GRANT INSERT (
  org_id,
  property_id,
  room_id,
  kind,
  block_type,
  starts_at,
  ends_at,
  reason,
  status
) ON public.room_allocations TO authenticated;
GRANT UPDATE (status, release_note) ON public.room_allocations TO authenticated;

-- Trigger functions: not directly callable by clients
REVOKE ALL ON FUNCTION public.guard_room_types_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_room_types_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_rooms_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_rooms_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.log_room_status_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_room_status_log_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_room_allocations_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_room_allocations_update() FROM PUBLIC, anon, authenticated;

-- Pure CHECK helper, RLS helper & RPCs: authenticated only
REVOKE ALL ON FUNCTION public.is_valid_amenities(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_valid_amenities(jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.get_property_access_role(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_property_access_role(uuid, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.transition_room_status(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transition_room_status(uuid, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.bulk_create_rooms(uuid, uuid, text, text, integer, integer, smallint, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_create_rooms(uuid, uuid, text, text, integer, integer, smallint, text, text)
  TO authenticated;

COMMIT;
