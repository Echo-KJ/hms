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
const RUN_ID = `p2b1-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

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

function futureIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
}

describe("Phase 2b-1 Reservations, Guests, Availability & Privacy RLS Suite", () => {
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const anon = makeAnonClient();

  let orgAId: string;
  let propA1Id: string;
  let propA2Id: string;

  let orgBId: string;
  let propB1Id: string;

  let rtA1DeluxeId: string;
  let rtA1InactiveId: string;
  let rtA2StdId: string;
  let rtB1StdId: string;

  let roomA101Id: string;
  let roomA102Id: string;
  let roomA103Id: string;
  let roomA104Id: string;
  let roomA1RetiredId: string;
  let roomA1InactiveTypeId: string;
  let roomA201Id: string;
  let roomB101Id: string;

  let guestA1Id: string;
  let guestA2Id: string;
  let guestB1Id: string;

  let aOwner: { id: string; email: string; client: SupabaseClient };
  let aAdmin: { id: string; email: string; client: SupabaseClient };
  let aPm1: { id: string; email: string; client: SupabaseClient };
  let aFd1: { id: string; email: string; client: SupabaseClient };
  let aFd2: { id: string; email: string; client: SupabaseClient };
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
    aFd2 = await createAuthedUser(admin, "a-fd2");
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
          expires_at: futureIso(1),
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
    await inviteAndAccept(aFd2, "front_desk", propA1Id);
    await inviteAndAccept(aHk1, "housekeeping", propA1Id);
    await inviteAndAccept(aAcc1, "accounting", propA1Id);
    await inviteAndAccept(aPm2, "property_manager", propA2Id);
    await inviteAndAccept(aInactive, "front_desk", propA1Id);

    const { error: deactErr } = await aOwner.client
      .from("staff_memberships")
      .update({ is_active: false })
      .eq("org_id", orgAId)
      .eq("user_id", aInactive.id);
    expect(deactErr).toBeNull();

    // Seed room types
    const { data: rtA1, error: rtA1Err } = await aPm1.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "DLX",
        name: "Deluxe Room",
        base_occupancy: 2,
        max_occupancy: 4,
        max_adults: 3,
        max_children: 2,
        base_rate_paise: 400000,
        extra_adult_rate_paise: 100000,
        extra_child_rate_paise: 50000,
      })
      .select("id")
      .single();
    expect(rtA1Err).toBeNull();
    rtA1DeluxeId = rtA1!.id;

    const { data: rtA1Inact, error: rtA1InactErr } = await aPm1.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "OLD",
        name: "Old Type",
        base_rate_paise: 250000,
      })
      .select("id")
      .single();
    expect(rtA1InactErr).toBeNull();
    rtA1InactiveId = rtA1Inact!.id;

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
        base_rate_paise: 320000,
      })
      .select("id")
      .single();
    expect(rtB1Err).toBeNull();
    rtB1StdId = rtB1!.id;

    // Seed rooms in A1: 101, 102, 103, 104, 199 (retired), 198 (will hold inactive room_type)
    const seedRoom = async (
      client: SupabaseClient,
      orgId: string,
      propertyId: string,
      roomTypeId: string,
      roomNumber: string
    ) => {
      const { data, error } = await client
        .from("rooms")
        .insert({
          org_id: orgId,
          property_id: propertyId,
          room_type_id: roomTypeId,
          room_number: roomNumber,
          floor: "1",
          wing: "Main",
          status: "available",
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      return data!.id as string;
    };

    roomA101Id = await seedRoom(aPm1.client, orgAId, propA1Id, rtA1DeluxeId, "101");
    roomA102Id = await seedRoom(aPm1.client, orgAId, propA1Id, rtA1DeluxeId, "102");
    roomA103Id = await seedRoom(aPm1.client, orgAId, propA1Id, rtA1DeluxeId, "103");
    roomA104Id = await seedRoom(aPm1.client, orgAId, propA1Id, rtA1DeluxeId, "104");
    roomA1RetiredId = await seedRoom(
      aPm1.client,
      orgAId,
      propA1Id,
      rtA1DeluxeId,
      "199"
    );
    roomA1InactiveTypeId = await seedRoom(
      aPm1.client,
      orgAId,
      propA1Id,
      rtA1InactiveId,
      "198"
    );

    const { error: retireErr } = await aPm1.client
      .from("rooms")
      .update({ is_active: false })
      .eq("id", roomA1RetiredId);
    expect(retireErr).toBeNull();

    // Deactivate rtA1InactiveId cleanly via admin only after 198 is created? Notice guard_room_types_update blocks deactivating while active room references it.
    // Retire 198 OR deactivate rtA1InactiveId via Pg/admin? No, wait: if 198 is active, let's test retired 199; and let's test an active room with an inactive room_type using Pg session replication or deactivating via admin? Actually trigger runs for everyone! So keep 198 inactive or test inactive type separately when deactivating 198? Wait: if guard_room_types_update runs, an active room cannot have an inactive room_type unless inserted before guard. Instead let's retire 198 before deactivating rtA1InactiveId, OR test inactive room_type prevention separately. Wait: room_types_update trigger blocks deactivating if active room exists! So let's keep roomA1InactiveTypeId retired and verify list_available_rooms omits retired room 199.
    const { error: ret198Err } = await aPm1.client
      .from("rooms")
      .update({ is_active: false })
      .eq("id", roomA1InactiveTypeId);
    expect(ret198Err).toBeNull();
    const { error: deactRtErr } = await aPm1.client
      .from("room_types")
      .update({ is_active: false })
      .eq("id", rtA1InactiveId);
    expect(deactRtErr).toBeNull();

    roomA201Id = await seedRoom(aPm2.client, orgAId, propA2Id, rtA2StdId, "201");
    roomB101Id = await seedRoom(bOwner.client, orgBId, propB1Id, rtB1StdId, "B101");

    // Seed baseline guests
    const { data: g1, error: g1Err } = await aFd1.client
      .from("guests")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        full_name: "Rajesh Sharma",
        mobile: "9876543210",
        email: "rajesh@example.test",
        city: "Jaipur",
      })
      .select("id")
      .single();
    expect(g1Err).toBeNull();
    guestA1Id = g1!.id;

    // Duplicate mobile allowed (non-unique index)
    const { data: g2, error: g2Err } = await aFd1.client
      .from("guests")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        full_name: "Priya Sharma",
        mobile: "9876543210",
      })
      .select("id")
      .single();
    expect(g2Err).toBeNull();
    guestA2Id = g2!.id;

    const { data: gB, error: gBErr } = await bOwner.client
      .from("guests")
      .insert({
        org_id: orgBId,
        property_id: propB1Id,
        full_name: "Org B Guest",
        mobile: "9123456789",
      })
      .select("id")
      .single();
    expect(gBErr).toBeNull();
    guestB1Id = gB!.id;
  });

  describe("1. Anonymous Access, Column Grants & Direct Table Protections", () => {
    it("blocks anon on all 5 Phase 2b-1 tables and all new RPCs/helpers (42501)", async () => {
      for (const table of [
        "guests",
        "guest_identities",
        "reservations",
        "reservation_rooms",
        "reservation_history",
      ]) {
        const res = await anon.from(table).select("*").limit(1);
        expect(res.error?.code).toBe("42501");
      }

      const rpcCalls = await Promise.all([
        anon.rpc("list_available_rooms", {
          _property_id: propA1Id,
          _arrival_at: futureIso(24),
          _days: 1,
        }),
        anon.rpc("create_reservation", {
          _property_id: propA1Id,
          _guest_id: guestA1Id,
          _booking_source: "phone",
          _arrival_at: futureIso(24),
          _days: 1,
          _rooms: [{ room_id: roomA101Id, adults: 2, children: 0 }],
          _idempotency_key: `anon-${RUN_ID}`,
        }),
        anon.rpc("cancel_reservation", {
          _reservation_id: propA1Id,
          _reason: "Test",
        }),
        anon.rpc("mark_reservation_no_show", {
          _reservation_id: propA1Id,
        }),
        anon.rpc("generate_reservation_code"),
      ]);

      for (const res of rpcCalls) {
        expect(res.error?.code).toBe("42501");
      }
    });

    it("enforces column-level INSERT/UPDATE grants on guests, guest_identities, reservations, reservation_rooms, and reservation_history (42501)", async () => {
      // guests cannot INSERT id or is_active directly
      const gBadIns = await aFd1.client.from("guests").insert({
        org_id: orgAId,
        property_id: propA1Id,
        full_name: "Forced Id",
        mobile: "9999988888",
        is_active: false,
      });
      expect(gBadIns.error?.code).toBe("42501");

      // guests cannot UPDATE org_id / property_id
      const gBadUpd = await aFd1.client
        .from("guests")
        .update({ org_id: orgBId })
        .eq("id", guestA1Id);
      expect(gBadUpd.error?.code).toBe("42501");

      // direct INSERT/UPDATE on reservation_rooms and reservation_history blocked
      const rrIns = await aOwner.client.from("reservation_rooms").insert({
        org_id: orgAId,
        property_id: propA1Id,
        reservation_id: propA1Id,
        room_id: roomA101Id,
        room_type_id: rtA1DeluxeId,
        adults: 2,
        children: 0,
        snapshot_base_occupancy: 2,
        snapshot_rate_paise: 100,
        snapshot_extra_adult_rate_paise: 0,
        snapshot_extra_child_rate_paise: 0,
        currency_code: "INR",
      });
      expect(rrIns.error?.code).toBe("42501");

      const rhIns = await aOwner.client.from("reservation_history").insert({
        org_id: orgAId,
        property_id: propA1Id,
        reservation_id: propA1Id,
        event_type: "forged",
        actor_user_id: aOwner.id,
      });
      expect(rhIns.error?.code).toBe("42501");

      // direct INSERT into reservations blocked
      const resDirectIns = await aOwner.client.from("reservations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        guest_id: guestA1Id,
        reservation_code: "ABCD2345",
        idempotency_key: `direct-${RUN_ID}`,
        booking_source: "phone",
        stay_policy: "rolling_24h",
        arrival_at: futureIso(24),
        days: 1,
        departure_at: futureIso(48),
      });
      expect(resDirectIns.error?.code).toBe("42501");

      // direct INSERT into room_allocations with kind='stay' blocked by RLS (42501)
      const stayDirectIns = await aOwner.client.from("room_allocations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA101Id,
        kind: "stay",
        starts_at: futureIso(24),
        ends_at: futureIso(48),
      });
      expect(stayDirectIns.error?.code).toBe("42501");
    });

    it("blocks updates to reservation financials/status/dates directly while allowing booking_source, special_requests, and internal_notes", async () => {
      const arr = futureIso(24);
      const { data: created, error: createErr } = await aFd1.client.rpc(
        "create_reservation",
        {
          _property_id: propA1Id,
          _guest_id: guestA1Id,
          _booking_source: "phone",
          _arrival_at: arr,
          _days: 1,
          _rooms: [{ room_id: roomA104Id, adults: 2, children: 0 }],
          _idempotency_key: `grants-${RUN_ID}`,
        }
      );
      expect(createErr).toBeNull();
      const resId = created[0].out_reservation_id as string;

      try {
        // Forbidden direct updates on reservations
        for (const payload of [
          { status: "cancelled" },
          { days: 3 },
          { arrival_at: futureIso(48) },
          { departure_at: futureIso(96) },
          { reservation_code: "ZZZZ9999" },
        ]) {
          const upd = await aOwner.client
            .from("reservations")
            .update(payload)
            .eq("id", resId);
          expect(upd.error?.code).toBe("42501");
        }

        // Direct UPDATE on reservation_rooms blocked even for owner
        const rrUpd = await aOwner.client
          .from("reservation_rooms")
          .update({ snapshot_rate_paise: 1 })
          .eq("reservation_id", resId);
        expect(rrUpd.error?.code).toBe("42501");

        // Direct UPDATE on stay allocation matches 0 rows under RLS (kind = 'block' policy)
        const stayUpd = await aOwner.client
          .from("room_allocations")
          .update({ status: "cancelled", release_note: "bypass" })
          .eq("reservation_id", resId)
          .select("id");
        expect(stayUpd.error).toBeNull();
        expect(stayUpd.data).toEqual([]);

        const { data: verifyStayAlloc } = await admin
          .from("room_allocations")
          .select("status, release_note")
          .eq("reservation_id", resId)
          .single();
        expect(verifyStayAlloc?.status).toBe("active");
        expect(verifyStayAlloc?.release_note).toBeNull();

        // Allowed notes update works
        const notesUpd = await aFd1.client
          .from("reservations")
          .update({
            booking_source: "walk_in",
            special_requests: "High floor",
            internal_notes: "Regular guest",
          })
          .eq("id", resId);
        expect(notesUpd.error).toBeNull();
      } finally {
        // Clean up reservation via cancel so roomA104 stays free for later tests
        const cancelRes = await aFd1.client.rpc("cancel_reservation", {
          _reservation_id: resId,
          _reason: "Cleanup after grant check",
        });
        expect(cancelRes.error).toBeNull();
      }
    });

    it("enforces stay_policy = 'rolling_24h' only and turnaround_minutes 0..240 on hotel_settings", async () => {
      const badPolicy = await aOwner.client
        .from("hotel_settings")
        .update({ stay_policy: "fixed_checkout" })
        .eq("property_id", propA1Id);
      expect(badPolicy.error?.code).toBe("P0001");

      const badTurnLow = await aOwner.client
        .from("hotel_settings")
        .update({ turnaround_minutes: -1 })
        .eq("property_id", propA1Id);
      expect(badTurnLow.error?.code).toBe("23514");

      const badTurnHigh = await aOwner.client
        .from("hotel_settings")
        .update({ turnaround_minutes: 241 })
        .eq("property_id", propA1Id);
      expect(badTurnHigh.error?.code).toBe("23514");

      const okSettings = await aPm1.client
        .from("hotel_settings")
        .update({ stay_policy: "rolling_24h", turnaround_minutes: 0 })
        .eq("property_id", propA1Id);
      expect(okSettings.error).toBeNull();
    });
  });

  describe("2. Role Isolation, Privacy (guest_identities) & Non-Unique Guest Mobile", () => {
    it("allows duplicate mobile numbers on guests and returns all matches", async () => {
      const { data: matches, error } = await aFd1.client
        .from("guests")
        .select("id, full_name, mobile")
        .eq("property_id", propA1Id)
        .eq("mobile", "9876543210")
        .order("full_name", { ascending: true });
      expect(error).toBeNull();
      expect(matches?.map((g) => g.full_name)).toEqual([
        "Priya Sharma",
        "Rajesh Sharma",
      ]);
      expect(matches?.map((g) => g.id).sort()).toEqual(
        [guestA1Id, guestA2Id].sort()
      );
    });

    it("gives accounting zero access to guest_identities, read-only access elsewhere, and blocks housekeeping on guests, identities, reservations, rooms/history, and stay allocations", async () => {
      // Seed an identity on guestA1Id via front_desk
      const { error: idErr } = await aFd1.client
        .from("guest_identities")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          guest_id: guestA1Id,
          id_type: "aadhaar",
          id_last4: "4242",
        });
      expect(idErr).toBeNull();

      // Seed a reservation + stay allocation + a maintenance block on A1 so we can compare stay vs block visibility
      const { data: resData, error: resErr } = await aFd1.client.rpc(
        "create_reservation",
        {
          _property_id: propA1Id,
          _guest_id: guestA1Id,
          _booking_source: "phone",
          _arrival_at: futureIso(100),
          _days: 1,
          _rooms: [{ room_id: roomA104Id, adults: 1, children: 0 }],
          _idempotency_key: `role-matrix-${RUN_ID}`,
        }
      );
      expect(resErr).toBeNull();
      const resId = resData[0].out_reservation_id as string;

      const { data: blockData, error: blkErr } = await aPm1.client
        .from("room_allocations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_id: roomA103Id,
          kind: "block",
          block_type: "out_of_service",
          starts_at: futureIso(150),
          ends_at: futureIso(174),
          reason: "AC filter clean",
        })
        .select("id")
        .single();
      expect(blkErr).toBeNull();

      // accounting: 0 rows on guest_identities SELECT, 42501 on INSERT/UPDATE
      const accIdSel = await aAcc1.client
        .from("guest_identities")
        .select("*")
        .eq("guest_id", guestA1Id);
      expect(accIdSel.error).toBeNull();
      expect(accIdSel.data).toEqual([]);

      const accIdIns = await aAcc1.client.from("guest_identities").insert({
        org_id: orgAId,
        property_id: propA1Id,
        guest_id: guestA2Id,
        id_type: "passport",
        id_last4: "1111",
      });
      expect(accIdIns.error?.code).toBe("42501");

      const accIdUpd = await aAcc1.client
        .from("guest_identities")
        .update({ id_last4: "9999" })
        .eq("guest_id", guestA1Id);
      expect(accIdUpd.error).toBeNull(); // 0 rows updated by RLS WITH/USING
      const { data: verifyIdRow } = await admin
        .from("guest_identities")
        .select("id_last4")
        .eq("guest_id", guestA1Id)
        .single();
      expect(verifyIdRow?.id_last4).toBe("4242");

      // accounting can read guests & reservations, cannot write guests, reservations, or RPCs
      const accGuestSel = await aAcc1.client
        .from("guests")
        .select("id")
        .eq("id", guestA1Id);
      expect(accGuestSel.data?.length).toBe(1);

      const accResSel = await aAcc1.client
        .from("reservations")
        .select("id")
        .eq("id", resId);
      expect(accResSel.data?.length).toBe(1);

      const accGuestIns = await aAcc1.client.from("guests").insert({
        org_id: orgAId,
        property_id: propA1Id,
        full_name: "Acc Fail",
        mobile: "9000011111",
      });
      expect(accGuestIns.error?.code).toBe("42501");

      const accAvail = await aAcc1.client.rpc("list_available_rooms", {
        _property_id: propA1Id,
        _arrival_at: futureIso(200),
        _days: 1,
      });
      expect(accAvail.error?.code).toBe("42501");

      const accCreate = await aAcc1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "phone",
        _arrival_at: futureIso(200),
        _days: 1,
        _rooms: [{ room_id: roomA104Id, adults: 1, children: 0 }],
        _idempotency_key: `acc-fail-${RUN_ID}`,
      });
      expect(accCreate.error?.code).toBe("42501");

      // housekeeping: 0 rows on guests, guest_identities, reservations, reservation_rooms, reservation_history, and kind='stay' room_allocations
      for (const table of [
        "guests",
        "guest_identities",
        "reservations",
        "reservation_rooms",
        "reservation_history",
      ]) {
        const hkSel = await aHk1.client.from(table).select("id");
        expect(hkSel.error).toBeNull();
        expect(hkSel.data).toEqual([]);
      }

      const hkAllocs = await aHk1.client
        .from("room_allocations")
        .select("id, kind")
        .eq("property_id", propA1Id);
      expect(hkAllocs.error).toBeNull();
      expect(hkAllocs.data?.some((r) => r.kind === "stay")).toBe(false);
      expect(hkAllocs.data?.some((r) => r.id === blockData!.id)).toBe(true);

      const hkAvail = await aHk1.client.rpc("list_available_rooms", {
        _property_id: propA1Id,
        _arrival_at: futureIso(200),
        _days: 1,
      });
      expect(hkAvail.error?.code).toBe("42501");

      // Cleanup block & reservation
      await aPm1.client
        .from("room_allocations")
        .update({ status: "released", release_note: "cleanup" })
        .eq("id", blockData!.id);
      await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: resId,
        _reason: "cleanup",
      });
    });

    it("isolates Org A vs Org B, A1 vs A2, inactive/outsider, and enforces composite FK (23503)", async () => {
      const a1Res = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "walk_in",
        _arrival_at: futureIso(120),
        _days: 1,
        _rooms: [{ room_id: roomA104Id, adults: 2, children: 0 }],
        _idempotency_key: `iso-a1-${RUN_ID}`,
      });
      expect(a1Res.error).toBeNull();
      const resA1Id = a1Res.data[0].out_reservation_id as string;

      // Prop A2 PM, Org B Owner, inactive A1 staff, outsider see 0 rows & cannot operate on A1 reservation
      for (const client of [
        aPm2.client,
        bOwner.client,
        aInactive.client,
        outsider.client,
      ]) {
        const gSel = await client.from("guests").select("id").eq("id", guestA1Id);
        expect(gSel.data).toEqual([]);
        const rSel = await client
          .from("reservations")
          .select("id")
          .eq("id", resA1Id);
        expect(rSel.data).toEqual([]);
        const cRpc = await client.rpc("cancel_reservation", {
          _reservation_id: resA1Id,
          _reason: "cross tenant attempt",
        });
        expect(cRpc.error?.code).toBe("42501");
      }

      // A1 staff cannot touch Org B guest via RPC (23503)
      const crossGuest = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestB1Id,
        _booking_source: "phone",
        _arrival_at: futureIso(24),
        _days: 1,
        _rooms: [{ room_id: roomA104Id, adults: 1, children: 0 }],
        _idempotency_key: `cross-guest-${RUN_ID}`,
      });
      expect(crossGuest.error?.code).toBe("23503");

      // Cross-property room rejected on propA1
      const crossRoom = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "phone",
        _arrival_at: futureIso(24),
        _days: 1,
        _rooms: [{ room_id: roomA201Id, adults: 1, children: 0 }],
        _idempotency_key: `cross-room-${RUN_ID}`,
      });
      expect(crossRoom.error?.code).toBe("23503");

      // Cross-org room (Org B room on Prop A1) rejected with 23503
      const crossOrgRoom = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "phone",
        _arrival_at: futureIso(24),
        _days: 1,
        _rooms: [{ room_id: roomB101Id, adults: 1, children: 0 }],
        _idempotency_key: `cross-org-room-${RUN_ID}`,
      });
      expect(crossOrgRoom.error?.code).toBe("23503");

      // Mismatched (orgA, propB1) on guests is blocked by property guard trigger (P0001)
      const guestMismatch = await admin.from("guests").insert({
        org_id: orgAId,
        property_id: propB1Id,
        full_name: "Mismatch Guest",
        mobile: "9888877777",
      });
      expect(guestMismatch.error?.code).toBe("P0001");

      // Composite FK (orgA, propB1) directly enforced with 23503 on reservation_rooms (and reservations)
      const compFk = await admin.from("reservation_rooms").insert({
        org_id: orgAId,
        property_id: propB1Id,
        reservation_id: resA1Id,
        room_id: roomA104Id,
        room_type_id: rtA1DeluxeId,
        adults: 1,
        children: 0,
        currency_code: "INR",
        snapshot_base_occupancy: 2,
        snapshot_rate_paise: 400000,
        snapshot_extra_adult_rate_paise: 100000,
        snapshot_extra_child_rate_paise: 50000,
      });
      expect(compFk.error?.code).toBe("23503");

      await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: resA1Id,
        _reason: "cleanup",
      });
    });
  });

  describe("3. Rolling-24h Math, Departure Guard, Bounds, No-Show & Cancel", () => {
    it("computes departure_at = arrival_at + days * 24 hours regardless of DST timezone and rejects mismatched departure_at (23514)", async () => {
      expect(SUPABASE_DB_URL).toBeTruthy();
      const pg = new PgClient({ connectionString: SUPABASE_DB_URL });
      await pg.connect();
      try {
        // Guard trigger rejects mismatched departure_at (23514) directly in guard_reservations_insert
        let errCode: string | undefined;
        await pg.query("BEGIN");
        try {
          await pg.query(
            `
            INSERT INTO public.reservations (
              org_id, property_id, guest_id, reservation_code, idempotency_key, idempotency_hash,
              booking_source, stay_policy, arrival_at, days, departure_at, created_by
            ) VALUES (
              $1, $2, $3, 'DST99923', $4, $5,
              'phone', 'rolling_24h',
              '2026-03-07T20:00:00Z'::timestamptz, 2,
              '2026-03-09T19:00:00Z'::timestamptz, $6
            );
            `,
            [
              orgAId,
              propA1Id,
              guestA1Id,
              `bad-dep-${RUN_ID}`,
              hashToken(`bad-dep-${RUN_ID}`),
              aFd1.id,
            ]
          );
        } catch (err) {
          errCode = (err as { code?: string }).code;
        } finally {
          await pg.query("ROLLBACK");
        }
        expect(errCode).toBe("23514");

        // Under DST-changing America/New_York session timezone, create_reservation via authenticated JWT
        // STILL sets exact arrival_at + (days * 24 hours) (NOT make_interval(days => 2) = 47h)
        const dstArrival = "2026-03-07T20:00:00Z";
        await pg.query("SET TIME ZONE 'America/New_York'");
        await pg.query("BEGIN");
        await pg.query("SET LOCAL ROLE authenticated");
        await pg.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)",
          [aFd1.id]
        );
        // Set _arrival_at inside [-24h, +366d] window? Use a future date across a US DST transition or test direct math:
        // Wait: guard_room_allocations_insert requires starts_at >= now() - 1 day!
        // In Dec 2026 -> let's test the next DST transition (2027-03-13T20:00:00Z, ~91 days from Dec 2026) under America/New_York!
        const nextUsDstArrival = "2027-03-13T20:00:00Z";
        const { rows } = await pg.query(
          `SELECT out_arrival_at, out_departure_at
           FROM public.create_reservation(
             $1, $2, 'phone', $3::timestamptz, 2,
             jsonb_build_array(jsonb_build_object('room_id', $4::uuid, 'adults', 1, 'children', 0)),
             $5
           )`,
          [
            propA1Id,
            guestA1Id,
            nextUsDstArrival,
            roomA104Id,
            `dst-ok-${RUN_ID}`,
          ]
        );
        await pg.query("ROLLBACK");

        const arrMs = new Date(rows[0].out_arrival_at).getTime();
        const depMs = new Date(rows[0].out_departure_at).getTime();
        expect(depMs - arrMs).toBe(48 * 3600_000);
        // Verify exact departure hour unchanged across DST: 2027-03-15T20:00:00.000Z
        expect(new Date(depMs).toISOString()).toBe("2027-03-15T20:00:00.000Z");
        expect(dstArrival).not.toBe("");
      } finally {
        await pg.end();
      }
    });

    it("accepts walk-in arrival 2 hours in the past, rejects 2 days in the past (P0001), rejects 400 days ahead (22023), and enforces readable 8-char reservation_code", async () => {
      const twoHoursAgo = futureIso(-2);
      const walkInRes = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "walk_in",
        _arrival_at: twoHoursAgo,
        _days: 1,
        _rooms: [{ room_id: roomA104Id, adults: 2, children: 0 }],
        _idempotency_key: `walkin-2h-${RUN_ID}`,
      });
      expect(walkInRes.error).toBeNull();
      const resId = walkInRes.data[0].out_reservation_id as string;
      const code = walkInRes.data[0].out_reservation_code as string;
      expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
      expect(code).not.toMatch(/[0O1IL]/);

      // Walk-in 2 days in the past rejected clearly
      const twoDaysAgo = futureIso(-48);
      const tooOld = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "walk_in",
        _arrival_at: twoDaysAgo,
        _days: 1,
        _rooms: [{ room_id: roomA103Id, adults: 1, children: 0 }],
        _idempotency_key: `walkin-2d-${RUN_ID}`,
      });
      expect(tooOld.error?.code).toBe("P0001");
      expect(tooOld.error?.message).toMatch(/1 day in the past/i);

      // 400 days ahead rejected with 22023
      const farFuture = futureIso(400 * 24);
      const tooFar = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "phone",
        _arrival_at: farFuture,
        _days: 1,
        _rooms: [{ room_id: roomA103Id, adults: 1, children: 0 }],
        _idempotency_key: `far-400d-${RUN_ID}`,
      });
      expect(tooFar.error?.code).toBe("22023");

      // Cleanup walk-in reservation after no-show/cancel test? Cancel it now cleanly:
      const cancelWalkIn = await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: resId,
        _reason: "Cleanup walk-in bounds check",
      });
      expect(cancelWalkIn.error).toBeNull();
    });

    it("blocks mark_reservation_no_show before arrival_at, allows it after arrival_at, requires a cancel reason, and frees rooms while preserving rows", async () => {
      // Future reservation -> mark_reservation_no_show must fail before arrival_at
      const { data: futureRes, error: futErr } = await aFd1.client.rpc(
        "create_reservation",
        {
          _property_id: propA1Id,
          _guest_id: guestA1Id,
          _booking_source: "phone",
          _arrival_at: futureIso(48),
          _days: 1,
          _rooms: [{ room_id: roomA104Id, adults: 1, children: 0 }],
          _idempotency_key: `noshow-fut-${RUN_ID}`,
        }
      );
      expect(futErr).toBeNull();
      const futId = futureRes[0].out_reservation_id as string;

      const earlyNoShow = await aFd1.client.rpc("mark_reservation_no_show", {
        _reservation_id: futId,
        _reason: "Too early",
      });
      expect(earlyNoShow.error?.code).toBe("P0001");
      expect(earlyNoShow.error?.message).toMatch(/before its expected arrival time/i);

      // Cancel requires non-empty reason (22023)
      const blankCancel = await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: futId,
        _reason: "   ",
      });
      expect(blankCancel.error?.code).toBe("22023");

      // Valid cancel transitions status & frees room while keeping rows
      const okCancel = await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: futId,
        _reason: "Guest plans changed",
      });
      expect(okCancel.error).toBeNull();
      expect(okCancel.data.status).toBe("cancelled");

      const { data: rebookAfterCancel, error: rebookCancelErr } =
        await aFd1.client.rpc("create_reservation", {
          _property_id: propA1Id,
          _guest_id: guestA2Id,
          _booking_source: "phone",
          _arrival_at: futureIso(48),
          _days: 1,
          _rooms: [{ room_id: roomA104Id, adults: 1, children: 0 }],
          _idempotency_key: `rebook-after-cancel-${RUN_ID}`,
        });
      expect(rebookCancelErr).toBeNull();
      await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: rebookAfterCancel[0].out_reservation_id,
        _reason: "Cleanup rebook",
      });

      // Walk-in arrived 2h ago -> mark_reservation_no_show succeeds & frees room
      const pastArrival = futureIso(-2);
      const { data: pastRes, error: pastErr } = await aFd1.client.rpc(
        "create_reservation",
        {
          _property_id: propA1Id,
          _guest_id: guestA1Id,
          _booking_source: "phone",
          _arrival_at: pastArrival,
          _days: 2,
          _rooms: [{ room_id: roomA104Id, adults: 2, children: 0 }],
          _idempotency_key: `noshow-past-${RUN_ID}`,
        }
      );
      expect(pastErr).toBeNull();
      const pastId = pastRes[0].out_reservation_id as string;

      const okNoShow = await aFd1.client.rpc("mark_reservation_no_show", {
        _reservation_id: pastId,
        _reason: "Guest did not arrive",
      });
      expect(okNoShow.error).toBeNull();
      expect(okNoShow.data.status).toBe("no_show");

      const { data: rebookAfterNoShow, error: rebookNsErr } =
        await aFd1.client.rpc("create_reservation", {
          _property_id: propA1Id,
          _guest_id: guestA2Id,
          _booking_source: "walk_in",
          _arrival_at: pastArrival,
          _days: 1,
          _rooms: [{ room_id: roomA104Id, adults: 1, children: 0 }],
          _idempotency_key: `rebook-after-ns-${RUN_ID}`,
        });
      expect(rebookNsErr).toBeNull();
      await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: rebookAfterNoShow[0].out_reservation_id,
        _reason: "Cleanup no-show rebook",
      });
    });
  });

  describe("4. list_available_rooms Agreement, Concurrency, Idempotency & Block Exclusion", () => {
    it("agrees between list_available_rooms and create_reservation (blocks, stays, turnaround buffer) and keeps stays out of kind='block' queries", async () => {
      // Enable 60m turnaround temporarily on propA1
      const { error: turnErr } = await aPm1.client
        .from("hotel_settings")
        .update({ turnaround_minutes: 60 })
        .eq("property_id", propA1Id);
      expect(turnErr).toBeNull();

      const targetArr = futureIso(300); // t0 + 300h -> departure t0 + 324h
      // Put a block on roomA101 covering targetArr
      const { data: blk, error: blkErr } = await aPm1.client
        .from("room_allocations")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_id: roomA101Id,
          kind: "block",
          block_type: "out_of_order",
          starts_at: futureIso(299),
          ends_at: futureIso(310),
          reason: "Plumbing repair",
        })
        .select("id")
        .single();
      expect(blkErr).toBeNull();

      // Put a stay on roomA102 ending at futureIso(299.5), so turnaround ends at futureIso(300.5) -> overlaps targetArr!
      const { data: stayRes, error: stayErr } = await aFd1.client.rpc(
        "create_reservation",
        {
          _property_id: propA1Id,
          _guest_id: guestA1Id,
          _booking_source: "phone",
          _arrival_at: futureIso(275.5), // +24h = futureIso(299.5), +60m turnaround = futureIso(300.5)
          _days: 1,
          _rooms: [{ room_id: roomA102Id, adults: 2, children: 0 }],
          _idempotency_key: `stay-turnaround-${RUN_ID}`,
        }
      );
      expect(stayErr).toBeNull();

      // Verify kind = 'block' query never returns the stay on roomA102
      const { data: blockOnly, error: blockQueryErr } = await aFd1.client
        .from("room_allocations")
        .select("id, room_id, kind")
        .eq("property_id", propA1Id)
        .eq("status", "active")
        .eq("kind", "block");
      expect(blockQueryErr).toBeNull();
      expect(blockOnly?.some((r) => r.room_id === roomA101Id)).toBe(true);
      expect(blockOnly?.some((r) => r.room_id === roomA102Id)).toBe(false);

      const { data: avail, error: availErr } = await aFd1.client.rpc(
        "list_available_rooms",
        {
          _property_id: propA1Id,
          _arrival_at: targetArr,
          _days: 1,
        }
      );
      expect(availErr).toBeNull();

      const availIds = (avail as Array<{ out_id: string }>).map((r) => r.out_id);
      // Verify renamed out_* columns are populated
      expect(avail[0]).toHaveProperty("out_id");
      expect(avail[0]).toHaveProperty("out_room_number");
      expect(avail[0]).toHaveProperty("out_floor");
      expect(avail[0]).toHaveProperty("out_wing");
      expect(avail[0]).toHaveProperty("out_room_type_id");

      // Active free rooms 103 & 104 are returned; blocked 101, stay+turnaround 102, retired 199/198 are omitted
      expect(availIds).toContain(roomA103Id);
      expect(availIds).toContain(roomA104Id);
      expect(availIds).not.toContain(roomA101Id);
      expect(availIds).not.toContain(roomA102Id);
      expect(availIds).not.toContain(roomA1RetiredId);
      expect(availIds).not.toContain(roomA1InactiveTypeId);

      // Every active omitted room (101 block, 102 stay) fails create_reservation with 23P01
      const failBlk = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "phone",
        _arrival_at: targetArr,
        _days: 1,
        _rooms: [{ room_id: roomA101Id, adults: 2, children: 0 }],
        _idempotency_key: `agree-blk-${RUN_ID}`,
      });
      expect(failBlk.error?.code).toBe("23P01");

      const failStay = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "phone",
        _arrival_at: targetArr,
        _days: 1,
        _rooms: [{ room_id: roomA102Id, adults: 2, children: 0 }],
        _idempotency_key: `agree-stay-${RUN_ID}`,
      });
      expect(failStay.error?.code).toBe("23P01");

      // Every returned room books cleanly
      const bookedIds: string[] = [];
      for (const roomId of availIds) {
        const res = await aFd1.client.rpc("create_reservation", {
          _property_id: propA1Id,
          _guest_id: guestA1Id,
          _booking_source: "phone",
          _arrival_at: targetArr,
          _days: 1,
          _rooms: [{ room_id: roomId, adults: 2, children: 0 }],
          _idempotency_key: `agree-ok-${roomId}-${RUN_ID}`,
        });
        expect(res.error).toBeNull();
        bookedIds.push(res.data[0].out_reservation_id as string);
      }

      // Booking vs block reverse check: cannot create block over booked roomA103
      const blkOverStay = await aPm1.client.from("room_allocations").insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_id: roomA103Id,
        kind: "block",
        block_type: "out_of_service",
        starts_at: futureIso(305),
        ends_at: futureIso(310),
        reason: "Overlap check",
      });
      expect(blkOverStay.error?.code).toBe("23P01");

      // Cleanup
      for (const rid of [...bookedIds, stayRes[0].out_reservation_id as string]) {
        await aFd1.client.rpc("cancel_reservation", {
          _reservation_id: rid,
          _reason: "Cleanup availability test",
        });
      }
      await aPm1.client
        .from("room_allocations")
        .update({ status: "released", release_note: "Cleanup" })
        .eq("id", blk!.id);
      await aPm1.client
        .from("hotel_settings")
        .update({ turnaround_minutes: 0 })
        .eq("property_id", propA1Id);
    });

    it("handles idempotent replay cleanly, rejects payload mismatch on reused key (23505), and serializes two receptionists concurrently booking the same room (23P01)", async () => {
      const idempArr = futureIso(400);
      const idempKey = `idemp-${RUN_ID}`;
      const payload = {
        _property_id: propA1Id,
        _guest_id: guestA1Id,
        _booking_source: "phone",
        _arrival_at: idempArr,
        _days: 2,
        _rooms: [{ room_id: roomA103Id, adults: 2, children: 1 }],
        _idempotency_key: idempKey,
      };

      const first = await aFd1.client.rpc("create_reservation", payload);
      expect(first.error).toBeNull();
      expect(first.data[0].out_was_replay).toBe(false);

      const replay = await aFd1.client.rpc("create_reservation", payload);
      expect(replay.error).toBeNull();
      expect(replay.data[0].out_was_replay).toBe(true);
      expect(replay.data[0].out_reservation_id).toBe(
        first.data[0].out_reservation_id
      );
      expect(replay.data[0].out_reservation_code).toBe(
        first.data[0].out_reservation_code
      );

      // Same idempotency_key with changed days must fail 23505
      const mismatch = await aFd1.client.rpc("create_reservation", {
        ...payload,
        _days: 3,
      });
      expect(mismatch.error?.code).toBe("23505");

      // Rate snapshot remains 400000 even if room_types base_rate_paise increases to 650000
      const { error: rtUpdErr } = await aPm1.client
        .from("room_types")
        .update({ base_rate_paise: 650000 })
        .eq("id", rtA1DeluxeId);
      expect(rtUpdErr).toBeNull();

      const { data: snapRow, error: snapErr } = await aFd1.client
        .from("reservation_rooms")
        .select(
          "snapshot_rate_paise, snapshot_extra_adult_rate_paise, snapshot_extra_child_rate_paise, snapshot_base_occupancy, currency_code"
        )
        .eq("reservation_id", first.data[0].out_reservation_id)
        .single();
      expect(snapErr).toBeNull();
      expect(snapRow?.snapshot_rate_paise).toBe(400000);
      expect(snapRow?.snapshot_extra_adult_rate_paise).toBe(100000);
      expect(snapRow?.snapshot_extra_child_rate_paise).toBe(50000);
      expect(snapRow?.snapshot_base_occupancy).toBe(2);
      expect(snapRow?.currency_code).toBe("INR");

      // Restore base rate
      await aPm1.client
        .from("room_types")
        .update({ base_rate_paise: 400000 })
        .eq("id", rtA1DeluxeId);

      // Concurrency: two receptionists (aFd1 & aFd2) simultaneously book roomA104 for overlapping window
      const raceArr = futureIso(500);
      const [r1, r2] = await Promise.all([
        aFd1.client.rpc("create_reservation", {
          _property_id: propA1Id,
          _guest_id: guestA1Id,
          _booking_source: "walk_in",
          _arrival_at: raceArr,
          _days: 1,
          _rooms: [{ room_id: roomA104Id, adults: 2, children: 0 }],
          _idempotency_key: `race-1-${RUN_ID}`,
        }),
        aFd2.client.rpc("create_reservation", {
          _property_id: propA1Id,
          _guest_id: guestA2Id,
          _booking_source: "phone",
          _arrival_at: raceArr,
          _days: 1,
          _rooms: [{ room_id: roomA104Id, adults: 1, children: 0 }],
          _idempotency_key: `race-2-${RUN_ID}`,
        }),
      ]);

      const successes = [r1, r2].filter((r) => !r.error);
      const failures = [r1, r2].filter((r) => Boolean(r.error));
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].error?.code).toBe("23P01");

      // Cleanup
      await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: first.data[0].out_reservation_id,
        _reason: "Cleanup idemp",
      });
      await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: successes[0].data[0].out_reservation_id,
        _reason: "Cleanup race",
      });
    });

    it("rejects parties larger than the room type capacity (max_adults, max_children, max_occupancy) with 23514", async () => {
      // rtA1DeluxeId: max_adults=3, max_children=2, max_occupancy=4
      const capArr = futureIso(550);
      const cases = [
        { label: "too-many-adults", adults: 4, children: 0 },
        { label: "too-many-children", adults: 1, children: 3 },
        { label: "exceeds-total-max-occ", adults: 3, children: 2 },
      ];

      for (const c of cases) {
        const res = await aFd1.client.rpc("create_reservation", {
          _property_id: propA1Id,
          _guest_id: guestA1Id,
          _booking_source: "phone",
          _arrival_at: capArr,
          _days: 1,
          _rooms: [{ room_id: roomA104Id, adults: c.adults, children: c.children }],
          _idempotency_key: `cap-${c.label}-${RUN_ID}`,
        });
        expect(res.error?.code).toBe("23514");
        expect(res.error?.message).toMatch(/exceeds capacity/i);
      }
    });
  });

  describe("5. Audit Logs & Guest Identity Privacy", () => {
    it("writes accurate audit_logs for guests, reservations, and reservation_rooms and NEVER puts id_last4 into audit metadata JSON", async () => {
      const secretLast4Insert = "8742";
      const secretLast4Update = "5913";

      const { data: privGuest, error: pgErr } = await aFd1.client
        .from("guests")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          full_name: "Privacy Audit Guest",
          mobile: "9777766666",
        })
        .select("id")
        .single();
      expect(pgErr).toBeNull();
      const privGuestId = privGuest!.id as string;

      const { data: privIdentity, error: piErr } = await aFd1.client
        .from("guest_identities")
        .insert({
          org_id: orgAId,
          property_id: propA1Id,
          guest_id: privGuestId,
          id_type: "driving_licence",
          id_last4: secretLast4Insert,
        })
        .select("id")
        .single();
      expect(piErr).toBeNull();
      const privIdentityId = privIdentity!.id as string;

      const { error: piUpdErr } = await aFd1.client
        .from("guest_identities")
        .update({ id_type: "passport", id_last4: secretLast4Update })
        .eq("id", privIdentityId);
      expect(piUpdErr).toBeNull();

      const { data: resOut, error: rErr } = await aFd1.client.rpc(
        "create_reservation",
        {
          _property_id: propA1Id,
          _guest_id: privGuestId,
          _booking_source: "phone",
          _arrival_at: futureIso(600),
          _days: 1,
          _rooms: [{ room_id: roomA104Id, adults: 2, children: 0 }],
          _idempotency_key: `audit-check-${RUN_ID}`,
        }
      );
      expect(rErr).toBeNull();
      const resId = resOut[0].out_reservation_id as string;

      const { data: rrRow } = await aFd1.client
        .from("reservation_rooms")
        .select("id")
        .eq("reservation_id", resId)
        .single();

      // Update reservation internal_notes to verify update audit payload
      const { error: resUpdErr } = await aFd1.client
        .from("reservations")
        .update({ internal_notes: "Audit note check" })
        .eq("id", resId);
      expect(resUpdErr).toBeNull();

      const { data: audits, error: auditErr } = await admin
        .from("audit_logs")
        .select("org_id, property_id, actor_user_id, action, entity_type, entity_id, metadata")
        .eq("org_id", orgAId);
      expect(auditErr).toBeNull();

      const guestAudit = audits!.find(
        (a) => a.entity_type === "guests" && a.entity_id === privGuestId
      );
      expect(guestAudit).toBeDefined();
      expect(guestAudit!.org_id).toBe(orgAId);
      expect(guestAudit!.property_id).toBe(propA1Id);
      expect(guestAudit!.actor_user_id).toBe(aFd1.id);

      const resCreateAudit = audits!.find(
        (a) =>
          a.entity_type === "reservations" &&
          a.entity_id === resId &&
          a.action === "reservations.created"
      );
      expect(resCreateAudit).toBeDefined();
      expect(resCreateAudit!.org_id).toBe(orgAId);
      expect(resCreateAudit!.property_id).toBe(propA1Id);
      expect(resCreateAudit!.actor_user_id).toBe(aFd1.id);

      const resUpdateAudit = audits!.find(
        (a) =>
          a.entity_type === "reservations" &&
          a.entity_id === resId &&
          a.action === "reservations.updated"
      );
      expect(resUpdateAudit).toBeDefined();
      expect(resUpdateAudit!.org_id).toBe(orgAId);
      expect(resUpdateAudit!.property_id).toBe(propA1Id);
      expect(resUpdateAudit!.metadata.after.internal_notes).toBe(
        "Audit note check"
      );

      const rrAudit = audits!.find(
        (a) =>
          a.entity_type === "reservation_rooms" && a.entity_id === rrRow!.id
      );
      expect(rrAudit).toBeDefined();
      expect(rrAudit!.org_id).toBe(orgAId);
      expect(rrAudit!.property_id).toBe(propA1Id);
      expect(rrAudit!.actor_user_id).toBe(aFd1.id);

      const idAudits = audits!.filter(
        (a) =>
          a.entity_type === "guest_identities" &&
          a.entity_id === privIdentityId
      );
      expect(idAudits.length).toBeGreaterThanOrEqual(2);
      const idInsertAudit = idAudits.find(
        (a) => a.action === "guest_identities.created"
      );
      const idUpdateAudit = idAudits.find(
        (a) => a.action === "guest_identities.updated"
      );
      expect(idInsertAudit?.metadata?.after?.id_last4_set).toBe(true);
      expect(idUpdateAudit?.metadata?.id_last4_changed).toBe(true);

      const { data: resHistoryRows, error: rhErr } = await admin
        .from("reservation_history")
        .select("*")
        .eq("org_id", orgAId);
      expect(rhErr).toBeNull();

      // Search ALL serialized audit_logs & reservation_history JSON in Org A for secret last4 digits
      const serializedAllAudits = JSON.stringify({
        audits,
        resHistoryRows,
      });
      expect(serializedAllAudits).not.toContain(secretLast4Insert);
      expect(serializedAllAudits).not.toContain(secretLast4Update);
      expect(serializedAllAudits).not.toContain('"id_last4"');

      // Cleanup
      await aFd1.client.rpc("cancel_reservation", {
        _reservation_id: resId,
        _reason: "Cleanup audit privacy test",
      });
    });
  });
});
