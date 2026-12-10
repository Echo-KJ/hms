-- ============================================================
-- PHASE 1: FOUNDATION SCHEMA, TRIGGERS, RLS & RPCS
-- ============================================================

-- ------------------------------------------------------------
-- 1. TABLES (org_id on every tenant table, RESTRICT on history/core)
-- ------------------------------------------------------------

CREATE TABLE public.organizations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (char_length(trim(name)) > 0),
  slug       text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.profiles (
  id         uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE RESTRICT,
  -- UI preference hint only; NEVER used for authorization or RLS.
  -- Access is always verified against staff_memberships.
  org_id     uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  email      text NOT NULL UNIQUE,
  full_name  text,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.properties (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  name          text NOT NULL CHECK (char_length(trim(name)) > 0),
  code          text NOT NULL CHECK (char_length(trim(code)) > 0),
  timezone      text NOT NULL CHECK (char_length(trim(timezone)) > 0),
  currency_code char(3) NOT NULL DEFAULT 'INR' CHECK (currency_code ~ '^[A-Z]{3}$'),
  address_line1 text,
  city          text,
  state         text,
  postal_code   text,
  country_code  char(2),
  phone         text,
  email         text,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  UNIQUE (org_id, code),
  UNIQUE (org_id, id) -- Target for composite tenant-safe FKs
);

CREATE TABLE public.staff_memberships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  property_id uuid,
  user_id     uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  role        text NOT NULL CHECK (
    role IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'housekeeping', 'accounting')
  ),
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,

  CHECK (
    (property_id IS NULL AND role IN ('owner', 'org_admin')) OR
    (property_id IS NOT NULL AND role NOT IN ('owner', 'org_admin'))
  )
);

CREATE TABLE public.staff_invitations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  property_id uuid,
  email       text NOT NULL CHECK (char_length(trim(email)) > 0),
  role        text NOT NULL CHECK (
    role IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'housekeeping', 'accounting')
  ),
  token_hash  text NOT NULL UNIQUE,
  invited_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT,

  CHECK (
    (property_id IS NULL AND role IN ('owner', 'org_admin')) OR
    (property_id IS NOT NULL AND role NOT IN ('owner', 'org_admin'))
  )
);

CREATE TABLE public.hotel_settings (
  property_id               uuid PRIMARY KEY,
  org_id                    uuid NOT NULL,
  legal_name                text,
  gstin                     text,
  check_in_time             time,
  check_out_time            time,
  cancellation_cutoff_hours integer CHECK (cancellation_cutoff_hours IS NULL OR cancellation_cutoff_hours >= 0),
  invoice_prefix            text,
  receipt_prefix            text,
  date_format               text NOT NULL DEFAULT 'DD/MM/YYYY',
  extra_settings            jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by                uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at                timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.audit_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  property_id   uuid,
  actor_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  action        text NOT NULL CHECK (char_length(trim(action)) > 0),
  entity_type   text NOT NULL CHECK (char_length(trim(entity_type)) > 0),
  entity_id     uuid,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),

  -- Composite FK: NULL property_id allowed (org-level event); non-null must belong to org_id
  FOREIGN KEY (org_id, property_id)
    REFERENCES public.properties(org_id, id) ON DELETE RESTRICT
);

-- ------------------------------------------------------------
-- 2. INDEXES
-- ------------------------------------------------------------

CREATE INDEX idx_profiles_org_id
  ON public.profiles (org_id);

CREATE INDEX idx_properties_org_id
  ON public.properties (org_id);

CREATE UNIQUE INDEX uq_staff_org_wide
  ON public.staff_memberships (org_id, user_id)
  WHERE property_id IS NULL;

CREATE UNIQUE INDEX uq_staff_property
  ON public.staff_memberships (property_id, user_id)
  WHERE property_id IS NOT NULL;

CREATE INDEX idx_staff_memberships_user_active
  ON public.staff_memberships (user_id, org_id)
  WHERE is_active = true;

CREATE INDEX idx_staff_memberships_org_prop
  ON public.staff_memberships (org_id, property_id);

CREATE INDEX idx_staff_invitations_org_email
  ON public.staff_invitations (org_id, lower(email))
  WHERE accepted_at IS NULL;

CREATE INDEX idx_hotel_settings_org_id
  ON public.hotel_settings (org_id);

