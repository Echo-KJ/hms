import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error(
    "Missing NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY in .env.test.local"
  );
}

const PASSWORD = "TestPassword!2026";
const RUN_ID = `p2a-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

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
  label: string
): Promise<{ id: string; email: string; client: SupabaseClient }> {
  const email = `rls-${RUN_ID}-${label}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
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
    throw new Error(`Failed signing in user ${label}: ${signInError.message}`);
  }

  return { id: data.user.id, email, client };
}

describe("Phase 2a Room Inventory RLS, RBAC, Triggers & Concurrency", () => {
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const anon = makeAnonClient();

  let orgAId: string;
  let propA1Id: string;
  let propA2Id: string;
  let propAInactiveId: string;

  let orgBId: string;
  let propB1Id: string;

  let rtA1DeluxeId: string;
  let rtA1InactiveId: string;
  let rtA2StdId: string;
  let rtB1StdId: string;

  let roomA101Id: string;
  let roomA201Id: string;
  let roomB101Id: string;

  let aOwner: { id: string; email: string; client: SupabaseClient };
  let aAdmin: { id: string; email: string; client: SupabaseClient };
  let aPm1: { id: string; email: string; client: SupabaseClient };
  let aFd1: { id: string; email: string; client: SupabaseClient };
  let aHk1: { id: string; email: string; client: SupabaseClient };
  let aAcc1: { id: string; email: string; client: SupabaseClient };
  let aPm2: { id: string; email: string; client: SupabaseClient };
  let aInactive: { id: string; email: string; client: SupabaseClient };
  let bOwner: { id: string; email: string; client: SupabaseClient };
  let outsider: { id: string; email: string; client: SupabaseClient };

  beforeAll(async () => {
    aOwner = await createAuthedUser(admin, "a-owner");
    aAdmin = await createAuthedUser(admin, "a-admin");
    aPm1 = await createAuthedUser(admin, "a-pm1");
    aFd1 = await createAuthedUser(admin, "a-fd1");
    aHk1 = await createAuthedUser(admin, "a-hk1");
    aAcc1 = await createAuthedUser(admin, "a-acc1");
    aPm2 = await createAuthedUser(admin, "a-pm2");
    aInactive = await createAuthedUser(admin, "a-inactive");
    bOwner = await createAuthedUser(admin, "b-owner");
    outsider = await createAuthedUser(admin, "outsider");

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

    const { data: propInact, error: propInactErr } = await aOwner.client
      .from("properties")
      .insert({
        org_id: orgAId,
        name: "Property A Inactive",
        code: "A3",
        timezone: "Asia/Kolkata",
        currency_code: "INR",
      })
      .select("id")
      .single();
    expect(propInactErr).toBeNull();
    propAInactiveId = propInact!.id;

    const { error: deactPropErr } = await aOwner.client
      .from("properties")
      .update({ is_active: false })
      .eq("id", propAInactiveId);
    expect(deactPropErr).toBeNull();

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

    const inviteAndAccept = async (
      invitee: { email: string; client: SupabaseClient },
      role: string,
      propertyId: string | null
    ) => {
      const rawToken = `tok-${RUN_ID}-${crypto.randomBytes(8).toString("hex")}`;
      const { error: invErr } = await aOwner.client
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

    await inviteAndAccept(aAdmin, "org_admin", null);
    await inviteAndAccept(aPm1, "property_manager", propA1Id);
    await inviteAndAccept(aFd1, "front_desk", propA1Id);
    await inviteAndAccept(aHk1, "housekeeping", propA1Id);
    await inviteAndAccept(aAcc1, "accounting", propA1Id);
    await inviteAndAccept(aPm2, "property_manager", propA2Id);
    await inviteAndAccept(aInactive, "front_desk", propA1Id);

    const { error: deactUserErr } = await aOwner.client
      .from("staff_memberships")
      .update({ is_active: false })
      .eq("org_id", orgAId)
      .eq("user_id", aInactive.id);
    expect(deactUserErr).toBeNull();

    // Seed baseline room types & rooms
    const { data: rtA1, error: rtA1Err } = await aPm1.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "DLX",
        name: "Deluxe Room",
        base_occupancy: 2,
        max_occupancy: 3,
        max_adults: 2,
        max_children: 1,
        base_rate_paise: 450000,
        extra_adult_rate_paise: 100000,
        extra_child_rate_paise: 50000,
        amenities: ["AC", "WiFi", "Breakfast"],
      })
      .select("id")
      .single();
    expect(rtA1Err).toBeNull();
    rtA1DeluxeId = rtA1!.id;

    const { data: rtInact, error: rtInactErr } = await aPm1.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "OLD",
        name: "Legacy Type",
        base_rate_paise: 200000,
      })
      .select("id")
      .single();
    expect(rtInactErr).toBeNull();
    rtA1InactiveId = rtInact!.id;

    const { error: rtDeactErr } = await aPm1.client
      .from("room_types")
      .update({ is_active: false })
      .eq("id", rtA1InactiveId);
    expect(rtDeactErr).toBeNull();

    const { data: rtA2, error: rtA2Err } = await aPm2.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA2Id,
        code: "STD",
        name: "Standard A2",
        base_rate_paise: 300000,
      })
      .select("id")
      .single();
    expect(rtA2Err).toBeNull();
    rtA2StdId = rtA2!.id;

    const { data: rtB1, error: rtB1Err } = await bOwner.client
      .from("room_types")
      .insert({
        org_id: orgBId,
        property_id: propB1Id,
        code: "STD",
        name: "Standard B1",
        base_rate_paise: 350000,
      })
      .select("id")
      .single();
    expect(rtB1Err).toBeNull();
    rtB1StdId = rtB1!.id;

    const { data: rA101, error: rA101Err } = await aPm1.client
      .from("rooms")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: "101",
        floor: "1",
        wing: "Main",
        status: "dirty",
      })
      .select("id")
      .single();
    expect(rA101Err).toBeNull();
    roomA101Id = rA101!.id;

    const { data: rA201, error: rA201Err } = await aPm2.client
      .from("rooms")
      .insert({
        org_id: orgAId,
        property_id: propA2Id,
        room_type_id: rtA2StdId,
        room_number: "201",
        floor: "2",
      })
      .select("id")
      .single();
    expect(rA201Err).toBeNull();
    roomA201Id = rA201!.id;

    const { data: rB101, error: rB101Err } = await bOwner.client
      .from("rooms")
      .insert({
        org_id: orgBId,
        property_id: propB1Id,
        room_type_id: rtB1StdId,
        room_number: "B101",
        floor: "1",
      })
      .select("id")
      .single();
    expect(rB101Err).toBeNull();
    roomB101Id = rB101!.id;
  });

  describe("1. Anon, Column-Level Grants & Immutability", () => {
    it("blocks anon on all 4 Phase 2a tables and all new RPCs/helpers (42501)", async () => {
      const targets = [
        { table: "room_types", col: "id", val: rtA1DeluxeId, upd: { name: "Hack" } },
        { table: "rooms", col: "id", val: roomA101Id, upd: { notes: "Hack" } },
        { table: "room_status_logs", col: "room_id", val: roomA101Id, upd: { note: "Hack" } },
        { table: "room_allocations", col: "room_id", val: roomA101Id, upd: { status: "released" } },
      ] as const;

      for (const { table, col, val, upd } of targets) {
        const { error: selErr } = await anon.from(table).select("*").limit(1);
        expect(selErr?.code, `anon SELECT ${table}`).toBe("42501");

        const { error: insErr } = await anon.from(table).insert({});
        expect(insErr?.code, `anon INSERT ${table}`).toBe("42501");

        const { error: updErr } = await anon.from(table).update(upd).eq(col, val);
        expect(updErr?.code, `anon UPDATE ${table}`).toBe("42501");

        const { error: delErr } = await anon.from(table).delete().eq(col, val);
        expect(delErr?.code, `anon DELETE ${table}`).toBe("42501");
      }

      const rpcCalls: Array<[string, Record<string, unknown>]> = [
        ["is_valid_amenities", { _val: ["WiFi"] }],
        ["get_property_access_role", { _org_id: orgAId, _property_id: propA1Id }],
        [
          "transition_room_status",
          { _room_id: roomA101Id, _expected_status: "dirty", _to_status: "cleaning" },
        ],
        [
          "bulk_create_rooms",
          {
            _property_id: propA1Id,
            _room_type_id: rtA1DeluxeId,
            _start_number: 500,
            _end_number: 501,
          },
        ],
      ];

      for (const [fn, args] of rpcCalls) {
        const { error } = await anon.rpc(fn, args);
        expect(error?.code, `anon RPC ${fn}`).toBe("42501");
      }
    });

    it("enforces column-level INSERT grants on room_types, rooms, and room_allocations (42501)", async () => {
      const { error: rtColErr } = await aOwner.client.from("room_types").insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "HACK1",
        name: "Hack",
        base_rate_paise: 100000,
        is_active: false,
      });
      expect(rtColErr?.code).toBe("42501");

      const { error: rtUpdatedByErr } = await aOwner.client.from("room_types").insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "HACK2",
        name: "Hack",
        base_rate_paise: 100000,
        updated_by: aPm1.id,
      });
      expect(rtUpdatedByErr?.code).toBe("42501");

      const { error: roomColErr } = await aOwner.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: "998",
        is_active: false,
      });
      expect(roomColErr?.code).toBe("42501");

      const { error: roomTsErr } = await aOwner.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: "999",
        created_at: "2020-01-01T00:00:00Z",
      });
      expect(roomTsErr?.code).toBe("42501");

      const { error: roomUpdatedByErr } = await aOwner.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: "997",
        updated_by: aPm1.id,
      });
      expect(roomUpdatedByErr?.code).toBe("42501");

      const startsAt = new Date(Date.now() + 3600_000).toISOString();
      const endsAt = new Date(Date.now() + 7200_000).toISOString();
      const { error: allocColErr } = await aOwner.client.from("room_allocations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA101Id,
        kind: "block",
        block_type: "out_of_service",
        starts_at: startsAt,
        ends_at: endsAt,
        reason: "Forge creator",
        created_by: aPm1.id,
      });
      expect(allocColErr?.code).toBe("42501");
    });

    it("blocks direct UPDATE of rooms.status for every role (42501) and preserves room_types.code immutability", async () => {
      const roles = [
        { label: "owner", client: aOwner.client },
        { label: "org_admin", client: aAdmin.client },
        { label: "property_manager", client: aPm1.client },
        { label: "front_desk", client: aFd1.client },
        { label: "housekeeping", client: aHk1.client },
        { label: "accounting", client: aAcc1.client },
      ];

      for (const { label, client } of roles) {
        const { error } = await client
          .from("rooms")
          .update({ status: "available" })
          .eq("id", roomA101Id);
        expect(error?.code, `direct UPDATE rooms.status by ${label}`).toBe("42501");
      }

      const { data: roomCheck } = await admin
        .from("rooms")
        .select("status")
        .eq("id", roomA101Id)
        .single();
      expect(roomCheck?.status).toBe("dirty");

      const { error: codeMutErr } = await aOwner.client
        .from("room_types")
        .update({ code: "MUTATED" })
        .eq("id", rtA1DeluxeId);
      expect(codeMutErr?.code).toBe("42501");

      const { error: rtOrgErr } = await aOwner.client
        .from("room_types")
        .update({ org_id: orgBId })
        .eq("id", rtA1DeluxeId);
      expect(rtOrgErr?.code).toBe("42501");

      const { error: roomOrgErr } = await aOwner.client
        .from("rooms")
        .update({ org_id: orgBId })
        .eq("id", roomA101Id);
      expect(roomOrgErr?.code).toBe("42501");

      const { error: logInsErr } = await aOwner.client.from("room_status_logs").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA101Id,
        from_status: "dirty",
        to_status: "available",
      });
      expect(logInsErr?.code).toBe("42501");

      const { data: logs } = await admin
        .from("room_status_logs")
        .select("id")
        .eq("room_id", roomA101Id)
        .limit(1);
      const { error: logUpdErr } = await aOwner.client
        .from("room_status_logs")
        .update({ note: "Tamper" })
        .eq("id", logs![0].id);
      expect(logUpdErr?.code).toBe("42501");

      const { error: logDelErr } = await aOwner.client
        .from("room_status_logs")
        .delete()
        .eq("id", logs![0].id);
      expect(logDelErr?.code).toBe("42501");
    });
  });

  describe("2. Multi-Tenant & Property Isolation", () => {
    it("isolates Org A vs Org B, Prop A1 vs A2, inactive/outsider access, composite FK, and RPC oracle", async () => {
      for (const [label, client] of [
        ["bOwner", bOwner.client],
        ["outsider", outsider.client],
        ["aInactive", aInactive.client],
      ] as const) {
        const { data: rtRows } = await client
          .from("room_types")
          .select("id")
          .eq("org_id", orgAId);
        expect(rtRows, `${label} room_types SELECT`).toEqual([]);

        const { data: rRows } = await client
          .from("rooms")
          .select("id")
          .eq("org_id", orgAId);
        expect(rRows, `${label} rooms SELECT`).toEqual([]);

        const { data: lRows } = await client
          .from("room_status_logs")
          .select("id")
          .eq("org_id", orgAId);
        expect(lRows, `${label} logs SELECT`).toEqual([]);

        const { data: aRows } = await client
          .from("room_allocations")
          .select("id")
          .eq("org_id", orgAId);
        expect(aRows, `${label} allocations SELECT`).toEqual([]);
      }

      // aPm1 (Property A1) cannot read or modify Property A2
      const { data: a2Rooms } = await aPm1.client
        .from("rooms")
        .select("id")
        .eq("property_id", propA2Id);
      expect(a2Rooms).toEqual([]);

      const { error: a2BulkErr } = await aPm1.client.rpc("bulk_create_rooms", {
        _property_id: propA2Id,
        _room_type_id: rtA2StdId,
        _start_number: 210,
        _end_number: 211,
      });
      expect(a2BulkErr?.code).toBe("42501");

      // transition_room_status returns identical error text & code for missing vs unauthorized room
      const missingUuid = "00000000-0000-4000-8000-000000000099";
      const { error: missingErr } = await aPm1.client.rpc("transition_room_status", {
        _room_id: missingUuid,
        _expected_status: "dirty",
        _to_status: "cleaning",
      });
      const { error: crossPropErr } = await aPm1.client.rpc("transition_room_status", {
        _room_id: roomA201Id,
        _expected_status: "dirty",
        _to_status: "cleaning",
      });
      const { error: crossOrgErr } = await aPm1.client.rpc("transition_room_status", {
        _room_id: roomB101Id,
        _expected_status: "dirty",
        _to_status: "cleaning",
      });
      expect(missingErr?.code).toBe("42501");
      expect(crossPropErr?.code).toBe("42501");
      expect(crossOrgErr?.code).toBe("42501");
      expect(crossPropErr?.message).toBe(missingErr?.message);
      expect(crossOrgErr?.message).toBe(missingErr?.message);

      // Composite FK mismatch (orgA + propA1 + rtB1StdId)
      const { error: fkErr } = await aOwner.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtB1StdId,
        room_number: "FK1",
      });
      expect(fkErr?.code).toBe("23503");
    });
  });

  describe("3. Role Matrix: Initial Status, Front Desk/Housekeeping Column Guards & Accounting Read-Only", () => {
    it("allows manager+ to create rooms with dirty or available initial status and blocks front_desk/housekeeping/accounting inserts", async () => {
      const { data: availRoom, error: availErr } = await aPm1.client
        .from("rooms")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_type_id: rtA1DeluxeId,
          room_number: "102",
          floor: "1",
          status: "available",
        })
        .select("id, status, updated_by")
        .single();
      expect(availErr).toBeNull();
      expect(availRoom?.status).toBe("available");
      expect(availRoom?.updated_by).toBe(aPm1.id);

      const { data: logs } = await admin
        .from("room_status_logs")
        .select("from_status, to_status, changed_by")
        .eq("room_id", availRoom!.id);
      expect(logs).toEqual([
        { from_status: null, to_status: "available", changed_by: aPm1.id },
      ]);

      // Invalid initial status rejected
      const { error: badInitErr } = await aOwner.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: "102B",
        status: "inspected",
      });
      expect(badInitErr?.code).toBe("P0001");

      for (const [label, client] of [
        ["front_desk", aFd1.client],
        ["housekeeping", aHk1.client],
        ["accounting", aAcc1.client],
      ] as const) {
        const { error: rtInsErr } = await client.from("room_types").insert({
          org_id: orgAId,
          property_id: propA1Id,
          code: `NO_${label.toUpperCase().slice(0, 4)}`,
          name: "Denied",
          base_rate_paise: 100000,
        });
        expect(rtInsErr?.code, `${label} insert room_types`).toBe("42501");

        const { error: roomInsErr } = await client.from("rooms").insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_type_id: rtA1DeluxeId,
          room_number: `NO-${label}`,
        });
        expect(roomInsErr?.code, `${label} insert rooms`).toBe("42501");
      }
    });

    it("blocks front_desk and housekeeping from changing room_number, room_type_id, floor, wing, notes, or is_active, and blocks accounting from all writes", async () => {
      const { data: secondRt, error: rtErr } = await aPm1.client
        .from("room_types")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          code: "SUITE",
          name: "Suite",
          base_rate_paise: 850000,
        })
        .select("id")
        .single();
      expect(rtErr).toBeNull();

      const { data: beforeRoom } = await admin
        .from("rooms")
        .select("room_type_id, room_number, floor, wing, notes, is_active, status")
        .eq("id", roomA101Id)
        .single();

      const patches: Array<[string, Record<string, unknown>]> = [
        ["room_number", { room_number: "101-HACK" }],
        ["room_type_id", { room_type_id: secondRt!.id }],
        ["floor", { floor: "99" }],
        ["wing", { wing: "West" }],
        ["notes", { notes: "Hacked note" }],
        ["is_active", { is_active: false }],
      ];

      for (const [roleLabel, client] of [
        ["front_desk", aFd1.client],
        ["housekeeping", aHk1.client],
        ["accounting", aAcc1.client],
      ] as const) {
        for (const [field, patch] of patches) {
          const { data: updRows, error } = await client
            .from("rooms")
            .update(patch)
            .eq("id", roomA101Id)
            .select("id");
          // RLS USING (is_property_manager) filters out non-managers cleanly (0 rows, no error)
          expect(error, `${roleLabel} update ${field} unexpected error`).toBeNull();
          expect(updRows, `${roleLabel} update ${field} updated rows`).toEqual([]);
        }
      }

      // Direct trigger check: verify even inside transition_room_status or DB-level, accounting has no write path
      const { error: accTransErr } = await aAcc1.client.rpc("transition_room_status", {
        _room_id: roomA101Id,
        _expected_status: "dirty",
        _to_status: "cleaning",
      });
      expect(accTransErr?.code).toBe("42501");

      const { error: accBulkErr } = await aAcc1.client.rpc("bulk_create_rooms", {
        _property_id: propA1Id,
        _room_type_id: rtA1DeluxeId,
        _start_number: 600,
        _end_number: 601,
      });
      expect(accBulkErr?.code).toBe("42501");

      const { data: accRtUpd } = await aAcc1.client
        .from("room_types")
        .update({ name: "Accounting Hack" })
        .eq("id", rtA1DeluxeId)
        .select("id");
      expect(accRtUpd).toEqual([]);

      const { error: accAllocInsErr } = await aAcc1.client.from("room_allocations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA101Id,
        kind: "block",
        block_type: "out_of_service",
        starts_at: new Date(Date.now() + 3600_000).toISOString(),
        ends_at: new Date(Date.now() + 7200_000).toISOString(),
        reason: "Accounting try",
      });
      expect(accAllocInsErr?.code).toBe("42501");

      const { data: afterRoom } = await admin
        .from("rooms")
        .select("room_type_id, room_number, floor, wing, notes, is_active, status")
        .eq("id", roomA101Id)
        .single();
      expect(afterRoom).toEqual(beforeRoom);
    });
  });

  describe("4. Room Type & Room Active Guards & Retired Room Number Reservation", () => {
    it("blocks deactivating room_type with active rooms, blocks assigning inactive room_type, and reserves retired room numbers", async () => {
      // Create temporary active room type + room
      const { data: tempRt, error: tempRtErr } = await aPm1.client
        .from("room_types")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          code: "TEMP",
          name: "Temp Type",
          base_rate_paise: 250000,
        })
        .select("id")
        .single();
      expect(tempRtErr).toBeNull();

      const { data: tempRoom, error: tempRoomErr } = await aPm1.client
        .from("rooms")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_type_id: tempRt!.id,
          room_number: "R-109",
        })
        .select("id")
        .single();
      expect(tempRoomErr).toBeNull();

      // 1) Cannot assign new room or move existing room to an inactive room_type
      const { error: assignInactInsErr } = await aPm1.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1InactiveId,
        room_number: "R-110",
      });
      expect(assignInactInsErr?.code).toBe("P0001");

      const { error: assignInactUpdErr } = await aPm1.client
        .from("rooms")
        .update({ room_type_id: rtA1InactiveId })
        .eq("id", tempRoom!.id);
      expect(assignInactUpdErr?.code).toBe("P0001");

      // 2) Cannot deactivate tempRt while tempRoom is active
      const { error: deactBusyRtErr } = await aPm1.client
        .from("room_types")
        .update({ is_active: false })
        .eq("id", tempRt!.id);
      expect(deactBusyRtErr?.code).toBe("P0001");

      // Retire tempRoom -> now tempRt CAN be deactivated
      const { error: retireErr } = await aPm1.client
        .from("rooms")
        .update({ is_active: false })
        .eq("id", tempRoom!.id);
      expect(retireErr).toBeNull();

      const { error: deactRtOkErr } = await aPm1.client
        .from("room_types")
        .update({ is_active: false })
        .eq("id", tempRt!.id);
      expect(deactRtOkErr).toBeNull();

      // Cannot reactivate tempRoom while its room_type is inactive
      const { error: reactivateBlockedErr } = await aPm1.client
        .from("rooms")
        .update({ is_active: true })
        .eq("id", tempRoom!.id);
      expect(reactivateBlockedErr?.code).toBe("P0001");

      // 3) Retired room number remains reserved (23505) and cannot be reused by a new room
      const { error: reuseErr } = await aPm1.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: "r-109",
      });
      expect(reuseErr?.code).toBe("23505");
    });
  });

  describe("5. Cleaning Cycle Transitions, Concurrency & room_status_logs", () => {
    it("enforces role transition graph, writes 1 log per change, 0 for no-op, and resolves concurrent double-tap to 1 winner", async () => {
      const { data: cycleRoom, error: crErr } = await aOwner.client
        .from("rooms")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_type_id: rtA1DeluxeId,
          room_number: "103",
          status: "dirty",
        })
        .select("id")
        .single();
      expect(crErr).toBeNull();
      const roomId = cycleRoom!.id;

      // Expected-status mismatch fails cleanly
      const { error: mismatchErr } = await aHk1.client.rpc("transition_room_status", {
        _room_id: roomId,
        _expected_status: "cleaned",
        _to_status: "inspected",
      });
      expect(mismatchErr?.code).toBe("P0001");

      // front_desk cannot run dirty -> cleaning
      const { error: fdDenyErr } = await aFd1.client.rpc("transition_room_status", {
        _room_id: roomId,
        _expected_status: "dirty",
        _to_status: "cleaning",
      });
      expect(fdDenyErr?.code).toBe("42501");

      // Concurrent double-tap via Promise.all (two distinct users transitioning dirty -> cleaning)
      const [res1, res2] = await Promise.all([
        aOwner.client.rpc("transition_room_status", {
          _room_id: roomId,
          _expected_status: "dirty",
          _to_status: "cleaning",
          _note: "Start morning clean",
        }),
        aPm1.client.rpc("transition_room_status", {
          _room_id: roomId,
          _expected_status: "dirty",
          _to_status: "cleaning",
          _note: "Duplicate tap",
        }),
      ]);

      const successes = [res1, res2].filter((r) => !r.error);
      const failures = [res1, res2].filter((r) => r.error);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].error?.code).toBe("P0001");
      expect(failures[0].error?.message).toMatch(/concurrently/i);

      const expectedWinner = !res1.error
        ? { changed_by: aOwner.id, note: "Start morning clean" }
        : { changed_by: aPm1.id, note: "Duplicate tap" };

      // Verify exactly 2 logs exist (NULL -> dirty, dirty -> cleaning) matching the winner
      const { data: logsAfter2 } = await admin
        .from("room_status_logs")
        .select("from_status, to_status, changed_by, note")
        .eq("room_id", roomId)
        .order("created_at", { ascending: true });
      expect(logsAfter2).toHaveLength(2);
      expect(logsAfter2![1]).toEqual({
        from_status: "dirty",
        to_status: "cleaning",
        changed_by: expectedWinner.changed_by,
        note: expectedWinner.note,
      });

      // Housekeeping completes cleaning -> cleaned
      const { error: hkDoneErr } = await aHk1.client.rpc("transition_room_status", {
        _room_id: roomId,
        _expected_status: "cleaning",
        _to_status: "cleaned",
      });
      expect(hkDoneErr).toBeNull();

      // Housekeeping blocked from cleaned -> inspected
      const { error: hkInspErr } = await aHk1.client.rpc("transition_room_status", {
        _room_id: roomId,
        _expected_status: "cleaned",
        _to_status: "inspected",
      });
      expect(hkInspErr?.code).toBe("42501");

      // Front desk completes cleaned -> inspected -> available -> dirty
      const { error: fdInspErr } = await aFd1.client.rpc("transition_room_status", {
        _room_id: roomId,
        _expected_status: "cleaned",
        _to_status: "inspected",
      });
      expect(fdInspErr).toBeNull();

      const { error: fdAvailErr } = await aFd1.client.rpc("transition_room_status", {
        _room_id: roomId,
        _expected_status: "inspected",
        _to_status: "available",
      });
      expect(fdAvailErr).toBeNull();

      const { error: fdDirtyErr } = await aFd1.client.rpc("transition_room_status", {
        _room_id: roomId,
        _expected_status: "available",
        _to_status: "dirty",
      });
      expect(fdDirtyErr).toBeNull();

      // Manager/owner can also perform full cycle transitions (e.g., dirty -> cleaning -> cleaned)
      const { error: pmCleanErr } = await aPm1.client.rpc("transition_room_status", {
        _room_id: roomId,
        _expected_status: "dirty",
        _to_status: "cleaning",
      });
      expect(pmCleanErr).toBeNull();

      const { data: logsBeforeNoOp } = await admin
        .from("room_status_logs")
        .select("id")
        .eq("room_id", roomId);
      const countBeforeNoOp = logsBeforeNoOp!.length;
      expect(countBeforeNoOp).toBe(7);

      // No-op UPDATE (unrelated column) writes 0 room_status_logs
      const { error: notesUpdErr } = await aPm1.client
        .from("rooms")
        .update({ notes: "Corner suite" })
        .eq("id", roomId);
      expect(notesUpdErr).toBeNull();

      // Explicit no-op UPDATE OF status (same status -> same status) via Postgres writes 0 logs
      if (SUPABASE_DB_URL) {
        const pg = new PgClient({
          connectionString: SUPABASE_DB_URL,
          ssl: { rejectUnauthorized: false },
        });
        await pg.connect();
        try {
          await pg.query("UPDATE public.rooms SET status = status WHERE id = $1", [roomId]);
        } finally {
          await pg.end();
        }
      }

      const { data: logsAfterNoOp } = await admin
        .from("room_status_logs")
        .select("id")
        .eq("room_id", roomId);
      expect(logsAfterNoOp).toHaveLength(countBeforeNoOp);
    });
  });

  describe("6. CHECK Constraints & is_valid_amenities", () => {
    it("enforces CHECK constraints (23514) on room_types (including all 5 amenities failure modes) and rooms", async () => {
      const badAmenitiesCases: Array<[string, unknown]> = [
        ["non-array object", { ac: true }],
        ["non-array scalar", "wifi"],
        ["31 items", Array.from({ length: 31 }, (_, i) => `Item ${i}`)],
        ["41-char string", ["A".repeat(41)]],
        ["non-string element", ["AC", 42]],
        ["empty/whitespace string element", ["AC", "   "]],
      ];

      for (const [label, amenities] of badAmenitiesCases) {
        const { error } = await aOwner.client.from("room_types").insert({
          org_id: orgAId,
          property_id: propA1Id,
          code: "BADAM",
          name: "Bad Amenities",
          base_rate_paise: 100000,
          amenities,
        });
        expect(error?.code, `amenities: ${label}`).toBe("23514");
      }

      // Max valid boundary (30 items of 40 chars) passes
      const maxValidAmenities = Array.from({ length: 30 }, (_, i) =>
        `${String(i).padStart(2, "0")}-${"X".repeat(37)}`
      );
      const { error: validAmErr } = await aOwner.client.from("room_types").insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "MAXAM",
        name: "Max Amenities",
        base_rate_paise: 100000,
        amenities: maxValidAmenities,
      });
      expect(validAmErr).toBeNull();

      // Bad room_types checks
      const { error: badCodeErr } = await aOwner.client.from("room_types").insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "lowercase",
        name: "Bad Code",
        base_rate_paise: 100000,
      });
      expect(badCodeErr?.code).toBe("23514");

      const { error: negRateErr } = await aOwner.client.from("room_types").insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "NEGR",
        name: "Neg Rate",
        base_rate_paise: -1,
      });
      expect(negRateErr?.code).toBe("23514");

      const { error: badOccErr } = await aOwner.client.from("room_types").insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "BADOCC",
        name: "Bad Occ",
        base_occupancy: 4,
        max_occupancy: 2,
        base_rate_paise: 100000,
      });
      expect(badOccErr?.code).toBe("23514");

      // Bad rooms checks
      const { error: leadSpaceRoomErr } = await aOwner.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: " 701",
      });
      expect(leadSpaceRoomErr?.code).toBe("23514");

      const { error: badCharRoomErr } = await aOwner.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: "701@A",
      });
      expect(badCharRoomErr?.code).toBe("23514");

      const { error: badFloorErr } = await aOwner.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: "702",
        floor: "@First",
      });
      expect(badFloorErr?.code).toBe("23514");

      const { error: longWingErr } = await aOwner.client.from("rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: rtA1DeluxeId,
        room_number: "703",
        wing: "W".repeat(41),
      });
      expect(longWingErr?.code).toBe("23514");
    });
  });

  describe("7. bulk_create_rooms RPC Atomicity & Validation", () => {
    it("creates rooms atomically with logs, blocks invalid/inactive/over-limit calls, and rolls back on any collision", async () => {
      const { data: created, error: bulkErr } = await aPm1.client.rpc("bulk_create_rooms", {
        _property_id: propA1Id,
        _room_type_id: rtA1DeluxeId,
        _floor: "2",
        _prefix: "B-",
        _start_number: 1,
        _end_number: 3,
        _pad_width: 2,
        _wing: "East",
        _initial_status: "available",
      });
      expect(bulkErr).toBeNull();
      expect(created).toHaveLength(3);
      expect(created.map((r: { room_number: string }) => r.room_number)).toEqual([
        "B-01",
        "B-02",
        "B-03",
      ]);
      expect(created.every((r: { status: string }) => r.status === "available")).toBe(true);

      // Verify room_status_logs created for every bulk room
      const { data: bulkLogs } = await admin
        .from("room_status_logs")
        .select("room_id, from_status, to_status, changed_by")
        .in(
          "room_id",
          created.map((r: { id: string }) => r.id)
        );
      expect(bulkLogs).toHaveLength(3);
      expect(
        bulkLogs!.every(
          (l) => l.from_status === null && l.to_status === "available" && l.changed_by === aPm1.id
        )
      ).toBe(true);

      // Collision across B-02..B-05 fails atomically; B-04 and B-05 must NOT be inserted
      const { error: collErr } = await aPm1.client.rpc("bulk_create_rooms", {
        _property_id: propA1Id,
        _room_type_id: rtA1DeluxeId,
        _floor: "2",
        _prefix: "B-",
        _start_number: 2,
        _end_number: 5,
        _pad_width: 2,
      });
      expect(collErr?.code).toBe("23505");
      expect(collErr?.message).toMatch(/B-02.*B-03/);

      const { data: checkNonInserted } = await admin
        .from("rooms")
        .select("room_number")
        .eq("property_id", propA1Id)
        .in("room_number", ["B-04", "B-05"]);
      expect(checkNonInserted).toEqual([]);

      // Inactive property rejected
      const { data: rtInactProp, error: rtInactPropErr } = await admin
        .from("room_types")
        .insert({
          org_id: orgAId,
          property_id: propAInactiveId,
          code: "INP",
          name: "Inactive Prop Type",
          base_rate_paise: 100000,
        })
        .select("id")
        .single();
      expect(rtInactPropErr).toBeNull();

      const { error: inactPropBulkErr } = await aOwner.client.rpc("bulk_create_rooms", {
        _property_id: propAInactiveId,
        _room_type_id: rtInactProp!.id,
        _start_number: 1,
        _end_number: 2,
      });
      expect(inactPropBulkErr?.code).toBe("P0001");

      // >100 rooms, invalid prefix/floor/wing rejected
      const { error: over100Err } = await aPm1.client.rpc("bulk_create_rooms", {
        _property_id: propA1Id,
        _room_type_id: rtA1DeluxeId,
        _start_number: 1,
        _end_number: 101,
      });
      expect(over100Err?.code).toBe("22023");

      const { error: badPrefErr } = await aPm1.client.rpc("bulk_create_rooms", {
        _property_id: propA1Id,
        _room_type_id: rtA1DeluxeId,
        _prefix: "@BAD",
        _start_number: 1,
        _end_number: 2,
      });
      expect(badPrefErr?.code).toBe("23514");

      const { error: badFloorErr } = await aPm1.client.rpc("bulk_create_rooms", {
        _property_id: propA1Id,
        _room_type_id: rtA1DeluxeId,
        _floor: " 1",
        _start_number: 1,
        _end_number: 2,
      });
      expect(badFloorErr?.code).toBe("23514");

      const { error: badWingErr } = await aPm1.client.rpc("bulk_create_rooms", {
        _property_id: propA1Id,
        _room_type_id: rtA1DeluxeId,
        _wing: "W".repeat(41),
        _start_number: 1,
        _end_number: 2,
      });
      expect(badWingErr?.code).toBe("23514");
    });
  });

  describe("8. room_allocations GIST Exclusion, Time Bounds, Concurrency & Audit Logs", () => {
    it("enforces manager-only blocks, time bounds, half-open [) adjacency, concurrent 23P01, and audit_logs accuracy", async () => {
      const t0 = Date.now() + 2 * 3600_000;
      const iso = (offsetMs: number) => new Date(t0 + offsetMs).toISOString();

      // Starts > 1 day in past fails P0001
      const { error: pastErr } = await aPm1.client.from("room_allocations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA101Id,
        kind: "block",
        block_type: "out_of_service",
        starts_at: new Date(Date.now() - 25 * 3600_000).toISOString(),
        ends_at: iso(3600_000),
        reason: "Too far back",
      });
      expect(pastErr?.code).toBe("P0001");

      // Ends > starts + 366 days fails P0001
      const { error: longErr } = await aPm1.client.from("room_allocations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA101Id,
        kind: "block",
        block_type: "out_of_order",
        starts_at: iso(0),
        ends_at: iso(367 * 24 * 3600_000),
        reason: "Too long",
      });
      expect(longErr?.code).toBe("P0001");

      // front_desk & housekeeping cannot create blocks
      const { error: fdBlockErr } = await aFd1.client.from("room_allocations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA101Id,
        kind: "block",
        block_type: "out_of_service",
        starts_at: iso(0),
        ends_at: iso(3600_000),
        reason: "Front desk denied",
      });
      expect(fdBlockErr?.code).toBe("42501");

      // Adjacent [0h, 2h) and [2h, 4h) both succeed
      const { data: blk1, error: blk1Err } = await aPm1.client
        .from("room_allocations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_id: roomA101Id,
          kind: "block",
          block_type: "out_of_service",
          starts_at: iso(0),
          ends_at: iso(2 * 3600_000),
          reason: "AC filter cleaning",
        })
        .select("id")
        .single();
      expect(blk1Err).toBeNull();

      const { error: blkAdjErr } = await aPm1.client.from("room_allocations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA101Id,
        kind: "block",
        block_type: "out_of_order",
        starts_at: iso(2 * 3600_000),
        ends_at: iso(4 * 3600_000),
        reason: "Paint touchup",
      });
      expect(blkAdjErr).toBeNull();

      // Overlapping active block fails with 23P01
      const { error: overlapErr } = await aPm1.client.from("room_allocations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA101Id,
        kind: "block",
        block_type: "out_of_service",
        starts_at: iso(3600_000),
        ends_at: iso(3 * 3600_000),
        reason: "Overlaps blk1 and blkAdj",
      });
      expect(overlapErr?.code).toBe("23P01");

      // Cannot retire roomA101 while active future blocks exist
      const { error: retireBlockedRoomErr } = await aPm1.client
        .from("rooms")
        .update({ is_active: false })
        .eq("id", roomA101Id);
      expect(retireBlockedRoomErr?.code).toBe("P0001");

      // Release blk1 -> sets released_by/released_at, then overlapping window is free again
      const { data: relBlk, error: relErr } = await aAdmin.client
        .from("room_allocations")
        .update({ status: "released", release_note: "Done early" })
        .eq("id", blk1!.id)
        .select("status, released_by, released_at, release_note")
        .single();
      expect(relErr).toBeNull();
      expect(relBlk?.status).toBe("released");
      expect(relBlk?.released_by).toBe(aAdmin.id);
      expect(relBlk?.released_at).toBeTruthy();

      // True concurrency test (Promise.all): two authenticated users insert overlapping blocks on roomA101 [0h, 2h)
      const [c1, c2] = await Promise.all([
        aOwner.client.from("room_allocations").insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_id: roomA101Id,
          kind: "block",
          block_type: "out_of_order",
          starts_at: iso(0),
          ends_at: iso(2 * 3600_000),
          reason: "Concurrent block owner",
        }),
        aPm1.client.from("room_allocations").insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_id: roomA101Id,
          kind: "block",
          block_type: "out_of_service",
          starts_at: iso(1800_000),
          ends_at: iso(2 * 3600_000),
          reason: "Concurrent block pm",
        }),
      ]);

      const concOk = [c1, c2].filter((r) => !r.error);
      const concFail = [c1, c2].filter((r) => r.error);
      expect(concOk).toHaveLength(1);
      expect(concFail).toHaveLength(1);
      expect(concFail[0].error?.code).toBe("23P01");

      // audit_logs check for room_types, rooms, and room_allocations (before & after)
      const { data: rtAudit } = await admin
        .from("audit_logs")
        .select("org_id, property_id, actor_user_id, action, entity_type, entity_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "room_types")
        .eq("entity_id", rtA1DeluxeId)
        .eq("action", "room_types.created")
        .single();
      expect(rtAudit).toMatchObject({
        org_id: orgAId,
        property_id: propA1Id,
        actor_user_id: aPm1.id,
        action: "room_types.created",
        entity_type: "room_types",
        entity_id: rtA1DeluxeId,
      });
      expect((rtAudit!.metadata as { after?: { code?: string } }).after?.code).toBe("DLX");

      const { data: roomAudit } = await admin
        .from("audit_logs")
        .select("org_id, property_id, action, entity_type, entity_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "rooms")
        .eq("entity_id", roomA101Id)
        .eq("action", "rooms.created")
        .single();
      expect(roomAudit).toMatchObject({
        org_id: orgAId,
        property_id: propA1Id,
        action: "rooms.created",
        entity_type: "rooms",
        entity_id: roomA101Id,
      });
      expect((roomAudit!.metadata as { after?: { room_number?: string } }).after?.room_number).toBe(
        "101"
      );

      const { data: allocAuditUpd } = await admin
        .from("audit_logs")
        .select("org_id, property_id, actor_user_id, action, entity_type, entity_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "room_allocations")
        .eq("entity_id", blk1!.id)
        .eq("action", "room_allocations.updated")
        .single();
      expect(allocAuditUpd).toMatchObject({
        org_id: orgAId,
        property_id: propA1Id,
        actor_user_id: aAdmin.id,
        action: "room_allocations.updated",
        entity_type: "room_allocations",
        entity_id: blk1!.id,
      });
      const allocMeta = allocAuditUpd!.metadata as {
        before?: { status?: string };
        after?: { status?: string; release_note?: string };
      };
      expect(allocMeta.before?.status).toBe("active");
      expect(allocMeta.after?.status).toBe("released");
      expect(allocMeta.after?.release_note).toBe("Done early");
    });
  });

  describe("9. Audit Log Coverage for room_types and rooms (Create & Update)", () => {
    it("writes audit_logs on room_types and rooms create + update with org_id, property_id, entity_type, entity_id, actor_user_id, and before/after", async () => {
      const { data: rt, error: rtInsErr } = await aPm1.client
        .from("room_types")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          code: "AUDRT",
          name: "Audit Room Type",
          base_rate_paise: 320000,
        })
        .select("id")
        .single();
      expect(rtInsErr).toBeNull();

      const { error: rtUpdErr } = await aAdmin.client
        .from("room_types")
        .update({ name: "Audit Room Type V2", base_rate_paise: 350000 })
        .eq("id", rt!.id);
      expect(rtUpdErr).toBeNull();

      const { data: rtLogs } = await admin
        .from("audit_logs")
        .select("org_id, property_id, actor_user_id, action, entity_type, entity_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "room_types")
        .eq("entity_id", rt!.id)
        .order("created_at", { ascending: true });

      expect(rtLogs).toHaveLength(2);
      expect(rtLogs![0]).toMatchObject({
        org_id: orgAId,
        property_id: propA1Id,
        actor_user_id: aPm1.id,
        action: "room_types.created",
        entity_type: "room_types",
        entity_id: rt!.id,
      });
      expect((rtLogs![0].metadata as { after?: { name?: string; base_rate_paise?: number } }).after).toMatchObject({
        name: "Audit Room Type",
        base_rate_paise: 320000,
      });

      expect(rtLogs![1]).toMatchObject({
        org_id: orgAId,
        property_id: propA1Id,
        actor_user_id: aAdmin.id,
        action: "room_types.updated",
        entity_type: "room_types",
        entity_id: rt!.id,
      });
      const rtUpdMeta = rtLogs![1].metadata as {
        before?: { name?: string; base_rate_paise?: number };
        after?: { name?: string; base_rate_paise?: number };
      };
      expect(rtUpdMeta.before).toMatchObject({
        name: "Audit Room Type",
        base_rate_paise: 320000,
      });
      expect(rtUpdMeta.after).toMatchObject({
        name: "Audit Room Type V2",
        base_rate_paise: 350000,
      });

      const { data: rm, error: rmInsErr } = await aPm1.client
        .from("rooms")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_type_id: rt!.id,
          room_number: "AUD808",
          floor: "8",
          status: "dirty",
        })
        .select("id")
        .single();
      expect(rmInsErr).toBeNull();

      const { error: rmUpdErr } = await aAdmin.client
        .from("rooms")
        .update({ notes: "Updated by admin" })
        .eq("id", rm!.id);
      expect(rmUpdErr).toBeNull();

      const { error: rmTransErr } = await aHk1.client.rpc("transition_room_status", {
        _room_id: rm!.id,
        _expected_status: "dirty",
        _to_status: "cleaning",
      });
      expect(rmTransErr).toBeNull();

      const { data: rmLogs } = await admin
        .from("audit_logs")
        .select("org_id, property_id, actor_user_id, action, entity_type, entity_id, metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "rooms")
        .eq("entity_id", rm!.id)
        .order("created_at", { ascending: true });

      expect(rmLogs).toHaveLength(3);
      expect(rmLogs![0]).toMatchObject({
        org_id: orgAId,
        property_id: propA1Id,
        actor_user_id: aPm1.id,
        action: "rooms.created",
        entity_type: "rooms",
        entity_id: rm!.id,
      });
      expect((rmLogs![0].metadata as { after?: { room_number?: string; status?: string } }).after).toMatchObject({
        room_number: "AUD808",
        status: "dirty",
      });

      expect(rmLogs![1]).toMatchObject({
        org_id: orgAId,
        property_id: propA1Id,
        actor_user_id: aAdmin.id,
        action: "rooms.updated",
        entity_type: "rooms",
        entity_id: rm!.id,
      });
      const rmNoteMeta = rmLogs![1].metadata as {
        before?: { notes?: string | null };
        after?: { notes?: string | null };
      };
      expect(rmNoteMeta.before?.notes).toBeNull();
      expect(rmNoteMeta.after?.notes).toBe("Updated by admin");

      expect(rmLogs![2]).toMatchObject({
        org_id: orgAId,
        property_id: propA1Id,
        actor_user_id: aHk1.id,
        action: "rooms.updated",
        entity_type: "rooms",
        entity_id: rm!.id,
      });
      const rmStatusMeta = rmLogs![2].metadata as {
        before?: { status?: string };
        after?: { status?: string };
      };
      expect(rmStatusMeta.before?.status).toBe("dirty");
      expect(rmStatusMeta.after?.status).toBe("cleaning");
    });
  });
});
