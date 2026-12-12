import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL;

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
  let orgANameInitial: string;
  let propA1Id: string;
  let propA2Id: string;

  let orgBId: string;
  let orgBNameInitial: string;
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

    orgANameInitial = `Org A ${RUN_ID}`;
    const { data: orgAData, error: orgAErr } = await aOwner.client.rpc(
      "create_org_with_owner",
      {
        _org_name: orgANameInitial,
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

    orgBNameInitial = `Org B ${RUN_ID}`;
    const { data: orgBData, error: orgBErr } = await bOwner.client.rpc(
      "create_org_with_owner",
      {
        _org_name: orgBNameInitial,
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
    it("blocks anon from reading, inserting, updating, or deleting all 7 tables (42501)", async () => {
      const targets = [
        { table: "organizations", col: "id", val: orgAId, upd: { name: "Hack" } },
        { table: "profiles", col: "id", val: aOwner.id, upd: { full_name: "Hack" } },
        { table: "properties", col: "org_id", val: orgAId, upd: { name: "Hack" } },
        { table: "staff_memberships", col: "org_id", val: orgAId, upd: { is_active: false } },
        { table: "staff_invitations", col: "org_id", val: orgAId, upd: { email: "x@y.z" } },
        { table: "hotel_settings", col: "property_id", val: propA1Id, upd: { legal_name: "Hack" } },
        { table: "audit_logs", col: "org_id", val: orgAId, upd: { action: "Hack" } },
      ] as const;

      for (const { table, col, val, upd } of targets) {
        const { error: selErr } = await anon.from(table).select("*").limit(1);
        expect(selErr?.code, `anon SELECT on ${table}`).toBe("42501");

        const { error: insErr } = await anon.from(table).insert({});
        expect(insErr?.code, `anon INSERT on ${table}`).toBe("42501");

        const { error: updErr } = await anon.from(table).update(upd).eq(col, val);
        expect(updErr?.code, `anon UPDATE on ${table}`).toBe("42501");

        const { error: delErr } = await anon.from(table).delete().eq(col, val);
        expect(delErr?.code, `anon DELETE on ${table}`).toBe("42501");
      }

      // Verify target rows stayed untouched
      const { data: propCheck } = await admin
        .from("properties")
        .select("name")
        .eq("id", propA1Id)
        .single();
      expect(propCheck?.name).toBe("Property A1");
    });

    it("blocks anon from executing all RPCs and all 6 RLS helper functions (42501)", async () => {
      const { error: rpc1 } = await anon.rpc("create_org_with_owner", {
        _org_name: "Hack",
        _org_slug: "hack",
        _property_name: "Hack",
        _property_code: "H1",
        _timezone: "UTC",
      });
      expect(rpc1?.code).toBe("42501");
      expect(rpc1?.message).toMatch(/permission denied/i);

      const { error: rpc2 } = await anon.rpc("accept_invitation", {
        _token: "anything",
      });
      expect(rpc2?.code).toBe("42501");
      expect(rpc2?.message).toMatch(/permission denied/i);

      const { error: rpc3 } = await anon.rpc("write_audit_log", {
        _org_id: orgAId,
        _property_id: null,
        _action: "hack",
        _entity_type: "hack",
      });
      expect(rpc3?.code).toBe("42501");
      expect(rpc3?.message).toMatch(/permission denied/i);

      const helpers: Array<[string, Record<string, unknown>]> = [
        ["is_org_member", { _org_id: orgAId }],
        ["is_org_owner", { _org_id: orgAId }],
        ["is_org_admin", { _org_id: orgAId }],
        ["has_property_access", { _org_id: orgAId, _property_id: propA1Id }],
        ["is_property_manager", { _org_id: orgAId, _property_id: propA1Id }],
        ["shares_org_with", { _target_user_id: aOwner.id }],
      ];

      for (const [fn, params] of helpers) {
        const { error: helperErr } = await anon.rpc(fn, params);
        expect(helperErr?.code, `anon EXECUTE on ${fn}`).toBe("42501");
        expect(helperErr?.message, `anon EXECUTE msg on ${fn}`).toMatch(
          /permission denied/i
        );
      }
    });

    it("blocks direct INSERT on staff_memberships even for org owner (42501)", async () => {
      const { error } = await aOwner.client.from("staff_memberships").insert({
        org_id: orgAId,
        property_id: propA1Id,
        user_id: outsider.id,
        role: "front_desk",
        is_active: true,
      });
      expect(error?.code).toBe("42501");
      expect(error?.message).toMatch(/permission denied/i);
    });

    it("returns out_org_id and out_property_id from create_org_with_owner without column ambiguity", async () => {
      const uMulti = await createAuthedUser(admin, "multi-org-owner");
      const { data, error } = await uMulti.client!.rpc("create_org_with_owner", {
        _org_name: `Org Multi ${RUN_ID}`,
        _org_slug: `org-multi-${RUN_ID}`.toLowerCase(),
        _property_name: "Multi Prop 1",
        _property_code: "M1",
        _timezone: "Asia/Kolkata",
        _currency_code: "INR",
      });
      expect(error).toBeNull();
      expect(data).toHaveLength(1);
      expect(data[0].out_org_id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(data[0].out_property_id).toMatch(/^[0-9a-f-]{36}$/i);

      const { data: prof } = await uMulti.client!
        .from("profiles")
        .select("org_id")
        .eq("id", uMulti.id)
        .single();
      expect(prof?.org_id).toBe(data[0].out_org_id);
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
        const { data: orgs, error: orgsErr } = await client
          .from("organizations")
          .select("id")
          .eq("id", orgBId);
        expect(orgsErr).toBeNull();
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
          currency_code: "INR",
        });
        expect(writePropErr?.code).toBe("42501");

        const { data: updOrgB, error: updOrgBErr } = await client
          .from("organizations")
          .update({ name: "Hijacked Org B" })
          .eq("id", orgBId)
          .select("id");
        expect(updOrgBErr).toBeNull();
        expect(updOrgB).toEqual([]);

        const { error: auditErr } = await client.rpc("write_audit_log", {
          _org_id: orgBId,
          _property_id: propB1Id,
          _action: "rogue.event",
          _entity_type: "property",
        });
        expect(auditErr?.code).toBe("P0001");
        expect(auditErr?.message).toMatch(/Not an active member/i);
      }

      const { data: orgBCheck } = await admin
        .from("organizations")
        .select("name")
        .eq("id", orgBId)
        .single();
      expect(orgBCheck?.name).toBe(orgBNameInitial);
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

        const { data: updSet, error: updSettingsErr } = await client
          .from("hotel_settings")
          .update({ legal_name: "Hijacked" })
          .eq("property_id", propA2Id)
          .select("property_id");
        expect(updSettingsErr).toBeNull();
        expect(updSet).toEqual([]);

        const { error: auditA2Err } = await client.rpc("write_audit_log", {
          _org_id: orgAId,
          _property_id: propA2Id,
          _action: "a2.attempt",
          _entity_type: "properties",
        });
        expect(auditA2Err?.code).toBe("P0001");
        expect(auditA2Err?.message).toMatch(/No access to property/i);
      }

      const { data: a2SettingsCheck } = await admin
        .from("hotel_settings")
        .select("legal_name")
        .eq("property_id", propA2Id)
        .single();
      expect(a2SettingsCheck?.legal_name).toBeNull();
    });

    it("blocks inactive member and outsider from accessing Org A", async () => {
      for (const client of [aInactive.client, outsider.client]) {
        const { data: props, error: propsErr } = await client
          .from("properties")
          .select("id")
          .eq("org_id", orgAId);
        expect(propsErr).toBeNull();
        expect(props).toEqual([]);

        const { error: auditErr } = await client.rpc("write_audit_log", {
          _org_id: orgAId,
          _property_id: null,
          _action: "inactive.attempt",
          _entity_type: "organizations",
        });
        expect(auditErr?.code).toBe("P0001");
        expect(auditErr?.message).toMatch(/Not an active member/i);
      }
    });

    it("does not grant Org B access even if profiles.org_id points to Org B", async () => {
      const { error: adminUpdErr } = await admin
        .from("profiles")
        .update({ org_id: orgBId })
        .eq("id", aFd1.id);
      expect(adminUpdErr).toBeNull();

      const { data: spoofedProf } = await admin
        .from("profiles")
        .select("org_id")
        .eq("id", aFd1.id)
        .single();
      expect(spoofedProf?.org_id).toBe(orgBId);

      const { data: props, error: propsErr } = await aFd1.client
        .from("properties")
        .select("id")
        .eq("org_id", orgBId);
      expect(propsErr).toBeNull();
      expect(props).toEqual([]);

      const { data: orgs, error: orgsErr } = await aFd1.client
        .from("organizations")
        .select("id")
        .eq("id", orgBId);
      expect(orgsErr).toBeNull();
      expect(orgs).toEqual([]);
    });

    it("rejects composite FK mismatch (orgA, propertyB) across tables (23503)", async () => {
      // Create propB2 in Org B with NO hotel_settings row so hotel_settings tests FK (23503), not PK (23505)
      const { data: propB2, error: propB2Err } = await admin
        .from("properties")
        .insert({
          org_id: orgBId,
          name: "Property B2",
          code: "B2",
          timezone: "Asia/Kolkata",
          currency_code: "INR",
        })
        .select("id")
        .single();
      expect(propB2Err).toBeNull();
      const propB2Id = propB2!.id;

      const { error: setFkErr } = await admin
        .from("hotel_settings")
        .insert({
          org_id: orgAId,
          property_id: propB2Id,
        });
      expect(setFkErr?.code).toBe("23503");

      const { error: memFkErr } = await admin
        .from("staff_memberships")
        .insert({
          org_id: orgAId,
          property_id: propB1Id,
          user_id: outsider.id,
          role: "front_desk",
          is_active: true,
        });
      expect(memFkErr?.code).toBe("23503");

      const { error: invFkErr } = await admin
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propB1Id,
          email: `fk-mismatch-${RUN_ID}@example.test`,
          role: "front_desk",
          token_hash: hashToken(`fk-mismatch-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(invFkErr?.code).toBe("23503");

      const { error: auditFkErr } = await admin
        .from("audit_logs")
        .insert({
          org_id: orgAId,
          property_id: propB1Id,
          actor_user_id: aOwner.id,
          action: "fk.mismatch",
          entity_type: "properties",
        });
      expect(auditFkErr?.code).toBe("23503");
    });
  });

  describe("3. Column Grants, Immutability Triggers & Role Matrix", () => {
    it("allows profile updates only on full_name and avatar_url, blocking id, created_at, updated_at, email, and org_id (42501)", async () => {
      const { data: beforeProf } = await admin
        .from("profiles")
        .select("id, email, org_id, created_at, updated_at")
        .eq("id", aFd1.id)
        .single();

      const { error: okErr } = await aFd1.client
        .from("profiles")
        .update({
          full_name: "Updated Front Desk",
          avatar_url: "https://example.test/a.png",
        })
        .eq("id", aFd1.id);
      expect(okErr).toBeNull();

      const blockedUpdates: Array<[string, Record<string, unknown>]> = [
        ["id", { id: crypto.randomUUID() }],
        ["created_at", { created_at: "2000-01-01T00:00:00Z" }],
        ["updated_at", { updated_at: "2000-01-01T00:00:00Z" }],
        ["email", { email: "spoof@example.test" }],
        ["org_id", { org_id: orgBId }],
      ];

      for (const [colName, payload] of blockedUpdates) {
        const { error } = await aFd1.client
          .from("profiles")
          .update(payload)
          .eq("id", aFd1.id);
        expect(error?.code, `profiles UPDATE ${colName}`).toBe("42501");
        expect(error?.message, `profiles UPDATE msg ${colName}`).toMatch(
          /permission denied/i
        );
      }

      const { data: afterProf } = await admin
        .from("profiles")
        .select("id, email, org_id, created_at")
        .eq("id", aFd1.id)
        .single();
      expect(afterProf).toEqual({
        id: beforeProf!.id,
        email: beforeProf!.email,
        org_id: beforeProf!.org_id,
        created_at: beforeProf!.created_at,
      });

      // Cannot update another user's allowed columns; verify unchanged via admin
      const { data: ownerProfBefore } = await admin
        .from("profiles")
        .select("full_name")
        .eq("id", aOwner.id)
        .single();

      const { data: otherUpd, error: otherErr } = await aFd1.client
        .from("profiles")
        .update({ full_name: "Hijacked Owner" })
        .eq("id", aOwner.id)
        .select("id");
      expect(otherErr).toBeNull();
      expect(otherUpd).toEqual([]);

      const { data: ownerProfAfter } = await admin
        .from("profiles")
        .select("full_name")
        .eq("id", aOwner.id)
        .single();
      expect(ownerProfAfter?.full_name).toBe(ownerProfBefore?.full_name);
    });

    it("enforces org_id immutability on properties and staff_memberships (P0001)", async () => {
      const { error: propErr } = await admin
        .from("properties")
        .update({ org_id: orgBId })
        .eq("id", propA1Id);
      expect(propErr?.code).toBe("P0001");
      expect(propErr?.message).toMatch(/org_id is immutable on properties/i);

      const { data: propCheck } = await admin
        .from("properties")
        .select("org_id")
        .eq("id", propA1Id)
        .single();
      expect(propCheck?.org_id).toBe(orgAId);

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
      expect(memErr?.code).toBe("P0001");
      expect(memErr?.message).toMatch(/org_id is immutable on staff_memberships/i);

      const { data: memCheck } = await admin
        .from("staff_memberships")
        .select("org_id")
        .eq("id", mem!.id)
        .single();
      expect(memCheck?.org_id).toBe(orgAId);
    });

    it("enforces role permissions across organizations, properties, hotel_settings, and audit_logs", async () => {
      const updatedOrgName = `Org A Updated ${RUN_ID}`;
      const { error: adminOrgUpd } = await aAdmin.client
        .from("organizations")
        .update({ name: updatedOrgName })
        .eq("id", orgAId);
      expect(adminOrgUpd).toBeNull();

      const { data: pmOrgUpd, error: pmOrgErr } = await aPm1.client
        .from("organizations")
        .update({ name: "PM Rename" })
        .eq("id", orgAId)
        .select("id");
      expect(pmOrgErr).toBeNull();
      expect(pmOrgUpd).toEqual([]);

      const { data: orgCheck } = await admin
        .from("organizations")
        .select("name")
        .eq("id", orgAId)
        .single();
      expect(orgCheck?.name).toBe(updatedOrgName);

      // properties: aPm1 can update A1, cannot insert; aFd1 cannot update A1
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
        currency_code: "INR",
      });
      expect(pmPropIns?.code).toBe("42501");

      const { data: fdPropUpd, error: fdPropErr } = await aFd1.client
        .from("properties")
        .update({ city: "Delhi" })
        .eq("id", propA1Id)
        .select("id");
      expect(fdPropErr).toBeNull();
      expect(fdPropUpd).toEqual([]);

      const { data: propCityCheck } = await admin
        .from("properties")
        .select("city")
        .eq("id", propA1Id)
        .single();
      expect(propCityCheck?.city).toBe("Mumbai");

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

        const { data: updSet, error: updSetErr } = await opClient
          .from("hotel_settings")
          .update({ legal_name: "Staff Hack" })
          .eq("property_id", propA1Id)
          .select("property_id");
        expect(updSetErr).toBeNull();
        expect(updSet).toEqual([]);
      }

      const { data: setCheck } = await admin
        .from("hotel_settings")
        .select("legal_name, check_in_time")
        .eq("property_id", propA1Id)
        .single();
      expect(setCheck).toEqual({ legal_name: null, check_in_time: "14:00:00" });

      // audit_logs SELECT visibility: aPm1 sees A1 only; operational staff see 0 rows
      const { data: pmLogs, error: pmLogsErr } = await aPm1.client
        .from("audit_logs")
        .select("property_id")
        .eq("org_id", orgAId);
      expect(pmLogsErr).toBeNull();
      expect(pmLogs!.length).toBeGreaterThan(0);
      expect(pmLogs!.every((r) => r.property_id === propA1Id)).toBe(true);

      for (const opClient of [aFd1.client, aHk1.client, aAcc1.client]) {
        const { data: opLogs, error: opLogsErr } = await opClient
          .from("audit_logs")
          .select("id")
          .eq("org_id", orgAId);
        expect(opLogsErr).toBeNull();
        expect(opLogs).toEqual([]);
      }
    });
  });

  describe("4. Owner Protection, Invitations, Unconfirmed Emails & Last Owner Guard", () => {
    it("blocks org_admin from inviting, editing, deactivating, or promoting to owner", async () => {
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
      expect(invOwnerErr?.code).toBe("42501");

      const { data: deactOwnerData, error: deactOwnerErr } = await aAdmin.client
        .from("staff_memberships")
        .update({ is_active: false })
        .eq("org_id", orgAId)
        .eq("user_id", aOwner.id)
        .select("id");
      expect(deactOwnerErr).toBeNull();
      expect(deactOwnerData).toEqual([]);

      const { data: ownerMemCheck } = await admin
        .from("staff_memberships")
        .select("is_active, role")
        .eq("org_id", orgAId)
        .eq("user_id", aOwner.id)
        .single();
      expect(ownerMemCheck).toEqual({ is_active: true, role: "owner" });

      const { error: promoteErr } = await aAdmin.client
        .from("staff_memberships")
        .update({ role: "owner" })
        .eq("org_id", orgAId)
        .eq("user_id", aAdmin.id);
      expect(promoteErr?.code).toBe("42501");

      const { data: adminMemCheck } = await admin
        .from("staff_memberships")
        .select("role")
        .eq("org_id", orgAId)
        .eq("user_id", aAdmin.id)
        .single();
      expect(adminMemCheck?.role).toBe("org_admin");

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
      expect(pmInvErr?.code).toBe("42501");
    });

    it("blocks unconfirmed email at Auth AND at DB-level in create_org_with_owner and accept_invitation", async () => {
      // 1. Auth-level gate when Confirm email is enabled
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

      expect(unconfirmed.client).toBeNull();
      const { error: signInErr } = await anon.auth.signInWithPassword({
        email: unconfirmed.email,
        password: PASSWORD,
      });
      expect(signInErr?.message).toMatch(/confirm/i);

      // 2. DB-level guard: sign in as a confirmed user, then set email_confirmed_at = NULL in DB
      if (!SUPABASE_DB_URL) {
        throw new Error("SUPABASE_DB_URL is required for DB-level unconfirmed email test");
      }

      const dbUnconfUser = await createAuthedUser(admin, "db-unconfirmed", true);
      const rawDbToken = `db-unconf-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { data: dbInv, error: dbInvErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: dbUnconfUser.email,
          role: "front_desk",
          token_hash: hashToken(rawDbToken),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(dbInvErr).toBeNull();
      createdInviteIds.push(dbInv!.id);

      const pg = new PgClient({
        connectionString: SUPABASE_DB_URL,
        ssl: { rejectUnauthorized: false },
      });
      await pg.connect();
      try {
        const res = await pg.query(
          "UPDATE auth.users SET email_confirmed_at = NULL WHERE id = $1 RETURNING email_confirmed_at",
          [dbUnconfUser.id]
        );
        expect(res.rowCount).toBe(1);
        expect(res.rows[0].email_confirmed_at).toBeNull();
      } finally {
        await pg.end();
      }

      const { error: dbOrgErr } = await dbUnconfUser.client!.rpc(
        "create_org_with_owner",
        {
          _org_name: `DB Unconf Org ${RUN_ID}`,
          _org_slug: `db-unconf-org-${RUN_ID}`.toLowerCase(),
          _property_name: "DB Unconf Prop",
          _property_code: "DU1",
          _timezone: "Asia/Kolkata",
          _currency_code: "INR",
        }
      );
      expect(dbOrgErr?.code).toBe("P0001");
      expect(dbOrgErr?.message).toMatch(
        /Email must be confirmed before creating an organization/i
      );

      const { error: dbAccErr } = await dbUnconfUser.client!.rpc(
        "accept_invitation",
        { _token: rawDbToken }
      );
      expect(dbAccErr?.code).toBe("P0001");
      expect(dbAccErr?.message).toMatch(
        /Email must be confirmed before accepting an invitation/i
      );
    });

    it("rejects an expired invitation (P0001)", async () => {
      const expTok = `exp-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { data: expInv, error: expInvErr } = await admin
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: outsider.email,
          role: "front_desk",
          token_hash: hashToken(expTok),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() - 60_000).toISOString(),
        })
        .select("id")
        .single();
      expect(expInvErr).toBeNull();
      createdInviteIds.push(expInv!.id);

      const { error: expAccErr } = await outsider.client.rpc("accept_invitation", {
        _token: expTok,
      });
      expect(expAccErr?.code).toBe("P0001");
      expect(expAccErr?.message).toMatch(/Invitation has expired/i);

      const { data: memCheck } = await admin
        .from("staff_memberships")
        .select("id")
        .eq("org_id", orgAId)
        .eq("user_id", outsider.id);
      expect(memCheck).toEqual([]);
    });

    it("allows owner to invite a second owner, guards last active owner, and does NOT restore a deactivated owner", async () => {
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

      // staff_invitations cannot be updated by authenticated callers (0002)
      const { data: adminUpdInv, error: adminUpdInvErr } = await aAdmin.client
        .from("staff_invitations")
        .update({ role: "org_admin" })
        .eq("org_id", orgAId)
        .eq("email", secondOwnerUser.email)
        .select("id");
      expect(adminUpdInvErr?.code).toBe("42501");
      expect(adminUpdInv).toBeNull();

      const { data: adminDelInv, error: adminDelInvErr } = await aAdmin.client
        .from("staff_invitations")
        .delete()
        .eq("org_id", orgAId)
        .eq("email", secondOwnerUser.email)
        .select("id");
      expect(adminDelInvErr).toBeNull();
      expect(adminDelInv).toEqual([]);

      const { data: ownerInvStillThere } = await admin
        .from("staff_invitations")
        .select("role, accepted_at")
        .eq("org_id", orgAId)
        .eq("email", secondOwnerUser.email)
        .single();
      expect(ownerInvStillThere).toEqual({ role: "owner", accepted_at: null });

      // Wrong email cannot accept
      const { error: wrongUserErr } = await outsider.client.rpc("accept_invitation", {
        _token: rawOwnerTok,
      });
      expect(wrongUserErr?.code).toBe("P0001");
      expect(wrongUserErr?.message).toMatch(/does not match/i);

      // Intended user accepts -> becomes active owner
      const { data: accData, error: accErr } = await secondOwnerUser.client.rpc(
        "accept_invitation",
        { _token: rawOwnerTok }
      );
      expect(accErr).toBeNull();
      expect(accData[0]).toEqual({
        out_org_id: orgAId,
        out_property_id: null,
        out_role: "owner",
      });

      // Active owner invited as org_admin keeps 'owner'
      const rawNoDowngradeTok = `nodown-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { error: noDownInvErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: secondOwnerUser.email,
          role: "org_admin",
          token_hash: hashToken(rawNoDowngradeTok),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(noDownInvErr).toBeNull();

      const { data: noDownData, error: noDownErr } =
        await secondOwnerUser.client.rpc("accept_invitation", {
          _token: rawNoDowngradeTok,
        });
      expect(noDownErr).toBeNull();
      expect(noDownData[0].out_role).toBe("owner");

      // Token reuse fails
      const { error: reuseErr } = await secondOwnerUser.client.rpc("accept_invitation", {
        _token: rawOwnerTok,
      });
      expect(reuseErr?.code).toBe("P0001");
      expect(reuseErr?.message).toMatch(/already been accepted/i);

      // Deactivate secondOwnerUser (allowed because aOwner is still active)
      const { error: deactSecondErr } = await aOwner.client
        .from("staff_memberships")
        .update({ is_active: false })
        .eq("org_id", orgAId)
        .eq("user_id", secondOwnerUser.id);
      expect(deactSecondErr).toBeNull();

      // Guard blocks deactivating, demoting, or deleting the last active owner (aOwner)
      const { error: lastDeactErr } = await aOwner.client
        .from("staff_memberships")
        .update({ is_active: false })
        .eq("org_id", orgAId)
        .eq("user_id", aOwner.id);
      expect(lastDeactErr?.code).toBe("P0001");
      expect(lastDeactErr?.message).toMatch(/last active owner/i);

      const { error: lastDemoteErr } = await aOwner.client
        .from("staff_memberships")
        .update({ role: "org_admin" })
        .eq("org_id", orgAId)
        .eq("user_id", aOwner.id);
      expect(lastDemoteErr?.code).toBe("P0001");
      expect(lastDemoteErr?.message).toMatch(/last active owner/i);

      const { error: lastDeleteErr } = await admin
        .from("staff_memberships")
        .delete()
        .eq("org_id", orgAId)
        .eq("user_id", aOwner.id);
      expect(lastDeleteErr?.code).toBe("P0001");
      expect(lastDeleteErr?.message).toMatch(/last active owner/i);

      const { data: aOwnerStillActive } = await admin
        .from("staff_memberships")
        .select("role, is_active")
        .eq("org_id", orgAId)
        .eq("user_id", aOwner.id)
        .single();
      expect(aOwnerStillActive).toEqual({ role: "owner", is_active: true });

      // Deactivated owner invited as org_admin must NOT be restored to owner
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

    it("serializes concurrent deactivation of two active owners so exactly one succeeds", async () => {
      const c1 = await createAuthedUser(admin, "conc-owner-1");
      const c2 = await createAuthedUser(admin, "conc-owner-2");

      const { data: concOrgData, error: concOrgErr } = await c1.client!.rpc(
        "create_org_with_owner",
        {
          _org_name: `Org Conc ${RUN_ID}`,
          _org_slug: `org-conc-${RUN_ID}`.toLowerCase(),
          _property_name: "Conc Prop",
          _property_code: "C1",
          _timezone: "Asia/Kolkata",
          _currency_code: "INR",
        }
      );
      expect(concOrgErr).toBeNull();
      const concOrgId = concOrgData[0].out_org_id as string;

      const concTok = `conc-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { error: concInvErr } = await c1.client!
        .from("staff_invitations")
        .insert({
          org_id: concOrgId,
          property_id: null,
          email: c2.email,
          role: "owner",
          token_hash: hashToken(concTok),
          invited_by: c1.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(concInvErr).toBeNull();

      const { error: concAccErr } = await c2.client!.rpc("accept_invitation", {
        _token: concTok,
      });
      expect(concAccErr).toBeNull();

      // Deactivate both owners concurrently
      const [r1, r2] = await Promise.all([
        c1.client!
          .from("staff_memberships")
          .update({ is_active: false })
          .eq("org_id", concOrgId)
          .eq("user_id", c1.id)
          .select("id"),
        c2.client!
          .from("staff_memberships")
          .update({ is_active: false })
          .eq("org_id", concOrgId)
          .eq("user_id", c2.id)
          .select("id"),
      ]);

      const successes = [r1, r2].filter((r) => r.error === null && r.data?.length === 1);
      const failures = [r1, r2].filter((r) => r.error !== null);

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].error?.code).toBe("P0001");
      expect(failures[0].error?.message).toMatch(/last active owner/i);

      const { data: activeOwners } = await admin
        .from("staff_memberships")
        .select("id, user_id")
        .eq("org_id", concOrgId)
        .eq("role", "owner")
        .eq("is_active", true);
      expect(activeOwners).toHaveLength(1);
    });
  });

  describe("5. Audit Log Immutability, App RPC & Trigger Generation", () => {
    it("blocks direct INSERT, UPDATE, and DELETE on audit_logs", async () => {
      const { error: directInsErr } = await aOwner.client.from("audit_logs").insert({
        org_id: orgAId,
        property_id: null,
        action: "forged",
        entity_type: "organizations",
      });
      expect(directInsErr?.code).toBe("42501");

      const { data: oneLog } = await admin
        .from("audit_logs")
        .select("id, action")
        .eq("org_id", orgAId)
        .limit(1)
        .single();

      // Even service_role is blocked by trg_audit_logs_immutable
      const { error: updErr } = await admin
        .from("audit_logs")
        .update({ action: "tampered" })
        .eq("id", oneLog!.id);
      expect(updErr?.code).toBe("P0001");
      expect(updErr?.message).toMatch(/immutable/i);

      const { error: delErr } = await admin
        .from("audit_logs")
        .delete()
        .eq("id", oneLog!.id);
      expect(delErr?.code).toBe("P0001");
      expect(delErr?.message).toMatch(/immutable/i);

      const { data: logCheck } = await admin
        .from("audit_logs")
        .select("id, action")
        .eq("id", oneLog!.id)
        .single();
      expect(logCheck).toEqual(oneLog);
    });

    it("writes app-level events via write_audit_log RPC with server-enforced actor_user_id", async () => {
      const eventAction = `app.test_event.${RUN_ID}`;
      const { data: logId, error: rpcErr } = await aPm1.client.rpc(
        "write_audit_log",
        {
          _org_id: orgAId,
          _property_id: propA1Id,
          _action: eventAction,
          _entity_type: "properties",
          _entity_id: propA1Id,
          _metadata: { source: "vitest" },
        }
      );
      expect(rpcErr).toBeNull();
      expect(logId).toMatch(/^[0-9a-f-]{36}$/i);

      const { data: row } = await admin
        .from("audit_logs")
        .select("org_id, property_id, actor_user_id, action, metadata")
        .eq("id", logId)
        .single();
      expect(row).toEqual({
        org_id: orgAId,
        property_id: propA1Id,
        actor_user_id: aPm1.id,
        action: eventAction,
        metadata: { source: "vitest" },
      });
    });

    it("writes audit_logs automatically via DB triggers with actor_user_id and before/after payloads", async () => {
      const delTok = `del-${RUN_ID}-${crypto.randomBytes(4).toString("hex")}`;
      const delEmail = `temp-del-${RUN_ID}@example.test`;
      const { data: tempInv, error: tempInvErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: delEmail,
          role: "front_desk",
          token_hash: hashToken(delTok),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(tempInvErr).toBeNull();

      const { error: delInvErr } = await aOwner.client
        .from("staff_invitations")
        .delete()
        .eq("id", tempInv!.id);
      expect(delInvErr).toBeNull();

      // properties: created & updated
      const { data: propLogs } = await admin
        .from("audit_logs")
        .select("action, entity_id, actor_user_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "properties")
        .eq("entity_id", propA1Id);
      const propCreated = propLogs?.find((l) => l.action === "properties.created");
      const propUpdated = propLogs?.find((l) => l.action === "properties.updated");
      expect(propCreated?.actor_user_id).toBe(aOwner.id);
      expect(propCreated?.metadata?.after?.code).toBe("A1");
      expect(propUpdated?.actor_user_id).toBe(aPm1.id);
      expect(propUpdated?.metadata?.before?.city).toBeNull();
      expect(propUpdated?.metadata?.after?.city).toBe("Mumbai");

      // staff_memberships: created & updated (aInactive deactivation)
      const { data: inactiveMem } = await admin
        .from("staff_memberships")
        .select("id")
        .eq("org_id", orgAId)
        .eq("user_id", aInactive.id)
        .single();
      const { data: staffLogs } = await admin
        .from("audit_logs")
        .select("action, actor_user_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "staff_memberships")
        .eq("entity_id", inactiveMem!.id);
      const staffCreated = staffLogs?.find((l) => l.action === "staff_memberships.created");
      const staffUpdated = staffLogs?.find((l) => l.action === "staff_memberships.updated");
      expect(staffCreated?.actor_user_id).toBe(aInactive.id);
      expect(staffCreated?.metadata?.after?.is_active).toBe(true);
      expect(staffUpdated?.actor_user_id).toBe(aOwner.id);
      expect(staffUpdated?.metadata?.before?.is_active).toBe(true);
      expect(staffUpdated?.metadata?.after?.is_active).toBe(false);

      // hotel_settings: created & updated
      const { data: setLogs } = await admin
        .from("audit_logs")
        .select("action, actor_user_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "hotel_settings")
        .eq("entity_id", propA1Id);
      const setCreated = setLogs?.find((l) => l.action === "hotel_settings.created");
      const setUpdated = setLogs?.find((l) => l.action === "hotel_settings.updated");
      expect(setCreated?.actor_user_id).toBe(aOwner.id);
      expect(setCreated?.metadata?.after?.property_id).toBe(propA1Id);
      expect(setUpdated?.actor_user_id).toBe(aPm1.id);
      expect(setUpdated?.metadata?.before?.check_in_time).toBeNull();
      expect(setUpdated?.metadata?.after?.check_in_time).toBe("14:00:00");

      // staff_invitations: created, updated (accepted), deleted
      const { data: tempInvLogs } = await admin
        .from("audit_logs")
        .select("action, actor_user_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "staff_invitations")
        .eq("entity_id", tempInv!.id);
      const tempInvCreated = tempInvLogs?.find(
        (l) => l.action === "staff_invitations.created"
      );
      const tempInvDeleted = tempInvLogs?.find(
        (l) => l.action === "staff_invitations.deleted"
      );
      expect(tempInvCreated?.actor_user_id).toBe(aOwner.id);
      expect(tempInvCreated?.metadata?.after?.email).toBe(delEmail);
      expect(tempInvDeleted?.actor_user_id).toBe(aOwner.id);
      expect(tempInvDeleted?.metadata?.before?.email).toBe(delEmail);

      const { data: allInvLogs } = await admin
        .from("audit_logs")
        .select("action, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "staff_invitations");
      const invUpdated = allInvLogs?.find(
        (l) =>
          l.action === "staff_invitations.updated" &&
          l.metadata?.before?.accepted_at === null &&
          l.metadata?.after?.accepted_at !== null
      );
      expect(invUpdated).toBeDefined();
      expect(JSON.stringify(allInvLogs)).not.toContain("token_hash");
    });
  });

  describe("6. Migration 0002 Staff & Invitation Hardening", () => {
    it("blocks authenticated from updating user_id, org_id, property_id, or created_at on staff_memberships (42501)", async () => {
      const { data: targetBefore } = await admin
        .from("staff_memberships")
        .select("id, user_id, org_id, property_id, role, is_active, created_at")
        .eq("org_id", orgAId)
        .eq("user_id", aFd1.id)
        .single();
      expect(targetBefore).not.toBeNull();

      const forbiddenPatches: Array<Record<string, unknown>> = [
        { user_id: outsider.id },
        { org_id: orgBId },
        { property_id: propA2Id },
        { created_at: "2020-01-01T00:00:00.000Z" },
      ];

      for (const patch of forbiddenPatches) {
        const { error } = await aOwner.client
          .from("staff_memberships")
          .update(patch)
          .eq("id", targetBefore!.id);
        expect(error?.code).toBe("42501");
      }

      const { data: targetAfter } = await admin
        .from("staff_memberships")
        .select("id, user_id, org_id, property_id, role, is_active, created_at")
        .eq("id", targetBefore!.id)
        .single();
      expect(targetAfter).toEqual(targetBefore);
    });

    it("blocks authenticated callers (including owner) from updating staff_invitations at all (42501)", async () => {
      const tok = `no-upd-${RUN_ID}-${crypto.randomBytes(8).toString("hex")}`;
      const { data: inv, error: insErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: `no-upd-${RUN_ID}@example.com`,
          role: "front_desk",
          token_hash: hashToken(tok),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id, role, accepted_at, email")
        .single();
      expect(insErr).toBeNull();
      createdInviteIds.push(inv!.id);

      const { error: ownerUpdErr } = await aOwner.client
        .from("staff_invitations")
        .update({ role: "housekeeping" })
        .eq("id", inv!.id);
      expect(ownerUpdErr?.code).toBe("42501");

      const { error: acceptTamperErr } = await aOwner.client
        .from("staff_invitations")
        .update({ accepted_at: new Date().toISOString() })
        .eq("id", inv!.id);
      expect(acceptTamperErr?.code).toBe("42501");

      const { data: invAfter } = await admin
        .from("staff_invitations")
        .select("id, role, accepted_at, email")
        .eq("id", inv!.id)
        .single();
      expect(invAfter).toEqual(inv);
    });

    it("blocks org_admin from deleting an owner invitation while owner can delete it, and lets org_admin delete non-owner invites", async () => {
      const ownerTok = `del-owner-${RUN_ID}-${crypto.randomBytes(8).toString("hex")}`;
      const { data: ownerInv, error: ownerInsErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: `del-owner-${RUN_ID}@example.com`,
          role: "owner",
          token_hash: hashToken(ownerTok),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(ownerInsErr).toBeNull();
      createdInviteIds.push(ownerInv!.id);

      const { data: adminDelRows, error: adminDelErr } = await aAdmin.client
        .from("staff_invitations")
        .delete()
        .eq("id", ownerInv!.id)
        .select("id");
      expect(adminDelErr).toBeNull();
      expect(adminDelRows).toEqual([]);

      const { data: stillPresent } = await admin
        .from("staff_invitations")
        .select("id")
        .eq("id", ownerInv!.id)
        .maybeSingle();
      expect(stillPresent?.id).toBe(ownerInv!.id);

      const { data: ownerDelRows, error: ownerDelErr } = await aOwner.client
        .from("staff_invitations")
        .delete()
        .eq("id", ownerInv!.id)
        .select("id");
      expect(ownerDelErr).toBeNull();
      expect(ownerDelRows).toEqual([{ id: ownerInv!.id }]);

      const adminTok = `del-admin-${RUN_ID}-${crypto.randomBytes(8).toString("hex")}`;
      const { data: fdInv, error: fdInsErr } = await aAdmin.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: `del-fd-${RUN_ID}@example.com`,
          role: "front_desk",
          token_hash: hashToken(adminTok),
          invited_by: aAdmin.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(fdInsErr).toBeNull();

      const { data: adminDelFdRows, error: adminDelFdErr } = await aAdmin.client
        .from("staff_invitations")
        .delete()
        .eq("id", fdInv!.id)
        .select("id");
      expect(adminDelFdErr).toBeNull();
      expect(adminDelFdRows).toEqual([{ id: fdInv!.id }]);
    });

    it("rejects staff_invitations inserts with mismatched invited_by, out-of-range expiry, accepted_at set, or invalid token_hash (42501)", async () => {
      const validHash = hashToken(`valid-${RUN_ID}`);
      const invalidCases: Array<{
        label: string;
        payload: {
          org_id: string;
          property_id: string;
          email: string;
          role: string;
          token_hash: string;
          invited_by: string;
          expires_at: string;
          accepted_at?: string;
        };
      }> = [
        {
          label: "wrong invited_by",
          payload: {
            org_id: orgAId,
            property_id: propA1Id,
            email: `bad-inviter-${RUN_ID}@example.com`,
            role: "front_desk",
            token_hash: validHash,
            invited_by: aAdmin.id,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
        },
        {
          label: "expiry in the past",
          payload: {
            org_id: orgAId,
            property_id: propA1Id,
            email: `bad-past-${RUN_ID}@example.com`,
            role: "front_desk",
            token_hash: validHash,
            invited_by: aOwner.id,
            expires_at: new Date(Date.now() - 60_000).toISOString(),
          },
        },
        {
          label: "expiry over 30 days",
          payload: {
            org_id: orgAId,
            property_id: propA1Id,
            email: `bad-31d-${RUN_ID}@example.com`,
            role: "front_desk",
            token_hash: validHash,
            invited_by: aOwner.id,
            expires_at: new Date(Date.now() + 31 * 86_400_000).toISOString(),
          },
        },
        {
          label: "accepted_at pre-populated",
          payload: {
            org_id: orgAId,
            property_id: propA1Id,
            email: `bad-acc-${RUN_ID}@example.com`,
            role: "front_desk",
            token_hash: validHash,
            invited_by: aOwner.id,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            accepted_at: new Date().toISOString(),
          },
        },
        {
          label: "token_hash uppercase hex",
          payload: {
            org_id: orgAId,
            property_id: propA1Id,
            email: `bad-upper-${RUN_ID}@example.com`,
            role: "front_desk",
            token_hash: validHash.toUpperCase(),
            invited_by: aOwner.id,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
        },
        {
          label: "token_hash too short",
          payload: {
            org_id: orgAId,
            property_id: propA1Id,
            email: `bad-short-${RUN_ID}@example.com`,
            role: "front_desk",
            token_hash: validHash.slice(0, 63),
            invited_by: aOwner.id,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
        },
      ];

      for (const c of invalidCases) {
        const { error } = await aOwner.client
          .from("staff_invitations")
          .insert(c.payload);
        expect(error?.code, c.label).toBe("42501");

        const { data: check } = await admin
          .from("staff_invitations")
          .select("id")
          .eq("org_id", orgAId)
          .eq("email", c.payload.email);
        expect(check, c.label).toEqual([]);
      }
    });

    it("blocks duplicate pending invites per (org, property, lower(email)) with 23505 and allows reinvite after delete", async () => {
      // 1. Org-wide (property_id IS NULL)
      const orgEmailUpper = `DupOrg-${RUN_ID}@Example.com`;
      const orgEmailLower = orgEmailUpper.toLowerCase();
      const { data: orgInv1, error: orgErr1 } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: orgEmailUpper,
          role: "org_admin",
          token_hash: hashToken(`dup-org-1-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(orgErr1).toBeNull();
      createdInviteIds.push(orgInv1!.id);

      const { error: orgErr2 } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: orgEmailLower,
          role: "org_admin",
          token_hash: hashToken(`dup-org-2-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(orgErr2?.code).toBe("23505");

      const { error: orgDelErr } = await aOwner.client
        .from("staff_invitations")
        .delete()
        .eq("id", orgInv1!.id);
      expect(orgDelErr).toBeNull();

      const { data: orgInv3, error: orgErr3 } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: orgEmailLower,
          role: "org_admin",
          token_hash: hashToken(`dup-org-3-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(orgErr3).toBeNull();
      createdInviteIds.push(orgInv3!.id);

      // 2. Property-scoped (property_id IS NOT NULL)
      const propEmailUpper = `DupProp-${RUN_ID}@Example.com`;
      const propEmailLower = propEmailUpper.toLowerCase();
      const { data: propInv1, error: propErr1 } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: propEmailUpper,
          role: "front_desk",
          token_hash: hashToken(`dup-prop-1-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(propErr1).toBeNull();
      createdInviteIds.push(propInv1!.id);

      const { error: propErr2 } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: propEmailLower,
          role: "housekeeping",
          token_hash: hashToken(`dup-prop-2-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        });
      expect(propErr2?.code).toBe("23505");

      const { error: propDelErr } = await aOwner.client
        .from("staff_invitations")
        .delete()
        .eq("id", propInv1!.id);
      expect(propDelErr).toBeNull();

      const { data: propInv3, error: propErr3 } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: propEmailLower,
          role: "housekeeping",
          token_hash: hashToken(`dup-prop-3-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(propErr3).toBeNull();
      createdInviteIds.push(propInv3!.id);
    });
  });

  describe("7. Granular Property-Manager, Invite Visibility & Deactivation Isolation", () => {
    it("prevents A1 property_manager from selecting owner/org_admin memberships, A2 memberships, or A2 invitations", async () => {
      const uFd2 = await createAuthedUser(admin, "a-fd2-read");
      const rawTokA2 = `fd2-read-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { data: fd2Inv, error: fd2InvErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA2Id,
          email: uFd2.email,
          role: "front_desk",
          token_hash: hashToken(rawTokA2),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(fd2InvErr).toBeNull();
      createdInviteIds.push(fd2Inv!.id);

      const { error: accFd2Err } = await uFd2.client!.rpc("accept_invitation", {
        _token: rawTokA2,
      });
      expect(accFd2Err).toBeNull();

      const { data: pendA2Inv, error: pendA2Err } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA2Id,
          email: `a2-pending-${RUN_ID}@example.com`,
          role: "housekeeping",
          token_hash: hashToken(`a2-pend-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(pendA2Err).toBeNull();
      createdInviteIds.push(pendA2Inv!.id);

      const { data: pendOrgInv, error: pendOrgErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: null,
          email: `org-pending-${RUN_ID}@example.com`,
          role: "org_admin",
          token_hash: hashToken(`org-pend-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(pendOrgErr).toBeNull();
      createdInviteIds.push(pendOrgInv!.id);

      // PM of A1 cannot SELECT owner or org_admin memberships
      const { data: pmMembers, error: pmMemErr } = await aPm1.client
        .from("staff_memberships")
        .select("id, role, property_id, user_id")
        .eq("org_id", orgAId);
      expect(pmMemErr).toBeNull();
      expect(pmMembers!.length).toBeGreaterThan(0);
      expect(
        pmMembers!.every(
          (m) =>
            m.property_id === propA1Id &&
            m.role !== "owner" &&
            m.role !== "org_admin"
        )
      ).toBe(true);

      const { data: pmAdminLookup } = await aPm1.client
        .from("staff_memberships")
        .select("id")
        .eq("org_id", orgAId)
        .in("role", ["owner", "org_admin"]);
      expect(pmAdminLookup).toEqual([]);

      // PM of A1 cannot SELECT A2 memberships
      const { data: pmA2MemLookup } = await aPm1.client
        .from("staff_memberships")
        .select("id")
        .eq("org_id", orgAId)
        .eq("property_id", propA2Id);
      expect(pmA2MemLookup).toEqual([]);

      // PM of A1 cannot SELECT A2 invitations or org-wide invitations
      const { data: pmA2InvLookup, error: pmInvErr } = await aPm1.client
        .from("staff_invitations")
        .select("id, property_id, role")
        .eq("org_id", orgAId)
        .eq("property_id", propA2Id);
      expect(pmInvErr).toBeNull();
      expect(pmA2InvLookup).toEqual([]);

      const { data: pmOrgInvLookup } = await aPm1.client
        .from("staff_invitations")
        .select("id")
        .eq("org_id", orgAId)
        .is("property_id", null);
      expect(pmOrgInvLookup).toEqual([]);
    });

    it("lets A1 property_manager change A1 front_desk to housekeeping, but blocks promoting to A2 property_manager or modifying A2 rows", async () => {
      const uFd2 = await createAuthedUser(admin, "a-fd2-upd");
      const rawTokA2 = `fd2-upd-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { data: fd2Inv, error: fd2InvErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA2Id,
          email: uFd2.email,
          role: "front_desk",
          token_hash: hashToken(rawTokA2),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(fd2InvErr).toBeNull();
      createdInviteIds.push(fd2Inv!.id);

      const { error: accFd2Err } = await uFd2.client!.rpc("accept_invitation", {
        _token: rawTokA2,
      });
      expect(accFd2Err).toBeNull();

      const { data: a1FdMem } = await admin
        .from("staff_memberships")
        .select("id, role")
        .eq("org_id", orgAId)
        .eq("user_id", aFd1.id)
        .single();
      expect(a1FdMem?.role).toBe("front_desk");

      // A1 PM CAN change A1 front_desk to housekeeping
      const { error: pmChangeErr } = await aPm1.client
        .from("staff_memberships")
        .update({ role: "housekeeping" })
        .eq("id", a1FdMem!.id);
      expect(pmChangeErr).toBeNull();

      const { data: a1AfterChange } = await admin
        .from("staff_memberships")
        .select("role")
        .eq("id", a1FdMem!.id)
        .single();
      expect(a1AfterChange?.role).toBe("housekeeping");

      // Restore A1 front_desk cleanly
      const { error: pmRestoreErr } = await aPm1.client
        .from("staff_memberships")
        .update({ role: "front_desk" })
        .eq("id", a1FdMem!.id);
      expect(pmRestoreErr).toBeNull();

      // Cannot move A1 member to A2 property_manager (blocked by column grant 42501)
      const { error: moveA2Err } = await aPm1.client
        .from("staff_memberships")
        .update({ role: "property_manager", property_id: propA2Id })
        .eq("id", a1FdMem!.id);
      expect(moveA2Err?.code).toBe("42501");

      // Cannot promote or deactivate an existing A2 member row
      const { data: a2MemBefore } = await admin
        .from("staff_memberships")
        .select("id, role, is_active, property_id")
        .eq("org_id", orgAId)
        .eq("user_id", uFd2.id)
        .single();

      const { data: pmUpdA2Mem, error: pmUpdA2MemErr } = await aPm1.client
        .from("staff_memberships")
        .update({ role: "property_manager" })
        .eq("id", a2MemBefore!.id)
        .select("id");
      expect(pmUpdA2MemErr).toBeNull();
      expect(pmUpdA2Mem).toEqual([]);

      const { data: a2MemAfter } = await admin
        .from("staff_memberships")
        .select("id, role, is_active, property_id")
        .eq("id", a2MemBefore!.id)
        .single();
      expect(a2MemAfter).toEqual(a2MemBefore);

      // Cannot update A2 property row or delete an A2 invitation
      const { data: a2PropBefore } = await admin
        .from("properties")
        .select("name, city")
        .eq("id", propA2Id)
        .single();

      const { data: pmUpdA2Prop, error: pmUpdA2PropErr } = await aPm1.client
        .from("properties")
        .update({ city: "Chennai" })
        .eq("id", propA2Id)
        .select("id");
      expect(pmUpdA2PropErr).toBeNull();
      expect(pmUpdA2Prop).toEqual([]);

      const { data: a2PropAfter } = await admin
        .from("properties")
        .select("name, city")
        .eq("id", propA2Id)
        .single();
      expect(a2PropAfter).toEqual(a2PropBefore);

      const { data: a2PendInv } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA2Id,
          email: `a2-nodel-${RUN_ID}@example.com`,
          role: "front_desk",
          token_hash: hashToken(`a2-nodel-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      createdInviteIds.push(a2PendInv!.id);

      const { data: pmDelA2Inv, error: pmDelA2InvErr } = await aPm1.client
        .from("staff_invitations")
        .delete()
        .eq("id", a2PendInv!.id)
        .select("id");
      expect(pmDelA2InvErr).toBeNull();
      expect(pmDelA2Inv).toEqual([]);
    });

    it("blocks front_desk, housekeeping, and accounting from selecting any staff_invitations rows", async () => {
      const { data: a1PendInv, error: insErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: `a1-hidden-${RUN_ID}@example.com`,
          role: "front_desk",
          token_hash: hashToken(`a1-hidden-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(insErr).toBeNull();
      createdInviteIds.push(a1PendInv!.id);

      for (const opClient of [aFd1.client, aHk1.client, aAcc1.client]) {
        const { data: allRows, error: allErr } = await opClient
          .from("staff_invitations")
          .select("id");
        expect(allErr).toBeNull();
        expect(allRows).toEqual([]);

        const { data: orgRows, error: orgErr } = await opClient
          .from("staff_invitations")
          .select("id")
          .eq("org_id", orgAId);
        expect(orgErr).toBeNull();
        expect(orgRows).toEqual([]);

        const { data: propRows, error: propErr } = await opClient
          .from("staff_invitations")
          .select("id")
          .eq("property_id", propA1Id);
        expect(propErr).toBeNull();
        expect(propRows).toEqual([]);
      }
    });

    it("revokes all org/property/peer reads immediately once a member is deactivated", async () => {
      const uTarget = await createAuthedUser(admin, "a-deact-read");
      const rawTok = `deact-read-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
      const { data: inv, error: invErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: uTarget.email,
          role: "front_desk",
          token_hash: hashToken(rawTok),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        })
        .select("id")
        .single();
      expect(invErr).toBeNull();
      createdInviteIds.push(inv!.id);

      const { error: accErr } = await uTarget.client!.rpc("accept_invitation", {
        _token: rawTok,
      });
      expect(accErr).toBeNull();

      // Before deactivation: active member CAN read org, assigned property, settings, and peer profiles
      const { data: orgBefore } = await uTarget.client!
        .from("organizations")
        .select("id")
        .eq("id", orgAId);
      expect(orgBefore).toHaveLength(1);

      const { data: propBefore } = await uTarget.client!
        .from("properties")
        .select("id")
        .eq("id", propA1Id);
      expect(propBefore).toHaveLength(1);

      const { data: setBefore } = await uTarget.client!
        .from("hotel_settings")
        .select("property_id")
        .eq("property_id", propA1Id);
      expect(setBefore).toHaveLength(1);

      const { data: peerProfBefore } = await uTarget.client!
        .from("profiles")
        .select("id")
        .neq("id", uTarget.id);
      expect(peerProfBefore!.length).toBeGreaterThan(0);

      // Deactivate membership
      const { data: deactMem, error: deactErr } = await aOwner.client
        .from("staff_memberships")
        .update({ is_active: false })
        .eq("org_id", orgAId)
        .eq("user_id", uTarget.id)
        .select("id, is_active")
        .single();
      expect(deactErr).toBeNull();
      expect(deactMem?.is_active).toBe(false);

      // After deactivation: cannot read org, properties, hotel_settings, invites, audit logs, peer profiles, or other memberships
      const { data: orgAfter } = await uTarget.client!
        .from("organizations")
        .select("id");
      expect(orgAfter).toEqual([]);

      const { data: propAfter } = await uTarget.client!
        .from("properties")
        .select("id");
      expect(propAfter).toEqual([]);

      const { data: setAfter } = await uTarget.client!
        .from("hotel_settings")
        .select("property_id");
      expect(setAfter).toEqual([]);

      const { data: invAfter } = await uTarget.client!
        .from("staff_invitations")
        .select("id");
      expect(invAfter).toEqual([]);

      const { data: logAfter } = await uTarget.client!
        .from("audit_logs")
        .select("id");
      expect(logAfter).toEqual([]);

      const { data: peerProfAfter } = await uTarget.client!
        .from("profiles")
        .select("id")
        .neq("id", uTarget.id);
      expect(peerProfAfter).toEqual([]);

      const { data: otherMemAfter } = await uTarget.client!
        .from("staff_memberships")
        .select("id")
        .neq("user_id", uTarget.id);
      expect(otherMemAfter).toEqual([]);

      const { error: auditWriteErr } = await uTarget.client!.rpc("write_audit_log", {
        _org_id: orgAId,
        _property_id: propA1Id,
        _action: "deactivated.attempt",
        _entity_type: "properties",
      });
      expect(auditWriteErr?.code).toBe("P0001");
      expect(auditWriteErr?.message).toMatch(/Not an active member/i);
    });
  });

  describe("8. Migration 0003 Settings, Properties & Audit Hardening", () => {
    it("sets hotel_settings.updated_by from auth.uid() on update and insert", async () => {
      const { error: pmUpdErr } = await aPm1.client
        .from("hotel_settings")
        .update({ legal_name: `Prop A1 PM Legal ${RUN_ID}` })
        .eq("property_id", propA1Id);
      expect(pmUpdErr).toBeNull();

      const { data: afterPm } = await admin
        .from("hotel_settings")
        .select("updated_by")
        .eq("property_id", propA1Id)
        .single();
      expect(afterPm?.updated_by).toBe(aPm1.id);

      const { error: ownerUpdErr } = await aOwner.client
        .from("hotel_settings")
        .update({ legal_name: `Prop A1 Owner Legal ${RUN_ID}` })
        .eq("property_id", propA1Id);
      expect(ownerUpdErr).toBeNull();

      const { data: afterOwner } = await admin
        .from("hotel_settings")
        .select("updated_by")
        .eq("property_id", propA1Id)
        .single();
      expect(afterOwner?.updated_by).toBe(aOwner.id);

      // Forged updated_by on INSERT is overwritten with auth.uid()
      const { data: tempProp } = await aOwner.client
        .from("properties")
        .insert({
          org_id: orgAId,
          name: "Temp Prop",
          code: `TMP_${RUN_ID.slice(-4)}`,
          timezone: "Asia/Kolkata",
          currency_code: "INR",
        })
        .select("id")
        .single();

      const { error: forgedInsErr } = await aOwner.client
        .from("hotel_settings")
        .insert({
          property_id: tempProp!.id,
          org_id: orgAId,
          updated_by: outsider.id,
        });
      expect(forgedInsErr).toBeNull();

      const { data: insCheck } = await admin
        .from("hotel_settings")
        .select("updated_by")
        .eq("property_id", tempProp!.id)
        .single();
      expect(insCheck?.updated_by).toBe(aOwner.id);
    });

    it("rejects a forged updated_by from an authenticated user on hotel_settings (42501)", async () => {
      const { error: forgedUpdErr } = await aOwner.client
        .from("hotel_settings")
        .update({ updated_by: aPm1.id })
        .eq("property_id", propA1Id);
      expect(forgedUpdErr?.code).toBe("42501");
    });

    it("restricts properties is_active to owner/org_admin and locks code, timezone, and currency_code for everyone", async () => {
      // PM cannot change is_active (P0001) or code/timezone/currency_code (42501)
      const { error: pmDeactErr } = await aPm1.client
        .from("properties")
        .update({ is_active: false })
        .eq("id", propA1Id);
      expect(pmDeactErr?.code).toBe("P0001");
      expect(pmDeactErr?.message).toMatch(/Only an organization owner or org_admin/i);

      for (const patch of [
        { code: "HACK" },
        { timezone: "UTC" },
        { currency_code: "USD" },
      ] as Array<Record<string, unknown>>) {
        const { error } = await aPm1.client
          .from("properties")
          .update(patch)
          .eq("id", propA1Id);
        expect(error?.code).toBe("42501");
      }

      // Even service_role/admin cannot mutate code, timezone, or currency_code (P0001)
      for (const [col, patch] of [
        ["code", { code: "ADM1" }],
        ["timezone", { timezone: "UTC" }],
        ["currency_code", { currency_code: "USD" }],
      ] as Array<[string, Record<string, unknown>]>) {
        const { error } = await admin
          .from("properties")
          .update(patch)
          .eq("id", propA1Id);
        expect(error?.code, `admin immutable ${col}`).toBe("P0001");
        expect(error?.message, `admin msg ${col}`).toMatch(
          new RegExp(`${col} is immutable on properties`, "i")
        );
      }

      // org_admin CAN deactivate A2 while A1 remains active, then reactivate it
      const { error: deactA2Err } = await aAdmin.client
        .from("properties")
        .update({ is_active: false })
        .eq("id", propA2Id);
      expect(deactA2Err).toBeNull();

      const { error: reactA2Err } = await aAdmin.client
        .from("properties")
        .update({ is_active: true })
        .eq("id", propA2Id);
      expect(reactA2Err).toBeNull();
    });

    it("blocks deactivating the last active property of an org, including concurrent deactivations", async () => {
      const uSolo = await createAuthedUser(admin, "prop-solo");
      const { data: soloOrgData, error: soloErr } = await uSolo.client!.rpc(
        "create_org_with_owner",
        {
          _org_name: `Solo Org ${RUN_ID}`,
          _org_slug: `solo-org-${RUN_ID}`.toLowerCase(),
          _property_name: "Solo Property",
          _property_code: "SOLO",
          _timezone: "Asia/Kolkata",
          _currency_code: "INR",
        }
      );
      expect(soloErr).toBeNull();
      const soloPropId = soloOrgData[0].out_property_id;

      const { error: lastPropErr } = await uSolo.client!
        .from("properties")
        .update({ is_active: false })
        .eq("id", soloPropId);
      expect(lastPropErr?.code).toBe("P0001");
      expect(lastPropErr?.message).toMatch(/last active property/i);

      const { data: soloCheck } = await admin
        .from("properties")
        .select("is_active")
        .eq("id", soloPropId)
        .single();
      expect(soloCheck?.is_active).toBe(true);

      // Concurrent deactivation of two active properties: exactly one must succeed
      const uConc = await createAuthedUser(admin, "prop-conc");
      const { data: concOrgData, error: concOrgErr } = await uConc.client!.rpc(
        "create_org_with_owner",
        {
          _org_name: `Conc Prop Org ${RUN_ID}`,
          _org_slug: `conc-prop-${RUN_ID}`.toLowerCase(),
          _property_name: "Conc P1",
          _property_code: "CP1",
          _timezone: "Asia/Kolkata",
          _currency_code: "INR",
        }
      );
      expect(concOrgErr).toBeNull();
      const concOrgId = concOrgData[0].out_org_id;
      const concP1Id = concOrgData[0].out_property_id;

      const { data: concP2, error: concP2Err } = await uConc.client!
        .from("properties")
        .insert({
          org_id: concOrgId,
          name: "Conc P2",
          code: "CP2",
          timezone: "Asia/Kolkata",
          currency_code: "INR",
        })
        .select("id")
        .single();
      expect(concP2Err).toBeNull();

      const [r1, r2] = await Promise.all([
        uConc.client!
          .from("properties")
          .update({ is_active: false })
          .eq("id", concP1Id),
        uConc.client!
          .from("properties")
          .update({ is_active: false })
          .eq("id", concP2!.id),
      ]);

      const successes = [r1, r2].filter((r) => !r.error);
      const failures = [r1, r2].filter((r) => r.error);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].error?.code).toBe("P0001");
      expect(failures[0].error?.message).toMatch(/last active property/i);

      const { data: remainingActive } = await admin
        .from("properties")
        .select("id")
        .eq("org_id", concOrgId)
        .eq("is_active", true);
      expect(remainingActive).toHaveLength(1);
    });

    it("enforces org_id and property_id immutability on hotel_settings", async () => {
      // authenticated rejected by column grants (42501)
      const { error: authOrgErr } = await aOwner.client
        .from("hotel_settings")
        .update({ org_id: orgBId })
        .eq("property_id", propA1Id);
      expect(authOrgErr?.code).toBe("42501");

      const { error: authPropErr } = await aOwner.client
        .from("hotel_settings")
        .update({ property_id: propA2Id })
        .eq("property_id", propA1Id);
      expect(authPropErr?.code).toBe("42501");

      // service_role/admin trigger enforces immutability (P0001)
      const { error: orgImmErr } = await admin
        .from("hotel_settings")
        .update({ org_id: orgBId })
        .eq("property_id", propA1Id);
      expect(orgImmErr?.code).toBe("P0001");
      expect(orgImmErr?.message).toMatch(/org_id is immutable on hotel_settings/i);

      const { error: propImmErr } = await admin
        .from("hotel_settings")
        .update({ property_id: crypto.randomUUID() })
        .eq("property_id", propA1Id);
      expect(propImmErr?.code).toBe("P0001");
      expect(propImmErr?.message).toMatch(/property_id is immutable on hotel_settings/i);
    });

    it("writes exactly one hotel_settings.prefix_changed audit row with before/after on prefix edit, and none on non-prefix edits", async () => {
      const { data: beforeNonPrefixLogs } = await admin
        .from("audit_logs")
        .select("id")
        .eq("org_id", orgAId)
        .eq("entity_id", propA2Id)
        .eq("action", "hotel_settings.prefix_changed");
      const initialCount = beforeNonPrefixLogs?.length ?? 0;

      // Non-prefix edit writes NO prefix_changed row
      const { error: nonPrefixErr } = await aOwner.client
        .from("hotel_settings")
        .update({ check_in_time: "15:00:00", legal_name: `NonPrefix ${RUN_ID}` })
        .eq("property_id", propA2Id);
      expect(nonPrefixErr).toBeNull();

      const { data: afterNonPrefixLogs } = await admin
        .from("audit_logs")
        .select("id")
        .eq("org_id", orgAId)
        .eq("entity_id", propA2Id)
        .eq("action", "hotel_settings.prefix_changed");
      expect(afterNonPrefixLogs).toHaveLength(initialCount);

      // Prefix edit writes EXACTLY ONE prefix_changed row with before/after
      const { error: prefixErr } = await aOwner.client
        .from("hotel_settings")
        .update({ invoice_prefix: "A2-INV", receipt_prefix: "A2-RCP" })
        .eq("property_id", propA2Id);
      expect(prefixErr).toBeNull();

      const { data: afterPrefixLogs } = await admin
        .from("audit_logs")
        .select("id, actor_user_id, property_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_id", propA2Id)
        .eq("action", "hotel_settings.prefix_changed")
        .order("created_at", { ascending: false });

      expect(afterPrefixLogs).toHaveLength(initialCount + 1);
      const latest = afterPrefixLogs![0];
      expect(latest.actor_user_id).toBe(aOwner.id);
      expect(latest.property_id).toBe(propA2Id);
      expect(latest.metadata).toEqual({
        before: { invoice_prefix: null, receipt_prefix: null },
        after: { invoice_prefix: "A2-INV", receipt_prefix: "A2-RCP" },
      });
    });

    it("restricts organizations UPDATE to name only, blocking slug, created_at, and id (42501)", async () => {
      const { data: orgBefore } = await admin
        .from("organizations")
        .select("id, name, slug, created_at")
        .eq("id", orgAId)
        .single();

      for (const patch of [
        { slug: `hijack-${RUN_ID}` },
        { created_at: "2020-01-01T00:00:00.000Z" },
        { id: crypto.randomUUID() },
      ] as Array<Record<string, unknown>>) {
        const { error } = await aOwner.client
          .from("organizations")
          .update(patch)
          .eq("id", orgAId);
        expect(error?.code).toBe("42501");
      }

      const newOrgName = `Org A Renamed ${RUN_ID}`;
      const { error: okNameErr } = await aOwner.client
        .from("organizations")
        .update({ name: newOrgName })
        .eq("id", orgAId);
      expect(okNameErr).toBeNull();

      const { data: orgAfter } = await admin
        .from("organizations")
        .select("id, name, slug, created_at")
        .eq("id", orgAId)
        .single();
      expect(orgAfter).toEqual({
        id: orgBefore!.id,
        name: newOrgName,
        slug: orgBefore!.slug,
        created_at: orgBefore!.created_at,
      });
    });

    it("pins staff_invitations.created_at to now() on insert so callers cannot backdate it", async () => {
      const backdated = "2020-01-01T00:00:00.000Z";
      const { data: inv, error: insErr } = await aOwner.client
        .from("staff_invitations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          email: `pin-ts-${RUN_ID}@example.com`,
          role: "front_desk",
          token_hash: hashToken(`pin-ts-${RUN_ID}`),
          invited_by: aOwner.id,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          created_at: backdated,
        })
        .select("id, created_at")
        .single();

      expect(insErr).toBeNull();
      createdInviteIds.push(inv!.id);
      expect(new Date(inv!.created_at).getTime()).toBeGreaterThan(
        Date.now() - 60_000
      );
      expect(inv!.created_at.slice(0, 4)).not.toBe("2020");
    });

    it("enforces all 0003 CHECK constraints (23514) across organizations, hotel_settings, and properties", async () => {
      const { error: orgLenErr } = await aOwner.client
        .from("organizations")
        .update({ name: "O".repeat(121) })
        .eq("id", orgAId);
      expect(orgLenErr?.code).toBe("23514");

      const invalidSettingsCases: Array<[string, Record<string, unknown>]> = [
        ["bad gstin", { gstin: "INVALID-GSTIN" }],
        ["lowercase gstin", { gstin: "27aabcu9603r1zm" }],
        ["lowercase invoice_prefix", { invoice_prefix: "inv-01" }],
        ["overlong invoice_prefix", { invoice_prefix: "INV01234567890123" }],
        ["lowercase receipt_prefix", { receipt_prefix: "rcp-01" }],
        ["bad date_format", { date_format: "YYYY/MM/DD" }],
        ["overlong legal_name", { legal_name: "L".repeat(151) }],
      ];

      for (const [label, patch] of invalidSettingsCases) {
        const { error } = await aOwner.client
          .from("hotel_settings")
          .update(patch)
          .eq("property_id", propA2Id);
        expect(error?.code, label).toBe("23514");
      }

      // Valid GSTIN & clearing GSTIN to NULL succeed
      const { error: validGstinErr } = await aOwner.client
        .from("hotel_settings")
        .update({ gstin: "27AABCU9603R1ZM" })
        .eq("property_id", propA2Id);
      expect(validGstinErr).toBeNull();

      // 3-letter country code rejected by char(2) type constraint (22001); bad 2-letter hits CHECK (23514)
      const { error: cc3Err } = await aOwner.client
        .from("properties")
        .update({ country_code: "IND" })
        .eq("id", propA2Id);
      expect(cc3Err?.code).toBe("22001");

      const invalidPropCases: Array<[string, Record<string, unknown>]> = [
        ["lowercase country_code", { country_code: "in" }],
        ["bad email", { email: "not-an-email" }],
        ["overlong email", { email: `${"a".repeat(250)}@b.in` }],
        ["overlong name", { name: "N".repeat(121) }],
        ["overlong address_line1", { address_line1: "A".repeat(201) }],
        ["overlong city", { city: "C".repeat(101) }],
        ["overlong state", { state: "S".repeat(101) }],
        ["overlong postal_code", { postal_code: "P".repeat(21) }],
        ["overlong phone", { phone: "1".repeat(31) }],
      ];

      for (const [label, patch] of invalidPropCases) {
        const { error } = await aOwner.client
          .from("properties")
          .update(patch)
          .eq("id", propA2Id);
        expect(error?.code, label).toBe("23514");
      }
    });
  });
});