CREATE INDEX idx_audit_logs_org_created
  ON public.audit_logs (org_id, created_at DESC);

CREATE INDEX idx_audit_logs_prop_created
  ON public.audit_logs (property_id, created_at DESC)
  WHERE property_id IS NOT NULL;

CREATE INDEX idx_audit_logs_actor
  ON public.audit_logs (actor_user_id, created_at DESC);

-- ------------------------------------------------------------
-- 3. UTILITY, INTEGRITY & AUDIT TRIGGERS
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_organizations_updated_at
  BEFORE UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_properties_updated_at
  BEFORE UPDATE ON public.properties
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_staff_memberships_updated_at
  BEFORE UPDATE ON public.staff_memberships
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_hotel_settings_updated_at
  BEFORE UPDATE ON public.hotel_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Prevent moving rows across organizations
CREATE OR REPLACE FUNCTION public.prevent_org_id_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'org_id is immutable on %', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_properties_immutable_org_id
  BEFORE UPDATE ON public.properties
  FOR EACH ROW EXECUTE FUNCTION public.prevent_org_id_change();

CREATE TRIGGER trg_staff_memberships_immutable_org_id
  BEFORE UPDATE ON public.staff_memberships
  FOR EACH ROW EXECUTE FUNCTION public.prevent_org_id_change();

-- Create profile row automatically when an auth.users row is created
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, avatar_url)
  VALUES (
    NEW.id,
    NEW.email,
    NULLIF(trim(COALESCE(NEW.raw_user_meta_data ->> 'full_name', '')), ''),
    NULLIF(trim(COALESCE(NEW.raw_user_meta_data ->> 'avatar_url', '')), '')
  )
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Guard: prevent removal, deactivation, or demotion of the last active owner
CREATE OR REPLACE FUNCTION public.guard_last_active_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _other_owner_count integer;
BEGIN
  IF OLD.role = 'owner' AND OLD.is_active = true THEN
    IF TG_OP = 'DELETE'
       OR NEW.is_active = false
       OR NEW.role <> 'owner'
       OR NEW.org_id <> OLD.org_id
    THEN
      -- Serialize concurrent owner edits within the same organization
      PERFORM 1 FROM public.organizations AS o WHERE o.id = OLD.org_id FOR UPDATE;

      SELECT count(*)
      INTO _other_owner_count
      FROM public.staff_memberships AS m
      WHERE m.org_id = OLD.org_id
        AND m.property_id IS NULL
        AND m.role = 'owner'
        AND m.is_active = true
        AND m.id <> OLD.id;

      IF _other_owner_count = 0 THEN
        RAISE EXCEPTION 'Cannot remove, deactivate, or demote the last active owner';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_last_active_owner
  BEFORE UPDATE OR DELETE ON public.staff_memberships
  FOR EACH ROW EXECUTE FUNCTION public.guard_last_active_owner();

-- Guard: audit_logs is strictly append-only
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is immutable; % is not permitted', TG_OP;
END;
$$;

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- Automatic DB audit trigger for properties, staff_memberships, hotel_settings, staff_invitations
CREATE OR REPLACE FUNCTION public.audit_table_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _row         jsonb;
  _org_id      uuid;
  _property_id uuid;
  _entity_id   uuid;
  _action      text;
  _metadata    jsonb;
BEGIN
  _row := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  _org_id := (_row ->> 'org_id')::uuid;

  IF TG_TABLE_NAME = 'properties' THEN
    _property_id := (_row ->> 'id')::uuid;
    _entity_id := (_row ->> 'id')::uuid;
  ELSIF TG_TABLE_NAME = 'hotel_settings' THEN
    _property_id := (_row ->> 'property_id')::uuid;
    _entity_id := (_row ->> 'property_id')::uuid;
  ELSE
    _property_id := (_row ->> 'property_id')::uuid;
    _entity_id := (_row ->> 'id')::uuid;
  END IF;

  IF TG_OP = 'INSERT' THEN
    _action := TG_TABLE_NAME || '.created';
    _metadata := jsonb_build_object('after', to_jsonb(NEW) - 'token_hash');
  ELSIF TG_OP = 'UPDATE' THEN
    _action := TG_TABLE_NAME || '.updated';
    _metadata := jsonb_build_object(
      'before', to_jsonb(OLD) - 'token_hash',
      'after', to_jsonb(NEW) - 'token_hash'
    );
  ELSE
    _action := TG_TABLE_NAME || '.deleted';
    _metadata := jsonb_build_object('before', to_jsonb(OLD) - 'token_hash');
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
    _org_id,
    _property_id,
    auth.uid(),
    _action,
    TG_TABLE_NAME,
    _entity_id,
    _metadata
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_properties
  AFTER INSERT OR UPDATE OR DELETE ON public.properties
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

