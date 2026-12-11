-- Phase 1 Day 6: Staff and invitation hardening
-- Do not edit 0001_phase1_foundation.sql.

BEGIN;

-- 1. staff_memberships: restrict authenticated UPDATE to role and is_active only.
-- Before-update timestamp trigger (trg_staff_memberships_updated_at) continues to
-- update NEW.updated_at because triggers run with owner/row access when fired.
REVOKE UPDATE ON public.staff_memberships FROM authenticated;
GRANT UPDATE (role, is_active) ON public.staff_memberships TO authenticated;

-- 2. staff_invitations: block all direct UPDATEs from authenticated callers.
-- Invitations are accepted exclusively via SECURITY DEFINER accept_invitation(text).
DROP POLICY IF EXISTS invites_update ON public.staff_invitations;
REVOKE UPDATE ON public.staff_invitations FROM authenticated;

-- 3. invites_delete: only an owner may delete owner invitations;
-- org_admin may delete org_admin or property invitations;
-- property_manager may delete property invitations for their property.
DROP POLICY IF EXISTS invites_delete ON public.staff_invitations;
CREATE POLICY invites_delete ON public.staff_invitations
  FOR DELETE USING (
    (role = 'owner' AND public.is_org_owner(org_id))
    OR (role = 'org_admin' AND public.is_org_admin(org_id))
    OR (
      role NOT IN ('owner', 'org_admin')
      AND property_id IS NOT NULL
      AND (public.is_org_admin(org_id) OR public.is_property_manager(org_id, property_id))
    )
  );

-- 4. invites_insert: enforce role/scope checks plus invited_by, expiry bounds,
-- accepted_at IS NULL, and 64-char lowercase hex SHA-256 token_hash format.
DROP POLICY IF EXISTS invites_insert ON public.staff_invitations;
CREATE POLICY invites_insert ON public.staff_invitations
  FOR INSERT WITH CHECK (
    (
      (role = 'owner' AND property_id IS NULL AND public.is_org_owner(org_id))
      OR (role = 'org_admin' AND property_id IS NULL AND public.is_org_admin(org_id))
      OR (
        role NOT IN ('owner', 'org_admin')
        AND property_id IS NOT NULL
        AND (public.is_org_admin(org_id) OR public.is_property_manager(org_id, property_id))
      )
    )
    AND invited_by = auth.uid()
    AND expires_at > now()
    AND expires_at <= now() + interval '30 days'
    AND accepted_at IS NULL
    AND token_hash ~ '^[0-9a-f]{64}$'
  );

-- Block a second pending invitation for the same (org, property, lower(email)).
-- Split into org-wide (property_id IS NULL) and property-scoped indexes so NULL
-- property_id values are still deduplicated properly.
CREATE UNIQUE INDEX uq_staff_invitations_pending_org
  ON public.staff_invitations (org_id, lower(email))
  WHERE property_id IS NULL AND accepted_at IS NULL;

CREATE UNIQUE INDEX uq_staff_invitations_pending_prop
  ON public.staff_invitations (org_id, property_id, lower(email))
  WHERE property_id IS NOT NULL AND accepted_at IS NULL;

COMMIT;
