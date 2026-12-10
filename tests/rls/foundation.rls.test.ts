import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error(
    "Missing NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY in environment/.env.local"
  );
}

const PASSWORD = "TestPassword!2026";
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

function hashToken(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function makeAnonClient(): SupabaseClient {
  return createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function createAuthedUser(
  admin: SupabaseClient,
  label: string,
  emailConfirmed = true
): Promise<{ id: string; email: string; client: SupabaseClient | null }> {
  const email = `rls-${RUN_ID}-${label}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: emailConfirmed,
    user_metadata: { full_name: `Test ${label}` },
  });
  if (error || !data.user) {
    throw new Error(`Failed creating user ${label}: ${error?.message}`);
  }

  const client = makeAnonClient();
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });

  if (signInError) {
    if (!emailConfirmed) {
      return { id: data.user.id, email, client: null };
    }
    throw new Error(`Failed signing in user ${label}: ${signInError.message}`);
  }

  return { id: data.user.id, email, client };
}

describe("Phase 1 RLS, RBAC, Triggers & RPCs", () => {
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const anon = makeAnonClient();

  let orgAId: string;
  let propA1Id: string;
  let propA2Id: string;

  let orgBId: string;
  let propB1Id: string;

  let aOwner: { id: string; email: string; client: SupabaseClient };
  let aAdmin: { id: string; email: string; client: SupabaseClient };
  let aPm1: { id: string; email: string; client: SupabaseClient };
  let aFd1: { id: string; email: string; client: SupabaseClient };
  let aHk1: { id: string; email: string; client: SupabaseClient };
  let aAcc1: { id: string; email: string; client: SupabaseClient };
  let aInactive: { id: string; email: string; client: SupabaseClient };
  let bOwner: { id: string; email: string; client: SupabaseClient };
  let outsider: { id: string; email: string; client: SupabaseClient };
  let unconfirmed: { id: string; email: string; client: SupabaseClient | null };
  let secondOwnerUser: { id: string; email: string; client: SupabaseClient };

  const createdInviteIds: string[] = [];

  beforeAll(async () => {
    const uOwnerA = await createAuthedUser(admin, "a-owner");
    const uAdminA = await createAuthedUser(admin, "a-admin");
    const uPm1A = await createAuthedUser(admin, "a-pm1");
    const uFd1A = await createAuthedUser(admin, "a-fd1");
    const uHk1A = await createAuthedUser(admin, "a-hk1");
    const uAcc1A = await createAuthedUser(admin, "a-acc1");
    const uInactiveA = await createAuthedUser(admin, "a-inactive");
    const uOwnerB = await createAuthedUser(admin, "b-owner");
    const uOutsider = await createAuthedUser(admin, "outsider");
    const uUnconfirmed = await createAuthedUser(admin, "unconfirmed", false);
    const uSecondOwner = await createAuthedUser(admin, "a-owner2");

    aOwner = { ...uOwnerA, client: uOwnerA.client! };
    aAdmin = { ...uAdminA, client: uAdminA.client! };
    aPm1 = { ...uPm1A, client: uPm1A.client! };
    aFd1 = { ...uFd1A, client: uFd1A.client! };
    aHk1 = { ...uHk1A, client: uHk1A.client! };
    aAcc1 = { ...uAcc1A, client: uAcc1A.client! };
    aInactive = { ...uInactiveA, client: uInactiveA.client! };
    bOwner = { ...uOwnerB, client: uOwnerB.client! };
    outsider = { ...uOutsider, client: uOutsider.client! };
    unconfirmed = uUnconfirmed;
    secondOwnerUser = { ...uSecondOwner, client: uSecondOwner.client! };

    // Create Org A + Property A1 via RPC
    const { data: orgAData, error: orgAErr } = await aOwner.client.rpc(
      "create_org_with_owner",
      {
        _org_name: `Org A ${RUN_ID}`,
        _org_slug: `org-a-${RUN_ID}`.toLowerCase(),
        _property_name: "Property A1",
        _property_code: "A1",
        _timezone: "Asia/Kolkata",
        _currency_code: "INR",
      }
    );
    expect(orgAErr).toBeNull();
    orgAId = orgAData[0].out_org_id;
    propA1Id = orgAData[0].out_property_id;

    // Create Property A2 as aOwner
    const { data: propA2, error: propA2Err } = await aOwner.client
      .from("properties")
      .insert({
        org_id: orgAId,
        name: "Property A2",
        code: "A2",
        timezone: "Asia/Kolkata",
        currency_code: "INR",
      })
      .select("id")
      .single();
    expect(propA2Err).toBeNull();
    propA2Id = propA2!.id;

    // Create hotel_settings for A2
    const { error: settingsA2Err } = await aOwner.client
      .from("hotel_settings")
      .insert({ property_id: propA2Id, org_id: orgAId });
    expect(settingsA2Err).toBeNull();

    // Create Org B + Property B1 via RPC
    const { data: orgBData, error: orgBErr } = await bOwner.client.rpc(
      "create_org_with_owner",
      {
        _org_name: `Org B ${RUN_ID}`,
        _org_slug: `org-b-${RUN_ID}`.toLowerCase(),
        _property_name: "Property B1",
        _property_code: "B1",
        _timezone: "Asia/Kolkata",
        _currency_code: "INR",
      }
    );
    expect(orgBErr).toBeNull();
    orgBId = orgBData[0].out_org_id;
    propB1Id = orgBData[0].out_property_id;

    // Invite & accept Org A staff via official invitation flow
    const inviteAndAccept = async (
      inviterClient: SupabaseClient,
      invitee: { email: string; client: SupabaseClient },
      role: string,
      propertyId: string | null
    ) => {
      const rawToken = `tok-${RUN_ID}-${crypto.randomBytes(8).toString("hex")}`;
      const { error: invErr } = await inviterClient
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propertyId,
          email: invitee.email,
          role,
          token_hash: hashToken(rawToken),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(invErr).toBeNull();

      const { error: accErr } = await invitee.client.rpc("accept_invitation", {
        _token: rawToken,
      });
      expect(accErr).toBeNull();
    };

    await inviteAndAccept(aOwner.client, aAdmin, "org_admin", null);
    await inviteAndAccept(aOwner.client, aPm1, "property_manager", propA1Id);
    await inviteAndAccept(aOwner.client, aFd1, "front_desk", propA1Id);
    await inviteAndAccept(aOwner.client, aHk1, "housekeeping", propA1Id);
    await inviteAndAccept(aOwner.client, aAcc1, "accounting", propA1Id);
    await inviteAndAccept(aOwner.client, aInactive, "org_admin", null);

    // Deactivate aInactive
    const { error: deactErr } = await aOwner.client
      .from("staff_memberships")
      .update({ is_active: false })
      .eq("org_id", orgAId)
      .eq("user_id", aInactive.id);
    expect(deactErr).toBeNull();
  });

  afterAll(async () => {
    if (createdInviteIds.length > 0) {
      await admin.from("staff_invitations").delete().in("id", createdInviteIds);
    }
  });

  describe("1. Anonymous & Direct Access Restrictions", () => {
    it("blocks anon from reading or writing all 7 tables", async () => {
      const tables = [
        "organizations",
        "profiles",
        "properties",
        "staff_memberships",
        "staff_invitations",
        "hotel_settings",
        "audit_logs",
      ] as const;

      for (const table of tables) {
        const { error: selErr } = await anon.from(table).select("*").limit(1);
        expect(selErr, `anon SELECT on ${table} should fail`).not.toBeNull();

        const { error: insErr } = await anon.from(table).insert({});
        expect(insErr, `anon INSERT on ${table} should fail`).not.toBeNull();
      }
    });

    it("blocks anon from executing RPCs and RLS helper functions", async () => {
      const { error: rpc1 } = await anon.rpc("create_org_with_owner", {
        _org_name: "Hack",
        _org_slug: "hack",
        _property_name: "Hack",
        _property_code: "H1",
        _timezone: "UTC",
      });
      expect(rpc1).not.toBeNull();

      const { error: rpc2 } = await anon.rpc("accept_invitation", {
        _token: "anything",
      });
      expect(rpc2).not.toBeNull();

      const { error: rpc3 } = await anon.rpc("write_audit_log", {
        _org_id: orgAId,
        _property_id: null,
        _action: "hack",
        _entity_type: "hack",
      });
      expect(rpc3).not.toBeNull();

      const { error: helperErr } = await anon.rpc("is_org_member", {
        _org_id: orgAId,
      });
      expect(helperErr).not.toBeNull();
    });

    it("blocks direct INSERT on staff_memberships even for org owner", async () => {
      const { error } = await aOwner.client.from("staff_memberships").insert({
        org_id: orgAId,
        property_id: propA1Id,
        user_id: outsider.id,
        role: "front_desk",
        is_active: true,
      });
      expect(error).not.toBeNull();
    });
  });

  describe("2. Cross-Tenant & Property Isolation (Org A vs Org B, A1 vs A2)", () => {
    it("prevents all Org A roles from reading or writing Org B data", async () => {
      const orgAClients = [
        aOwner.client,
        aAdmin.client,
        aPm1.client,
        aFd1.client,
        aHk1.client,
        aAcc1.client,
      ];

      for (const client of orgAClients) {
        const { data: orgs } = await client
          .from("organizations")
          .select("id")
          .eq("id", orgBId);
        expect(orgs).toEqual([]);

        const { data: props } = await client
          .from("properties")
          .select("id")
          .eq("org_id", orgBId);
        expect(props).toEqual([]);

        const { data: settings } = await client
          .from("hotel_settings")
          .select("property_id")
          .eq("org_id", orgBId);
        expect(settings).toEqual([]);

        const { data: staff } = await client
          .from("staff_memberships")
          .select("id")
          .eq("org_id", orgBId);
        expect(staff).toEqual([]);

        const { data: invites } = await client
          .from("staff_invitations")
          .select("id")
          .eq("org_id", orgBId);
        expect(invites).toEqual([]);

        const { data: logs } = await client
          .from("audit_logs")
          .select("id")
          .eq("org_id", orgBId);
        expect(logs).toEqual([]);

        const { data: prof } = await client
          .from("profiles")
          .select("id")
          .eq("id", bOwner.id);
        expect(prof).toEqual([]);

        const { error: writePropErr } = await client.from("properties").insert({
          org_id: orgBId,
          name: "Rogue",
          code: "R1",
          timezone: "UTC",
        });
        expect(writePropErr).not.toBeNull();

        const { error: auditErr } = await client.rpc("write_audit_log", {
          _org_id: orgBId,
          _property_id: propB1Id,
          _action: "rogue.event",
          _entity_type: "property",
        });
        expect(auditErr).not.toBeNull();
      }
    });

    it("prevents Property A1 staff (including property_manager) from accessing Property A2", async () => {
      const a1Staff = [aPm1.client, aFd1.client, aHk1.client, aAcc1.client];
      for (const client of a1Staff) {
        const { data: p2 } = await client
          .from("properties")
          .select("id")
          .eq("id", propA2Id);
        expect(p2).toEqual([]);

        const { data: s2 } = await client
          .from("hotel_settings")
          .select("property_id")
          .eq("property_id", propA2Id);
        expect(s2).toEqual([]);

        const { data: l2 } = await client
          .from("audit_logs")
          .select("id")
          .eq("property_id", propA2Id);
        expect(l2).toEqual([]);

        const { error: updSettingsErr } = await client
          .from("hotel_settings")
          .update({ legal_name: "Hijacked" })
          .eq("property_id", propA2Id);
        // Either error or 0 rows updated
        if (!updSettingsErr) {
          const { data: check } = await admin
            .from("hotel_settings")
            .select("legal_name")
            .eq("property_id", propA2Id)
            .single();
          expect(check?.legal_name).not.toBe("Hijacked");
        }
      }
    });

    it("blocks inactive member and outsider from accessing Org A", async () => {
      for (const client of [aInactive.client, outsider.client]) {
        const { data: props } = await client
          .from("properties")
          .select("id")
          .eq("org_id", orgAId);
        expect(props).toEqual([]);

        const { error: auditErr } = await client.rpc("write_audit_log", {
          _org_id: orgAId,
          _property_id: null,
          _action: "inactive.attempt",
          _entity_type: "organizations",
        });
        expect(auditErr).not.toBeNull();
      }
    });

    it("does not grant Org B access even if profiles.org_id points to Org B", async () => {
      // Force profiles.org_id via service_role to simulate spoofed/stale hint
      await admin
        .from("profiles")
        .update({ org_id: orgBId })
        .eq("id", aFd1.id);

      const { data: props } = await aFd1.client
        .from("properties")
        .select("id")
        .eq("org_id", orgBId);
      expect(props).toEqual([]);

      const { data: orgs } = await aFd1.client
        .from("organizations")
        .select("id")
        .eq("id", orgBId);
      expect(orgs).toEqual([]);
    });
  });

  describe("3. Column Grants, Immutability Triggers & Role Matrix", () => {
    it("allows profile updates only on full_name and avatar_url", async () => {
      const { error: okErr } = await aFd1.client
        .from("profiles")
        .update({ full_name: "Updated Front Desk", avatar_url: "https://example.test/a.png" })
        .eq("id", aFd1.id);
      expect(okErr).toBeNull();

      const { error: orgErr } = await aFd1.client
        .from("profiles")
        .update({ org_id: orgBId })
        .eq("id", aFd1.id);
      expect(orgErr).not.toBeNull();

      const { error: emailErr } = await aFd1.client
        .from("profiles")
        .update({ email: "spoof@example.test" })
        .eq("id", aFd1.id);
      expect(emailErr).not.toBeNull();
    });

    it("enforces org_id immutability on properties and staff_memberships", async () => {
      const { error: propErr } = await admin
        .from("properties")
        .update({ org_id: orgBId })
        .eq("id", propA1Id);
      expect(propErr?.message).toMatch(/immutable/i);

      const { data: mem } = await admin
        .from("staff_memberships")
        .select("id")
        .eq("org_id", orgAId)
        .eq("user_id", aFd1.id)
        .single();
      const { error: memErr } = await admin
        .from("staff_memberships")
        .update({ org_id: orgBId })
        .eq("id", mem!.id);
      expect(memErr?.message).toMatch(/immutable/i);
    });

    it("enforces role permissions across organizations, properties, hotel_settings, and audit_logs", async () => {
      // organizations: aAdmin can update, aPm1 cannot
      const { error: adminOrgUpd } = await aAdmin.client
        .from("organizations")
        .update({ name: `Org A Updated ${RUN_ID}` })
        .eq("id", orgAId);
      expect(adminOrgUpd).toBeNull();

      const { data: pmOrgUpd } = await aPm1.client
        .from("organizations")
        .update({ name: "PM Rename" })
        .eq("id", orgAId)
        .select("id");
      expect(pmOrgUpd).toEqual([]);

      // properties: aPm1 can update A1, cannot insert new property; aFd1 cannot update A1
      const { error: pmPropUpd } = await aPm1.client
        .from("properties")
        .update({ city: "Mumbai" })
        .eq("id", propA1Id);
      expect(pmPropUpd).toBeNull();

      const { error: pmPropIns } = await aPm1.client.from("properties").insert({
        org_id: orgAId,
        name: "Unauthorized Prop",
        code: "U1",
        timezone: "Asia/Kolkata",
      });
      expect(pmPropIns).not.toBeNull();

      const { data: fdPropUpd } = await aFd1.client
        .from("properties")
        .update({ city: "Delhi" })
        .eq("id", propA1Id)
        .select("id");
      expect(fdPropUpd).toEqual([]);

      // hotel_settings: aPm1 can update A1; aFd1/aHk1/aAcc1 can read A1 but not update
      const { error: pmSetUpd } = await aPm1.client
        .from("hotel_settings")
        .update({ check_in_time: "14:00:00", check_out_time: "11:00:00" })
        .eq("property_id", propA1Id);
      expect(pmSetUpd).toBeNull();

      for (const opClient of [aFd1.client, aHk1.client, aAcc1.client]) {
        const { data: readSet, error: readErr } = await opClient
          .from("hotel_settings")
          .select("property_id")
          .eq("property_id", propA1Id);
        expect(readErr).toBeNull();
        expect(readSet?.length).toBe(1);

        const { data: updSet } = await opClient
          .from("hotel_settings")
          .update({ legal_name: "Staff Hack" })
          .eq("property_id", propA1Id)
          .select("property_id");
        expect(updSet).toEqual([]);
      }

      // audit_logs SELECT visibility: aPm1 sees A1 only; operational staff see 0 rows
      const { data: pmLogs } = await aPm1.client
        .from("audit_logs")
        .select("property_id")
        .eq("org_id", orgAId);
      expect(pmLogs!.length).toBeGreaterThan(0);
      expect(pmLogs!.every((r) => r.property_id === propA1Id)).toBe(true);

      for (const opClient of [aFd1.client, aHk1.client, aAcc1.client]) {
        const { data: opLogs } = await opClient
          .from("audit_logs")
          .select("id")
          .eq("org_id", orgAId);
        expect(opLogs).toEqual([]);
      }
    });
  });

  describe("4. Owner Protection, Invitations, Unconfirmed Emails & Last Owner Guard", () => {
    it("blocks org_admin from inviting, editing, deactivating, or promoting to owner", async () => {
      // Cannot invite owner
      const { error: invOwnerErr } = await aAdmin.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: "someone@example.test",
          role: "owner",
          token_hash: hashToken(`blocked-owner-${RUN_ID}`),
          invited_by: aAdmin.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(invOwnerErr).not.toBeNull();

      // Cannot deactivate owner
      const { data: deactOwnerData } = await aAdmin.client
        .from("staff_memberships")
        .update({ is_active: false })
        .eq("org_id", orgAId)
        .eq("user_id", aOwner.id)
        .select("id");
      expect(deactOwnerData).toEqual([]);

      // Cannot promote self to owner
      const { error: promoteErr } = await aAdmin.client
        .from("staff_memberships")
        .update({ role: "owner" })
        .eq("org_id", orgAId)
        .eq("user_id", aAdmin.id);
      expect(promoteErr).not.toBeNull();

      // property_manager cannot invite org_admin or promote to org_admin
      const { error: pmInvErr } = await aPm1.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: "pm-esc@example.test",
          role: "org_admin",
          token_hash: hashToken(`pm-esc-${RUN_ID}`),
          invited_by: aPm1.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(pmInvErr).not.toBeNull();
    });

    it("blocks unconfirmed email from accepting an invitation", async () => {
      const rawToken = `unconf-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { data: inv, error: invErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: unconfirmed.email,
          role: "front_desk",
          token_hash: hashToken(rawToken),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(invErr).toBeNull();
      createdInviteIds.push(inv!.id);

      if (unconfirmed.client === null) {
        // Supabase Auth "Confirm email" prevented signing in altogether
        const { error: signInErr } = await anon.auth.signInWithPassword({
          email: unconfirmed.email,
          password: PASSWORD,
        });
        expect(signInErr?.message).toMatch(/confirm/i);
      } else {
        // If project allowed unconfirmed login, DB RPC still rejects unconfirmed email
        const { error: rpcErr } = await unconfirmed.client.rpc("accept_invitation", {
          _token: rawToken,
        });
        expect(rpcErr?.message).toMatch(/confirmed/i);
      }
    });

    it("allows owner to invite a second owner, guards last active owner, and does NOT restore a deactivated owner", async () => {
      // 1. Owner invites secondOwnerUser as owner
      const rawOwnerTok = `owner2-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { error: invErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: secondOwnerUser.email,
          role: "owner",
          token_hash: hashToken(rawOwnerTok),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(invErr).toBeNull();

      // org_admin cannot delete or update the owner invitation
      const { data: adminDelInv } = await aAdmin.client
        .from("staff_invitations")
        .delete()
        .eq("org_id", orgAId)
        .eq("email", secondOwnerUser.email)
        .select("id");
      expect(adminDelInv).toEqual([]);

      // Wrong email cannot accept
      const { error: wrongUserErr } = await outsider.client.rpc("accept_invitation", {
        _token: rawOwnerTok,
      });
      expect(wrongUserErr?.message).toMatch(/match/i);

      // Intended user accepts -> becomes active owner
      const { data: accData, error: accErr } = await secondOwnerUser.client.rpc(
        "accept_invitation",
        { _token: rawOwnerTok }
      );
      expect(accErr).toBeNull();
      expect(accData[0].out_role).toBe("owner");

      // Token reuse fails
      const { error: reuseErr } = await secondOwnerUser.client.rpc("accept_invitation", {
        _token: rawOwnerTok,
      });
      expect(reuseErr?.message).toMatch(/already been accepted/i);

      // 2. Deactivate secondOwnerUser (allowed because aOwner is still active)
      const { error: deactSecondErr } = await aOwner.client
        .from("staff_memberships")
        .update({ is_active: false })
        .eq("org_id", orgAId)
        .eq("user_id", secondOwnerUser.id);
      expect(deactSecondErr).toBeNull();

      // 3. Guard blocks deactivating or demoting the last active owner (aOwner)
      const { error: lastDeactErr } = await aOwner.client
        .from("staff_memberships")
        .update({ is_active: false })
        .eq("org_id", orgAId)
        .eq("user_id", aOwner.id);
      expect(lastDeactErr?.message).toMatch(/last active owner/i);

      const { error: lastDemoteErr } = await aOwner.client
        .from("staff_memberships")
        .update({ role: "org_admin" })
        .eq("org_id", orgAId)
        .eq("user_id", aOwner.id);
      expect(lastDemoteErr?.message).toMatch(/last active owner/i);

      // 4. Deactivated owner invited as org_admin must NOT be restored to owner
      const rawReinviteTok = `reinv-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { error: reinvErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: secondOwnerUser.email,
          role: "org_admin",
          token_hash: hashToken(rawReinviteTok),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(reinvErr).toBeNull();

      const { data: reinvAcc, error: reinvAccErr } =
        await secondOwnerUser.client.rpc("accept_invitation", {
          _token: rawReinviteTok,
        });
      expect(reinvAccErr).toBeNull();
      expect(reinvAcc[0].out_role).toBe("org_admin");

      const { data: memCheck } = await admin
        .from("staff_memberships")
        .select("role, is_active")
        .eq("org_id", orgAId)
        .eq("user_id", secondOwnerUser.id)
        .is("property_id", null)
        .single();
      expect(memCheck).toEqual({ role: "org_admin", is_active: true });
    });
  });

  describe("5. Audit Log Immutability & Trigger Generation", () => {
    it("blocks direct INSERT, UPDATE, and DELETE on audit_logs", async () => {
      const { error: directInsErr } = await aOwner.client.from("audit_logs").insert({
        org_id: orgAId,
        property_id: null,
        action: "forged",
        entity_type: "organizations",
      });
      expect(directInsErr).not.toBeNull();

      const { data: oneLog } = await admin
        .from("audit_logs")
        .select("id")
        .eq("org_id", orgAId)
        .limit(1)
        .single();

      // Even service_role is blocked by trg_audit_logs_immutable
      const { error: updErr } = await admin
        .from("audit_logs")
        .update({ action: "tampered" })
        .eq("id", oneLog!.id);
      expect(updErr?.message).toMatch(/immutable/i);

      const { error: delErr } = await admin
        .from("audit_logs")
        .delete()
        .eq("id", oneLog!.id);
      expect(delErr?.message).toMatch(/immutable/i);
    });

    it("writes audit_logs automatically via DB triggers for properties, staff_memberships, hotel_settings, and staff_invitations", async () => {
      // Trigger: properties.created & properties.updated
      const { data: propLogs } = await admin
        .from("audit_logs")
        .select("action")
        .eq("org_id", orgAId)
        .eq("entity_type", "properties");
      const propActions = new Set(propLogs?.map((l) => l.action));
      expect(propActions.has("properties.created")).toBe(true);
      expect(propActions.has("properties.updated")).toBe(true);

      // Trigger: staff_memberships.created & staff_memberships.updated
      const { data: staffLogs } = await admin
        .from("audit_logs")
        .select("action")
        .eq("org_id", orgAId)
        .eq("entity_type", "staff_memberships");
      const staffActions = new Set(staffLogs?.map((l) => l.action));
      expect(staffActions.has("staff_memberships.created")).toBe(true);
      expect(staffActions.has("staff_memberships.updated")).toBe(true);

      // Trigger: hotel_settings.created & hotel_settings.updated
      const { data: setLogs } = await admin
        .from("audit_logs")
        .select("action")
        .eq("org_id", orgAId)
        .eq("entity_type", "hotel_settings");
      const setActions = new Set(setLogs?.map((l) => l.action));
      expect(setActions.has("hotel_settings.created")).toBe(true);
      expect(setActions.has("hotel_settings.updated")).toBe(true);

      // Trigger: staff_invitations.created & staff_invitations.updated
      const { data: invLogs } = await admin
        .from("audit_logs")
        .select("action")
        .eq("org_id", orgAId)
        .eq("entity_type", "staff_invitations");
      const invActions = new Set(invLogs?.map((l) => l.action));
      expect(invActions.has("staff_invitations.created")).toBe(true);
      expect(invActions.has("staff_invitations.updated")).toBe(true);
    });
  });
});