CREATE TRIGGER trg_audit_staff_memberships
  AFTER INSERT OR UPDATE OR DELETE ON public.staff_memberships
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

CREATE TRIGGER trg_audit_hotel_settings
  AFTER INSERT OR UPDATE OR DELETE ON public.hotel_settings
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

CREATE TRIGGER trg_audit_staff_invitations
  AFTER INSERT OR UPDATE OR DELETE ON public.staff_invitations
  FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();

-- ------------------------------------------------------------
-- 4. RLS HELPER FUNCTIONS (staff_memberships only; never profiles.org_id)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_org_member(_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.staff_memberships AS m
    WHERE m.org_id = _org_id
      AND m.user_id = auth.uid()
      AND m.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_org_owner(_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.staff_memberships AS m
    WHERE m.org_id = _org_id
      AND m.user_id = auth.uid()
      AND m.property_id IS NULL
      AND m.role = 'owner'
      AND m.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_org_admin(_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.staff_memberships AS m
    WHERE m.org_id = _org_id
      AND m.user_id = auth.uid()
      AND m.property_id IS NULL
      AND m.role IN ('owner', 'org_admin')
      AND m.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.has_property_access(_org_id uuid, _property_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.staff_memberships AS m
    WHERE m.org_id = _org_id
      AND m.user_id = auth.uid()
      AND m.is_active = true
      AND (
        (m.property_id IS NULL AND m.role IN ('owner', 'org_admin'))
        OR m.property_id = _property_id
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_property_manager(_org_id uuid, _property_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.staff_memberships AS m
    WHERE m.org_id = _org_id
      AND m.user_id = auth.uid()
      AND m.is_active = true
      AND (
        (m.property_id IS NULL AND m.role IN ('owner', 'org_admin'))
        OR (m.property_id = _property_id AND m.role = 'property_manager')
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.shares_org_with(_target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.staff_memberships AS me
    JOIN public.staff_memberships AS them
      ON me.org_id = them.org_id
    WHERE me.user_id = auth.uid()
      AND me.is_active = true
      AND them.user_id = _target_user_id
  );
$$;

-- ------------------------------------------------------------
-- 5. SECURITY DEFINER RPCS (Audit, Onboarding, Invitations)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.write_audit_log(
  _org_id      uuid,
  _property_id uuid,
  _action      text,
  _entity_type text,
  _entity_id   uuid DEFAULT NULL,
  _metadata    jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _actor_id uuid := auth.uid();
  _log_id   uuid;
BEGIN
  IF _actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_org_member(_org_id) THEN
    RAISE EXCEPTION 'Not an active member of organization';
  END IF;

  IF _property_id IS NOT NULL AND NOT public.has_property_access(_org_id, _property_id) THEN
    RAISE EXCEPTION 'No access to property in organization';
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
    _org_id,
    _property_id,
    _actor_id,
    trim(_action),
    trim(_entity_type),
    _entity_id,
    COALESCE(_metadata, '{}'::jsonb)
  )
  RETURNING public.audit_logs.id INTO _log_id;

  RETURN _log_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_org_with_owner(
  _org_name      text,
  _org_slug      text,
  _property_name text,
  _property_code text,
  _timezone      text,
  _currency_code text DEFAULT 'INR'
)
RETURNS TABLE (out_org_id uuid, out_property_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id            uuid := auth.uid();
  _org_id             uuid;
  _property_id        uuid;
  _user_email         text;
  _email_confirmed_at timestamptz;
  _full_name          text;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF char_length(trim(COALESCE(_org_name, ''))) = 0
     OR char_length(trim(COALESCE(_org_slug, ''))) = 0
     OR char_length(trim(COALESCE(_property_name, ''))) = 0
     OR char_length(trim(COALESCE(_property_code, ''))) = 0
     OR char_length(trim(COALESCE(_timezone, ''))) = 0
     OR char_length(trim(COALESCE(_currency_code, ''))) <> 3
  THEN
    RAISE EXCEPTION 'All organization and property fields are required';
  END IF;

  SELECT
    u.email,
    u.email_confirmed_at,
    NULLIF(trim(COALESCE(u.raw_user_meta_data ->> 'full_name', '')), '')
  INTO _user_email, _email_confirmed_at, _full_name
  FROM auth.users AS u
  WHERE u.id = _user_id;

  IF _user_email IS NULL THEN
    RAISE EXCEPTION 'Authenticated user not found';
  END IF;

  IF _email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Email must be confirmed before creating an organization';
  END IF;

  INSERT INTO public.profiles (id, email, full_name)
  VALUES (_user_id, _user_email, _full_name)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.organizations (name, slug)
  VALUES (trim(_org_name), lower(trim(_org_slug)))
  RETURNING public.organizations.id INTO _org_id;

  INSERT INTO public.staff_memberships (org_id, property_id, user_id, role, is_active)
  VALUES (_org_id, NULL, _user_id, 'owner', true);

  INSERT INTO public.properties (org_id, name, code, timezone, currency_code)
  VALUES (_org_id, trim(_property_name), upper(trim(_property_code)), trim(_timezone), upper(trim(_currency_code)))
  RETURNING public.properties.id INTO _property_id;

  INSERT INTO public.hotel_settings (property_id, org_id, updated_by)
  VALUES (_property_id, _org_id, _user_id);

  UPDATE public.profiles AS p
  SET org_id = _org_id
  WHERE p.id = _user_id AND p.org_id IS NULL;

  -- Trigger handles properties/staff_memberships/hotel_settings; log organization creation explicitly
  PERFORM public.write_audit_log(
    _org_id,
    NULL,
    'organizations.created',
    'organizations',
    _org_id,
    jsonb_build_object('name', trim(_org_name), 'slug', lower(trim(_org_slug)))
  );

  RETURN QUERY SELECT _org_id AS out_org_id, _property_id AS out_property_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_invitation(_token text)
RETURNS TABLE (out_org_id uuid, out_property_id uuid, out_role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _user_id            uuid := auth.uid();
  _user_email         text;
  _email_confirmed_at timestamptz;
  _full_name          text;
  _token_hash         text;
  _inv                public.staff_invitations%ROWTYPE;
  _existing           public.staff_memberships%ROWTYPE;
  _final_role         text;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF char_length(trim(COALESCE(_token, ''))) = 0 THEN
    RAISE EXCEPTION 'Invitation token is required';
  END IF;

  SELECT
    u.email,
    u.email_confirmed_at,
    NULLIF(trim(COALESCE(u.raw_user_meta_data ->> 'full_name', '')), '')
  INTO _user_email, _email_confirmed_at, _full_name
  FROM auth.users AS u
  WHERE u.id = _user_id;

  IF _user_email IS NULL THEN
    RAISE EXCEPTION 'Authenticated user email not found';
  END IF;

  IF _email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Email must be confirmed before accepting an invitation';
  END IF;

  _token_hash := encode(sha256(convert_to(trim(_token), 'UTF8')), 'hex');

  SELECT i.*
  INTO _inv
  FROM public.staff_invitations AS i
  WHERE i.token_hash = _token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid invitation token';
  END IF;

  IF _inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been accepted';
  END IF;

  IF _inv.expires_at <= now() THEN
    RAISE EXCEPTION 'Invitation has expired';
  END IF;

  IF lower(trim(_inv.email)) <> lower(trim(_user_email)) THEN
    RAISE EXCEPTION 'Invitation email does not match the signed-in user';
  END IF;

  INSERT INTO public.profiles (id, email, full_name)
  VALUES (_user_id, _user_email, _full_name)
  ON CONFLICT (id) DO NOTHING;

  SELECT m.*
  INTO _existing
  FROM public.staff_memberships AS m
  WHERE m.org_id = _inv.org_id
    AND m.user_id = _user_id
    AND m.property_id IS NOT DISTINCT FROM _inv.property_id
  FOR UPDATE;

  IF FOUND THEN
    -- Keep 'owner' only if the existing membership is an ACTIVE owner.
    -- A deactivated owner must NOT be restored to 'owner' by a non-owner invite.
    IF _existing.role = 'owner' AND _existing.is_active = true THEN
      _final_role := 'owner';
    ELSE
      _final_role := _inv.role;
    END IF;

    UPDATE public.staff_memberships AS m
    SET role = _final_role,
        is_active = true
    WHERE m.id = _existing.id;
  ELSE
    _final_role := _inv.role;
    INSERT INTO public.staff_memberships (org_id, property_id, user_id, role, is_active)
    VALUES (_inv.org_id, _inv.property_id, _user_id, _final_role, true);
  END IF;

  UPDATE public.staff_invitations AS i
  SET accepted_at = now()
  WHERE i.id = _inv.id;

  UPDATE public.profiles AS p
  SET org_id = _inv.org_id
  WHERE p.id = _user_id AND p.org_id IS NULL;

  RETURN QUERY
    SELECT _inv.org_id AS out_org_id, _inv.property_id AS out_property_id, _final_role AS out_role;
END;
$$;

-- ------------------------------------------------------------
-- 6. ROW LEVEL SECURITY POLICIES
-- ------------------------------------------------------------

ALTER TABLE public.organizations     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.properties        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hotel_settings    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs        ENABLE ROW LEVEL SECURITY;

-- organizations (created via create_org_with_owner RPC; no direct insert/delete)
CREATE POLICY orgs_select ON public.organizations
  FOR SELECT USING (public.is_org_member(id));

CREATE POLICY orgs_update ON public.organizations
  FOR UPDATE USING (public.is_org_admin(id))
  WITH CHECK (public.is_org_admin(id));

-- profiles (created via handle_new_user trigger; column grants restrict updates to full_name, avatar_url)
CREATE POLICY profiles_select ON public.profiles
  FOR SELECT USING (
    id = auth.uid() OR public.shares_org_with(id)
  );

CREATE POLICY profiles_update ON public.profiles
  FOR UPDATE USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

-- properties (deactivate via is_active = false; no delete)
CREATE POLICY properties_select ON public.properties
  FOR SELECT USING (public.has_property_access(org_id, id));

CREATE POLICY properties_insert ON public.properties
  FOR INSERT WITH CHECK (public.is_org_admin(org_id));

CREATE POLICY properties_update ON public.properties
  FOR UPDATE USING (public.is_property_manager(org_id, id))
  WITH CHECK (public.is_property_manager(org_id, id));

-- staff_memberships (inserts are RPC-only; no client INSERT or DELETE policies)
CREATE POLICY staff_select ON public.staff_memberships
  FOR SELECT USING (
    user_id = auth.uid()
    OR public.is_org_admin(org_id)
    OR (property_id IS NOT NULL AND public.is_property_manager(org_id, property_id))
  );

CREATE POLICY staff_update ON public.staff_memberships
  FOR UPDATE
  USING (
    (role = 'owner' AND public.is_org_owner(org_id))
    OR (role = 'org_admin' AND public.is_org_admin(org_id))
    OR (
      role NOT IN ('owner', 'org_admin')
      AND property_id IS NOT NULL
      AND public.is_property_manager(org_id, property_id)
    )
  )
  WITH CHECK (
    (role = 'owner' AND property_id IS NULL AND public.is_org_owner(org_id))
    OR (role = 'org_admin' AND property_id IS NULL AND public.is_org_admin(org_id))
    OR (
      role NOT IN ('owner', 'org_admin')
      AND property_id IS NOT NULL
      AND public.is_property_manager(org_id, property_id)
    )
  );

-- staff_invitations (owner invites allowed ONLY when created/edited/deleted by an owner)
CREATE POLICY invites_select ON public.staff_invitations
  FOR SELECT USING (
    public.is_org_admin(org_id)
    OR (property_id IS NOT NULL AND public.is_property_manager(org_id, property_id))
  );

CREATE POLICY invites_insert ON public.staff_invitations
  FOR INSERT WITH CHECK (
    (role = 'owner' AND property_id IS NULL AND public.is_org_owner(org_id))
    OR (role = 'org_admin' AND property_id IS NULL AND public.is_org_admin(org_id))
    OR (
      role NOT IN ('owner', 'org_admin')
      AND property_id IS NOT NULL
      AND public.is_property_manager(org_id, property_id)
    )
  );

CREATE POLICY invites_update ON public.staff_invitations
  FOR UPDATE
  USING (
    (role = 'owner' AND public.is_org_owner(org_id))
    OR (role = 'org_admin' AND public.is_org_admin(org_id))
    OR (
      role NOT IN ('owner', 'org_admin')
      AND property_id IS NOT NULL
      AND public.is_property_manager(org_id, property_id)
    )
  )
  WITH CHECK (
    (role = 'owner' AND property_id IS NULL AND public.is_org_owner(org_id))
    OR (role = 'org_admin' AND property_id IS NULL AND public.is_org_admin(org_id))
    OR (
      role NOT IN ('owner', 'org_admin')
      AND property_id IS NOT NULL
      AND public.is_property_manager(org_id, property_id)
    )
  );

CREATE POLICY invites_delete ON public.staff_invitations
  FOR DELETE USING (
    (role = 'owner' AND public.is_org_owner(org_id))
    OR (role = 'org_admin' AND public.is_org_admin(org_id))
    OR (
      role NOT IN ('owner', 'org_admin')
      AND property_id IS NOT NULL
      AND public.is_property_manager(org_id, property_id)
    )
  );

-- hotel_settings
CREATE POLICY settings_select ON public.hotel_settings
  FOR SELECT USING (public.has_property_access(org_id, property_id));

CREATE POLICY settings_insert ON public.hotel_settings
  FOR INSERT WITH CHECK (public.is_property_manager(org_id, property_id));

CREATE POLICY settings_update ON public.hotel_settings
  FOR UPDATE USING (public.is_property_manager(org_id, property_id))
  WITH CHECK (public.is_property_manager(org_id, property_id));

-- audit_logs (read via RLS; writes ONLY via DB triggers or write_audit_log RPC)
CREATE POLICY audit_select ON public.audit_logs
  FOR SELECT USING (
    public.is_org_admin(org_id)
    OR (property_id IS NOT NULL AND public.is_property_manager(org_id, property_id))
  );

-- ------------------------------------------------------------
-- 7. TABLE, COLUMN & FUNCTION PERMISSIONS
-- ------------------------------------------------------------

-- Revoke ALL on all 7 tables from PUBLIC and anon
REVOKE ALL ON public.organizations     FROM PUBLIC, anon;
REVOKE ALL ON public.profiles          FROM PUBLIC, anon;
REVOKE ALL ON public.properties        FROM PUBLIC, anon;
REVOKE ALL ON public.staff_memberships FROM PUBLIC, anon;
REVOKE ALL ON public.staff_invitations FROM PUBLIC, anon;
REVOKE ALL ON public.hotel_settings    FROM PUBLIC, anon;
REVOKE ALL ON public.audit_logs        FROM PUBLIC, anon;

-- Explicit least-privilege grants for authenticated
REVOKE ALL ON public.organizations     FROM authenticated;
GRANT SELECT, UPDATE ON public.organizations TO authenticated;

REVOKE ALL ON public.profiles          FROM authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE (full_name, avatar_url) ON public.profiles TO authenticated;

REVOKE ALL ON public.properties        FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON public.properties TO authenticated;

REVOKE ALL ON public.staff_memberships FROM authenticated;
GRANT SELECT, UPDATE ON public.staff_memberships TO authenticated;

REVOKE ALL ON public.staff_invitations FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_invitations TO authenticated;

REVOKE ALL ON public.hotel_settings    FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hotel_settings TO authenticated;

REVOKE ALL ON public.audit_logs        FROM authenticated;
GRANT SELECT ON public.audit_logs TO authenticated;

-- Trigger functions: not directly callable by clients
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_org_id_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_last_active_owner() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_audit_log_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.audit_table_changes() FROM PUBLIC, anon, authenticated;

-- RLS helpers: authenticated only
REVOKE ALL ON FUNCTION public.is_org_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_org_member(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.is_org_owner(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_org_owner(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.is_org_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_org_admin(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.has_property_access(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_property_access(uuid, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.is_property_manager(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_property_manager(uuid, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.shares_org_with(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shares_org_with(uuid) TO authenticated;

-- RPCs: authenticated only
REVOKE ALL ON FUNCTION public.write_audit_log(uuid, uuid, text, text, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.write_audit_log(uuid, uuid, text, text, uuid, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.create_org_with_owner(text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_org_with_owner(text, text, text, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.accept_invitation(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_invitation(text) TO authenticated;
