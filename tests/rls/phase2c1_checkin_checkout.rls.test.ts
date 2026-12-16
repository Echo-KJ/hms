import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL;

if (
  !SUPABASE_URL ||
  !SUPABASE_ANON_KEY ||
  !SUPABASE_SERVICE_ROLE_KEY ||
  !SUPABASE_DB_URL
) {
  throw new Error(
    "Missing NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, or SUPABASE_DB_URL in .env.test.local"
  );
}

const PASSWORD = "TestPassword!2026";
const RUN_ID = `p2c1-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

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

function offsetIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3600_000).toISOString();
}

describe("Phase 2c-1 Check-In, Check-Out, Stay Guests & Room Occupancy RLS Suite", () => {
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const anon = makeAnonClient();

  let orgAId: string;
  let propA1Id: string;
  let propA2Id: string;
  let orgBId: string;
  let propB1Id: string;

  let rtA1StdId: string;
  let rtA1SuiteId: string;
  let rtA2StdId: string;
  let rtB1StdId: string;

  let roomC1SuiteId: string;
  let roomA201Id: string;
  let roomB101Id: string;

  let guestWithId: string;
  let guestNoId: string;
  let guestMultiId: string;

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

  let roomSeq = 1;
  async function freshRoom(
    status: "available" | "dirty" = "available",
    roomTypeId?: string
  ): Promise<string> {
    const seq = roomSeq++;
    const num = `R${seq.toString().padStart(3, "0")}`;
    const { data, error } = await aPm1.client
      .from("rooms")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        room_type_id: roomTypeId ?? rtA1StdId,
        room_number: num,
        floor: "1",
        wing: "Main",
        status,
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    return data!.id as string;
  }

  async function seedCustomRoom(
    client: SupabaseClient,
    orgId: string,
    propertyId: string,
    roomTypeId: string,
    roomNumber: string
  ): Promise<string> {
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
  }

  async function createRes(
    client: SupabaseClient,
    guestId: string,
    arrivalIso: string,
    days: number,
    rooms: { room_id: string; adults: number; children: number }[],
    keyTag: string,
    source: "phone" | "walk_in" = "phone"
  ): Promise<{
    id: string;
    code: string;
    resRoomIds: string[];
    byRoom: Record<string, string>;
  }> {
    const { data, error } = await client.rpc("create_reservation", {
      _property_id: propA1Id,
      _guest_id: guestId,
      _booking_source: source,
      _arrival_at: arrivalIso,
      _days: days,
      _rooms: rooms,
      _idempotency_key: `res-${keyTag}-${RUN_ID}`,
    });
    expect(error).toBeNull();
    const resId = data[0].out_reservation_id as string;
    const code = data[0].out_reservation_code as string;
    const { data: rrRows, error: rrErr } = await admin
      .from("reservation_rooms")
      .select("id, room_id")
      .eq("reservation_id", resId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true });
    expect(rrErr).toBeNull();
    const byRoom: Record<string, string> = {};
    for (const r of rrRows ?? []) {
      byRoom[r.room_id as string] = r.id as string;
    }
    return {
      id: resId,
      code,
      resRoomIds: (rrRows ?? []).map((r) => r.id as string),
      byRoom,
    };
  }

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

    const { data: orgAData, error: orgAErr } = await aOwner.client.rpc(
      "create_org_with_owner",
      {
        _org_name: `Org A 2c1 ${RUN_ID}`,
        _org_slug: `org-a-2c1-${RUN_ID}`.toLowerCase(),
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
        _org_name: `Org B 2c1 ${RUN_ID}`,
        _org_slug: `org-b-2c1-${RUN_ID}`.toLowerCase(),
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
          expires_at: offsetIso(2),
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

    const { data: rtStd, error: rtStdErr } = await aPm1.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "STD",
        name: "Standard 2c1",
        base_occupancy: 2,
        max_occupancy: 4,
        max_adults: 3,
        max_children: 2,
        base_rate_paise: 300000,
        extra_adult_rate_paise: 80000,
        extra_child_rate_paise: 40000,
      })
      .select("id")
      .single();
    expect(rtStdErr).toBeNull();
    rtA1StdId = rtStd!.id;

    const { data: rtSuite, error: rtSuiteErr } = await aPm1.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "STE",
        name: "Suite 2c1",
        base_occupancy: 2,
        max_occupancy: 4,
        max_adults: 2,
        max_children: 2,
        base_rate_paise: 700000,
        extra_adult_rate_paise: 150000,
        extra_child_rate_paise: 75000,
      })
      .select("id")
      .single();
    expect(rtSuiteErr).toBeNull();
    rtA1SuiteId = rtSuite!.id;

    const { data: rtA2, error: rtA2Err } = await aPm2.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA2Id,
        code: "STD",
        name: "A2 Standard",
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
        name: "B1 Standard",
        base_rate_paise: 300000,
      })
      .select("id")
      .single();
    expect(rtB1Err).toBeNull();
    rtB1StdId = rtB1!.id;

    roomC1SuiteId = await seedCustomRoom(
      aPm1.client,
      orgAId,
      propA1Id,
      rtA1SuiteId,
      "CS1"
    );
    roomA201Id = await seedCustomRoom(
      aPm2.client,
      orgAId,
      propA2Id,
      rtA2StdId,
      "A201"
    );
    roomB101Id = await seedCustomRoom(
      bOwner.client,
      orgBId,
      propB1Id,
      rtB1StdId,
      "B101"
    );

    const { data: g1, error: g1Err } = await aFd1.client
      .from("guests")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        full_name: "Arjun Nair",
        mobile: "9811112222",
      })
      .select("id")
      .single();
    expect(g1Err).toBeNull();
    guestWithId = g1!.id;

    const { error: gi1Err } = await aFd1.client.from("guest_identities").insert({
      org_id: orgAId,
      property_id: propA1Id,
      guest_id: guestWithId,
      id_type: "aadhaar",
      id_last4: "Z9Q7",
    });
    expect(gi1Err).toBeNull();

    const { data: g2, error: g2Err } = await aFd1.client
      .from("guests")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        full_name: "Deepa Kulkarni",
        mobile: "9822223333",
      })
      .select("id")
      .single();
    expect(g2Err).toBeNull();
    guestNoId = g2!.id;

    const { data: g3, error: g3Err } = await aFd1.client
      .from("guests")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        full_name: "Kiran Deshmukh",
        mobile: "9833334444",
      })
      .select("id")
      .single();
    expect(g3Err).toBeNull();
    guestMultiId = g3!.id;
  });

  describe("1. Access Isolation, Privilege Revokes, Session Flag Containment & Occupancy", () => {
    it("enforces stay_guests, reservation direct UPDATE 42501, flag containment, and list_room_occupancy zero-PII isolation", async () => {
      const rmOcc = await freshRoom();
      const rmRes = await freshRoom();
      const rmVac = await freshRoom();

      const r1 = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(-0.2),
        1,
        [{ room_id: rmOcc, adults: 1, children: 0 }],
        "sec-r1",
        "walk_in"
      );
      const { data: ciData, error: ciErr } = await aFd1.client.rpc(
        "check_in_reservation",
        {
          _reservation_id: r1.id,
          _idempotency_key: `ci-sec-r1-${RUN_ID}`,
        }
      );
      expect(ciErr).toBeNull();
      expect(ciData[0].out_status).toBe("checked_in");

      const r2 = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(2),
        1,
        [{ room_id: rmRes, adults: 1, children: 0 }],
        "sec-r2"
      );

      // stay_guests visible to owner, admin, pm1, fd1; ZERO rows for accounting, housekeeping, pm2, inactive, orgB, anon
      for (const okClient of [aOwner.client, aAdmin.client, aPm1.client, aFd1.client]) {
        const { data: sgRows, error: sgErr } = await okClient
          .from("stay_guests")
          .select("id, full_name, id_type, id_last4")
          .eq("reservation_id", r1.id);
        expect(sgErr).toBeNull();
        expect(sgRows?.length).toBe(1);
        expect(sgRows?.[0].id_last4).toBe("Z9Q7");
      }

      for (const deniedClient of [
        aAcc1.client,
        aHk1.client,
        aPm2.client,
        aInactive.client,
        bOwner.client,
      ]) {
        const { data: sgRows, error: sgErr } = await deniedClient
          .from("stay_guests")
          .select("id")
          .eq("reservation_id", r1.id);
        expect(sgErr).toBeNull();
        expect(sgRows).toEqual([]);
      }

      const { error: anonSgErr } = await anon
        .from("stay_guests")
        .select("id")
        .eq("reservation_id", r1.id);
      expect(anonSgErr?.code).toBe("42501");

      // Direct INSERT / UPDATE / DELETE on stay_guests blocked (42501)
      const { error: insSgErr } = await aOwner.client.from("stay_guests").insert({
        org_id: orgAId,
        property_id: propA1Id,
        reservation_id: r1.id,
        reservation_room_id: r1.resRoomIds[0],
        full_name: "Forged",
        guest_kind: "adult",
      });
      expect(insSgErr?.code).toBe("42501");

      const { error: updSgErr } = await aOwner.client
        .from("stay_guests")
        .update({ full_name: "Hijack" })
        .eq("reservation_id", r1.id);
      expect(updSgErr?.code).toBe("42501");

      const { error: delSgErr } = await aOwner.client
        .from("stay_guests")
        .delete()
        .eq("reservation_id", r1.id);
      expect(delSgErr?.code).toBe("42501");

      // Direct UPDATE of status, checked_in_at, due_out_at, checked_out_at fails 42501 & leaves row unchanged
      for (const payload of [
        { status: "checked_out" },
        { checked_in_at: offsetIso(-5) },
        { due_out_at: offsetIso(48) },
        { checked_out_at: offsetIso(0) },
      ]) {
        const { error: directResErr } = await aOwner.client
          .from("reservations")
          .update(payload)
          .eq("id", r1.id);
        expect(directResErr?.code).toBe("42501");
      }

      const { data: afterDirectRes } = await admin
        .from("reservations")
        .select("status, checked_out_at")
        .eq("id", r1.id)
        .single();
      expect(afterDirectRes?.status).toBe("checked_in");
      expect(afterDirectRes?.checked_out_at).toBeNull();

      // Unauthorized roles cannot invoke 2c-1 RPCs
      for (const rpcDenied of [aHk1.client, aAcc1.client, aPm2.client, bOwner.client, anon]) {
        const ciDeny = await rpcDenied.rpc("check_in_reservation", {
          _reservation_id: r2.id,
          _idempotency_key: `deny-ci-${RUN_ID}`,
        });
        expect(ciDeny.error?.code).toBe("42501");

        const ugDeny = await rpcDenied.rpc("update_stay_guests", {
          _reservation_room_id: r1.resRoomIds[0],
          _guests: [{ full_name: "X", guest_kind: "adult" }],
        });
        expect(ugDeny.error?.code).toBe("42501");

        const coDeny = await rpcDenied.rpc("check_out_reservation", {
          _reservation_id: r1.id,
          _idempotency_key: `deny-co-${RUN_ID}`,
        });
        expect(coDeny.error?.code).toBe("42501");
      }

      // list_room_occupancy returns ZERO guest/reservation PII keys and allows housekeeping & accounting
      const { data: hkOcc, error: hkOccErr } = await aHk1.client.rpc(
        "list_room_occupancy",
        { _property_id: propA1Id }
      );
      expect(hkOccErr).toBeNull();
      const occList = (hkOcc ?? []) as Array<Record<string, unknown>>;
      expect(occList.length).toBeGreaterThan(0);
      for (const row of occList) {
        expect(Object.keys(row).sort()).toEqual(["out_occupancy_state", "out_room_id"]);
      }
      const occMap = new Map(occList.map((o) => [o.out_room_id, o.out_occupancy_state]));
      expect(occMap.get(rmOcc)).toBe("occupied");
      expect(occMap.get(rmRes)).toBe("reserved_today");
      expect(occMap.get(rmVac)).toBe("vacant");

      const { error: accOccErr } = await aAcc1.client.rpc("list_room_occupancy", {
        _property_id: propA1Id,
      });
      expect(accOccErr).toBeNull();

      for (const badOcc of [aPm2.client, aInactive.client, bOwner.client, anon]) {
        const { error: occDenyErr } = await badOcc.rpc("list_room_occupancy", {
          _property_id: propA1Id,
        });
        expect(occDenyErr?.code).toBe("42501");
      }

      // Client cannot call set_config via PostgREST RPC to flip hms.* flags
      const setCfgRpc = await aOwner.client.rpc("set_config", {
        setting_name: "hms.allow_res_lifecycle_write",
        new_value: "on",
        is_local: true,
      });
      expect(setCfgRpc.error).not.toBeNull();

      // Same Pg session after failed check_in_reservation (23P01 swapping r2 onto occupied rmOcc) leaves zero hms.* flags 'on'
      const pg = new PgClient({ connectionString: SUPABASE_DB_URL });
      await pg.connect();
      try {
        await pg.query("BEGIN");
        await pg.query("SET LOCAL ROLE authenticated");
        await pg.query(
          "SELECT set_config('request.jwt.claims', $1, true)",
          [JSON.stringify({ sub: aFd1.id, role: "authenticated" })]
        );

        let failedCode: string | undefined;
        await pg.query("SAVEPOINT before_ci_collision");
        try {
          await pg.query(
            "SELECT * FROM public.check_in_reservation($1::uuid, $2::text, $3::jsonb)",
            [
              r2.id,
              `sess-collide-${RUN_ID}`,
              JSON.stringify([{ reservation_room_id: r2.resRoomIds[0], room_id: rmOcc }]),
            ]
          );
        } catch (e: unknown) {
          failedCode = (e as { code?: string }).code;
          await pg.query("ROLLBACK TO SAVEPOINT before_ci_collision");
        }
        expect(failedCode).toBe("23P01");

        const flags = await pg.query(`
          SELECT
            current_setting('hms.allow_res_lifecycle_write', true) AS f1,
            current_setting('hms.allow_checkin_room_update', true) AS f2,
            current_setting('hms.allow_stay_guests_write', true) AS f3,
            current_setting('hms.allow_checkout_dirty', true) AS f4
        `);
        expect(flags.rows[0].f1 || "").not.toBe("on");
        expect(flags.rows[0].f2 || "").not.toBe("on");
        expect(flags.rows[0].f3 || "").not.toBe("on");
        expect(flags.rows[0].f4 || "").not.toBe("on");

        // Trigger blocks direct stay_guests INSERT if flag is NOT set
        let sgTriggerErr: string | undefined;
        await pg.query("RESET ROLE");
        await pg.query("SAVEPOINT before_sg_trig");
        try {
          await pg.query(
            `INSERT INTO public.stay_guests (org_id, property_id, reservation_id, reservation_room_id, full_name, guest_kind)
             VALUES ($1, $2, $3, $4, 'Trigger Bypass Try', 'adult')`,
            [orgAId, propA1Id, r1.id, r1.resRoomIds[0]]
          );
        } catch (e: unknown) {
          sgTriggerErr = (e as { code?: string }).code;
          await pg.query("ROLLBACK TO SAVEPOINT before_sg_trig");
        }
        expect(sgTriggerErr).toBe("42501");

        await pg.query("ROLLBACK");
      } finally {
        await pg.end();
      }
    });
  });

  describe("2. Check-In Window, Readiness, Primary ID, Returning Guest Upsert & Validation", () => {
    it("enforces 12h arrival window, physical room readiness, missing ID check, and manager overrides with required reasons", async () => {
      const rmEarly = await freshRoom();
      const rmDirty = await freshRoom("dirty");

      const earlyRes = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(24),
        1,
        [{ room_id: rmEarly, adults: 1, children: 0 }],
        "early-ci"
      );

      const fdEarly = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: earlyRes.id,
        _idempotency_key: `fd-early-${RUN_ID}`,
      });
      expect(fdEarly.error?.code).toBe("P0001");
      expect(fdEarly.error?.message).toMatch(/12 hours before expected arrival/i);

      const fdTryOverride = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: earlyRes.id,
        _idempotency_key: `fd-early-ov-${RUN_ID}`,
        _allow_early_checkin_override: true,
        _override_reason: "VIP asked early",
      });
      expect(fdTryOverride.error?.code).toBe("42501");

      const pmNoReason = await aPm1.client.rpc("check_in_reservation", {
        _reservation_id: earlyRes.id,
        _idempotency_key: `pm-early-noreason-${RUN_ID}`,
        _allow_early_checkin_override: true,
      });
      expect(pmNoReason.error?.code).toBe("22023");

      const rmMissingIdReady = await freshRoom();
      const readyNoIdRes = await createRes(
        aFd1.client,
        guestNoId,
        offsetIso(0),
        1,
        [{ room_id: rmMissingIdReady, adults: 1, children: 0 }],
        "ready-noid",
        "walk_in"
      );

      // front_desk blocked when primary guest has no ID on an available room
      const fdNoId = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: readyNoIdRes.id,
        _idempotency_key: `fd-noid-${RUN_ID}`,
      });
      expect(fdNoId.error?.code).toBe("P0001");
      expect(fdNoId.error?.message).toMatch(/Primary guest ID type and last 4/i);

      // Manager without allow_missing_id_override also blocked
      const pmNoIdFlag = await aPm1.client.rpc("check_in_reservation", {
        _reservation_id: readyNoIdRes.id,
        _idempotency_key: `pm-noid-noflag-${RUN_ID}`,
      });
      expect(pmNoIdFlag.error?.code).toBe("P0001");
      expect(pmNoIdFlag.error?.message).toMatch(/Primary guest ID type and last 4/i);

      const dirtyNoIdRes = await createRes(
        aFd1.client,
        guestNoId,
        offsetIso(0),
        1,
        [{ room_id: rmDirty, adults: 1, children: 0 }],
        "dirty-noid",
        "walk_in"
      );

      const fdDirty = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: dirtyNoIdRes.id,
        _idempotency_key: `fd-dirty-${RUN_ID}`,
        _primary_id_type: "pan",
        _primary_id_last4: "P7Q9",
      });
      expect(fdDirty.error?.code).toBe("P0001");
      expect(fdDirty.error?.message).toMatch(/not ready for check-in/i);

      const pmOverride = await aPm1.client.rpc("check_in_reservation", {
        _reservation_id: dirtyNoIdRes.id,
        _idempotency_key: `pm-dirty-noid-${RUN_ID}`,
        _allow_dirty_override: true,
        _allow_missing_id_override: true,
        _override_reason: "Manager approved walk-in while room finishing inspection",
      });
      expect(pmOverride.error).toBeNull();
      expect(pmOverride.data[0].out_status).toBe("checked_in");
    });

    it("handles returning guest identity upsert without leaking id_last4 digits into audit_logs", async () => {
      const rmUpsert = await freshRoom();
      const secretOldLast4 = "Z9Q7";
      const secretNewLast4 = "K4M8";

      const retRes = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: rmUpsert, adults: 2, children: 1 }],
        "returning-upsert",
        "walk_in"
      );

      const ciUpsert = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: retRes.id,
        _idempotency_key: `ci-ret-upsert-${RUN_ID}`,
        _primary_id_type: "passport",
        _primary_id_last4: secretNewLast4.toLowerCase(),
      });
      expect(ciUpsert.error).toBeNull();
      expect(ciUpsert.data[0].out_status).toBe("checked_in");

      const { data: giRow } = await aFd1.client
        .from("guest_identities")
        .select("id, id_type, id_last4")
        .eq("guest_id", guestWithId)
        .single();
      expect(giRow?.id_type).toBe("passport");
      expect(giRow?.id_last4).toBe(secretNewLast4);

      const { data: sgPrimary } = await aFd1.client
        .from("stay_guests")
        .select("full_name, is_primary, id_type, id_last4")
        .eq("reservation_id", retRes.id)
        .eq("is_primary", true)
        .single();
      expect(sgPrimary?.id_type).toBe("passport");
      expect(sgPrimary?.id_last4).toBe(secretNewLast4);

      const { data: audits, error: auditErr } = await admin
        .from("audit_logs")
        .select("action, entity_type, entity_id, metadata")
        .eq("org_id", orgAId)
        .in("entity_type", ["guest_identities", "stay_guests"]);
      expect(auditErr).toBeNull();

      const giUpdated = audits!.find(
        (a) =>
          a.entity_type === "guest_identities" &&
          a.entity_id === giRow!.id &&
          a.action === "guest_identities.updated"
      );
      expect(giUpdated).toBeDefined();
      expect(giUpdated!.metadata.after.id_type).toBe("passport");
      expect(giUpdated!.metadata.id_last4_changed).toBe(true);

      const sgAudit = audits!.find(
        (a) =>
          a.entity_type === "stay_guests" &&
          a.action === "stay_guests.created" &&
          a.metadata.reservation_id === retRes.id
      );
      expect(sgAudit).toBeDefined();
      expect(sgAudit!.metadata.after.id_last4_set).toBe(true);

      const serialized = JSON.stringify(audits);
      expect(serialized).not.toContain(secretOldLast4);
      expect(serialized).not.toContain(secretNewLast4);
      expect(serialized).not.toContain('"id_last4"');
    });

    it("rejects foreign reservation_room_id, missing named adult on room 2, child-only rooms, and unflagged primary capacity overflow", async () => {
      const rmMulti1 = await freshRoom();
      const rmMulti2 = await freshRoom();
      const rmSingle = await freshRoom();
      const rmOther = await freshRoom();

      const otherRes = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(72),
        1,
        [{ room_id: rmOther, adults: 1, children: 0 }],
        "foreign-rr"
      );

      const twoRoomRes = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [
          { room_id: rmMulti1, adults: 2, children: 1 },
          { room_id: rmMulti2, adults: 2, children: 0 },
        ],
        "two-room-val",
        "walk_in"
      );
      const rr1Id = twoRoomRes.byRoom[rmMulti1];
      const rr2Id = twoRoomRes.byRoom[rmMulti2];

      const foreignAssignErr = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: twoRoomRes.id,
        _idempotency_key: `bad-foreign-rr-${RUN_ID}`,
        _room_assignments: [
          {
            reservation_room_id: otherRes.resRoomIds[0],
            adults: 1,
            children: 0,
            stay_guests: [
              { full_name: "Intruder", guest_kind: "adult", is_primary: true },
            ],
          },
        ],
      });
      expect(foreignAssignErr.error?.code).toBe("23503");

      const room2MissingErr = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: twoRoomRes.id,
        _idempotency_key: `bad-r2-missing-${RUN_ID}`,
        _room_assignments: [
          {
            reservation_room_id: twoRoomRes.resRoomIds[0],
            stay_guests: [
              { full_name: "Arjun Nair", guest_kind: "adult", is_primary: true },
            ],
          },
        ],
      });
      expect(room2MissingErr.error?.code).toBe("22023");
      expect(room2MissingErr.error?.message).toMatch(/At least one named adult is required/i);

      const childOnlyErr = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: twoRoomRes.id,
        _idempotency_key: `bad-child-only-${RUN_ID}`,
        _room_assignments: [
          {
            reservation_room_id: rr1Id,
            stay_guests: [
              { full_name: "Arjun Nair", guest_kind: "adult", is_primary: true },
            ],
          },
          {
            reservation_room_id: rr2Id,
            stay_guests: [{ full_name: "Child Two", guest_kind: "child" }],
          },
        ],
      });
      expect(childOnlyErr.error?.code).toBe("22023");
      expect(childOnlyErr.error?.message).toMatch(/At least one named adult is required/i);

      const singleAdultRes = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: rmSingle, adults: 1, children: 0 }],
        "no-primary-flag",
        "walk_in"
      );
      const noPrimaryErr = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: singleAdultRes.id,
        _idempotency_key: `bad-no-primary-${RUN_ID}`,
        _room_assignments: [
          {
            reservation_room_id: singleAdultRes.resRoomIds[0],
            stay_guests: [
              { full_name: "Unflagged Companion", guest_kind: "adult", is_primary: false },
            ],
          },
        ],
      });
      expect(noPrimaryErr.error?.code).toBe("23514");
      expect(noPrimaryErr.error?.message).toMatch(/primary adult guest|adult count increased/i);

      const okTwoRoom = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: twoRoomRes.id,
        _idempotency_key: `ok-two-room-${RUN_ID}`,
        _room_assignments: [
          {
            reservation_room_id: rr1Id,
            stay_guests: [
              { full_name: "Arjun Nair", guest_kind: "adult", is_primary: true },
              { full_name: "Little Nair", guest_kind: "child" },
            ],
          },
          {
            reservation_room_id: rr2Id,
            stay_guests: [
              { full_name: "Suresh Rao", guest_kind: "adult", is_primary: false },
            ],
          },
        ],
      });
      expect(okTwoRoom.error).toBeNull();
      expect(okTwoRoom.data[0].out_status).toBe("checked_in");
    });

    it("allows same-type room swap keeping rate snapshot & recording room_changed, while blocking cross-type and cross-property swaps", async () => {
      const rmOrig = await freshRoom();
      const rmSameType = await freshRoom();

      const swapRes = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: rmOrig, adults: 1, children: 0 }],
        "same-type-swap",
        "walk_in"
      );

      // Cross-property / cross-org swap targets blocked (23503)
      for (const foreignRoomId of [roomA201Id, roomB101Id]) {
        const { error: foreignRmErr } = await aOwner.client.rpc(
          "check_in_reservation",
          {
            _reservation_id: swapRes.id,
            _idempotency_key: `bad-foreign-rm-${foreignRoomId}-${RUN_ID}`,
            _room_assignments: [
              { reservation_room_id: swapRes.resRoomIds[0], room_id: foreignRoomId },
            ],
          }
        );
        expect(foreignRmErr?.code).toBe("23503");
      }

      // Cross-type swap (Standard -> Suite) blocked (P0001)
      const crossTypeErr = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: swapRes.id,
        _idempotency_key: `bad-cross-type-${RUN_ID}`,
        _room_assignments: [
          { reservation_room_id: swapRes.resRoomIds[0], room_id: roomC1SuiteId },
        ],
      });
      expect(crossTypeErr.error?.code).toBe("P0001");
      expect(crossTypeErr.error?.message).toMatch(/different room type/i);

      // Same-type swap succeeds
      const okSwap = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: swapRes.id,
        _idempotency_key: `ok-same-swap-${RUN_ID}`,
        _room_assignments: [
          { reservation_room_id: swapRes.resRoomIds[0], room_id: rmSameType },
        ],
      });
      expect(okSwap.error).toBeNull();

      const { data: rrRow } = await aFd1.client
        .from("reservation_rooms")
        .select("room_id, snapshot_rate_paise")
        .eq("id", swapRes.resRoomIds[0])
        .single();
      expect(rrRow?.room_id).toBe(rmSameType);
      expect(rrRow?.snapshot_rate_paise).toBe(300000);

      const { data: histRows } = await aFd1.client
        .from("reservation_history")
        .select("event_type, details")
        .eq("reservation_id", swapRes.id)
        .eq("event_type", "room_changed");
      expect(histRows?.length).toBe(1);
      expect(histRows?.[0].details.previous_room_id).toBe(rmOrig);
      expect(histRows?.[0].details.new_room_id).toBe(rmSameType);
    });
  });

  describe("3. Overdue Stay Blocking, Same-Day Turnover & Keep-Planned Override", () => {
    it("blocks walk-in and availability when an overdue stay is checked in, and allows same-day turnover after due_out", async () => {
      const rmOverdue = await freshRoom();
      const rmSameDay = await freshRoom();

      const overdueBooking = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: rmOverdue, adults: 1, children: 0 }],
        "overdue-stay",
        "walk_in"
      );
      const { error: ovCiErr } = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: overdueBooking.id,
        _idempotency_key: `ci-overdue-${RUN_ID}`,
      });
      expect(ovCiErr).toBeNull();

      const activeTodayBooking = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: rmSameDay, adults: 1, children: 0 }],
        "same-day-active",
        "walk_in"
      );
      const { error: actCiErr } = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: activeTodayBooking.id,
        _idempotency_key: `ci-today-${RUN_ID}`,
      });
      expect(actCiErr).toBeNull();

      const futureOnOverdue = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(25),
        1,
        [{ room_id: rmOverdue, adults: 1, children: 0 }],
        "future-on-overdue"
      );

      const pg = new PgClient({ connectionString: SUPABASE_DB_URL });
      await pg.connect();
      try {
        await pg.query("BEGIN");
        await pg.query("SELECT set_config('hms.allow_res_lifecycle_write', 'on', true)");

        await pg.query(
          `UPDATE public.reservations
           SET checked_in_at = now() - interval '25 hours',
               due_out_at = now() - interval '1 hour'
           WHERE id = $1`,
          [overdueBooking.id]
        );
        await pg.query(
          `UPDATE public.room_allocations
           SET status = 'released', release_note = 'Test simulated ended allocation'
           WHERE reservation_id = $1 AND status = 'active'`,
          [overdueBooking.id]
        );

        await pg.query(
          `UPDATE public.reservations
           SET checked_in_at = now() - interval '20 hours',
               due_out_at = now() + interval '4 hours'
           WHERE id = $1`,
          [activeTodayBooking.id]
        );
        await pg.query(
          `UPDATE public.room_allocations
           SET status = 'released', release_note = 'Test replace allocation window'
           WHERE reservation_id = $1 AND status = 'active'`,
          [activeTodayBooking.id]
        );
        await pg.query(
          `INSERT INTO public.room_allocations
             (org_id, property_id, room_id, kind, reservation_id, reservation_room_id, starts_at, ends_at, reason, status)
           VALUES ($1, $2, $3, 'stay', $4, $5, now() - interval '20 hours', now() + interval '4 hours', 'Active today stay', 'active')`,
          [
            orgAId,
            propA1Id,
            rmSameDay,
            activeTodayBooking.id,
            activeTodayBooking.resRoomIds[0],
          ]
        );

        await pg.query("COMMIT");
      } catch (e) {
        await pg.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        await pg.end();
      }

      const { data: availNow } = await aFd1.client.rpc("list_available_rooms", {
        _property_id: propA1Id,
        _arrival_at: offsetIso(0.1),
        _days: 1,
      });
      const availNowIds = (availNow ?? []).map((r: { out_id: string }) => r.out_id);
      expect(availNowIds).not.toContain(rmOverdue);

      const walkinBlocked = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestNoId,
        _booking_source: "walk_in",
        _arrival_at: offsetIso(0),
        _days: 1,
        _rooms: [{ room_id: rmOverdue, adults: 1, children: 0 }],
        _idempotency_key: `walkin-overdue-${RUN_ID}`,
      });
      expect(walkinBlocked.error?.code).toBe("23P01");
      expect(walkinBlocked.error?.message).toContain(overdueBooking.code);

      const { data: occ } = await aHk1.client.rpc("list_room_occupancy", {
        _property_id: propA1Id,
      });
      const occMap = new Map(
        (occ ?? []).map((o: { out_room_id: string; out_occupancy_state: string }) => [
          o.out_room_id,
          o.out_occupancy_state,
        ])
      );
      expect(occMap.get(rmOverdue)).toBe("overdue");
      expect(occMap.get(rmSameDay)).toBe("due_out_today");

      const ciOnOverdue = await aPm1.client.rpc("check_in_reservation", {
        _reservation_id: futureOnOverdue.id,
        _idempotency_key: `ci-on-overdue-${RUN_ID}`,
        _allow_early_checkin_override: true,
        _override_reason: "Try override",
      });
      expect(ciOnOverdue.error?.code).toBe("23P01");
      expect(ciOnOverdue.error?.message).toContain(overdueBooking.code);

      // Same-day turnover starting +5h (after activeTodayBooking's due_out_at = +4h) MUST succeed
      const { data: availLaterToday, error: availLaterErr } =
        await aFd1.client.rpc("list_available_rooms", {
          _property_id: propA1Id,
          _arrival_at: offsetIso(5),
          _days: 1,
        });
      expect(availLaterErr).toBeNull();
      const availLaterIds = (availLaterToday ?? []).map(
        (r: { out_id: string }) => r.out_id
      );
      expect(availLaterIds).toContain(rmSameDay);

      const sameDayTurnBooking = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(5),
        1,
        [{ room_id: rmSameDay, adults: 1, children: 0 }],
        "same-day-turnover"
      );
      expect(sameDayTurnBooking.id).toBeTruthy();

      const earlyCheckinActiveRoom = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: sameDayTurnBooking.id,
        _idempotency_key: `early-ci-active-${RUN_ID}`,
      });
      expect(earlyCheckinActiveRoom.error?.code).toBe("23P01");
      expect(earlyCheckinActiveRoom.error?.message).toContain(activeTodayBooking.code);
    });

    it("detects check-in collision with next booking and allows manager keep_planned_due_out override with reason", async () => {
      const rmKeep = await freshRoom();

      const resA = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(-6),
        1,
        [{ room_id: rmKeep, adults: 1, children: 0 }],
        "late-arr-a"
      );
      const resB = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(19),
        1,
        [{ room_id: rmKeep, adults: 1, children: 0 }],
        "next-book-b"
      );

      const collideErr = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: resA.id,
        _idempotency_key: `ci-late-collide-${RUN_ID}`,
      });
      expect(collideErr.error?.code).toBe("23P01");
      expect(collideErr.error?.message).toContain(resB.code);

      const fdKeepDeny = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: resA.id,
        _idempotency_key: `fd-keep-${RUN_ID}`,
        _keep_planned_due_out: true,
        _override_reason: "Guest agrees to leave on planned time",
      });
      expect(fdKeepDeny.error?.code).toBe("42501");

      const pmKeepNoReason = await aPm1.client.rpc("check_in_reservation", {
        _reservation_id: resA.id,
        _idempotency_key: `pm-keep-noreason-${RUN_ID}`,
        _keep_planned_due_out: true,
      });
      expect(pmKeepNoReason.error?.code).toBe("22023");

      const pmKeepOk = await aPm1.client.rpc("check_in_reservation", {
        _reservation_id: resA.id,
        _idempotency_key: `pm-keep-ok-${RUN_ID}`,
        _keep_planned_due_out: true,
        _override_reason: "Guest agreed to scheduled checkout before next arrival",
      });
      expect(pmKeepOk.error).toBeNull();
      expect(pmKeepOk.data[0].out_status).toBe("checked_in");
    });
  });

  describe("4. update_stay_guests Partial Semantics, Adult Floor & Post-Checkout Freeze", () => {
    it("preserves omitted id fields, clears explicit JSON null, prevents emptying adults, and freezes after checkout", async () => {
      const rmSg = await freshRoom();
      const rmFloor1 = await freshRoom();
      const rmFloor2 = await freshRoom();

      const resSg = await createRes(
        aFd1.client,
        guestMultiId,
        offsetIso(0),
        1,
        [{ room_id: rmSg, adults: 2, children: 1 }],
        "stay-guests-upd",
        "walk_in"
      );

      const ciOk = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: resSg.id,
        _idempotency_key: `ci-sg-upd-${RUN_ID}`,
        _primary_id_type: "driving_licence",
        _primary_id_last4: "M7P2",
      });
      expect(ciOk.error).toBeNull();

      const { data: initialGuests } = await aFd1.client
        .from("stay_guests")
        .select("*")
        .eq("reservation_room_id", resSg.resRoomIds[0]);
      expect(initialGuests?.length).toBe(1);
      const primaryId = initialGuests![0].id as string;

      const { data: afterAdd, error: addErr } = await aFd1.client.rpc(
        "update_stay_guests",
        {
          _reservation_room_id: resSg.resRoomIds[0],
          _guests: [
            { full_name: "Meera Companion", guest_kind: "adult" },
            { full_name: "Child Companion", guest_kind: "child" },
          ],
          _note: "Added family members",
        }
      );
      expect(addErr).toBeNull();
      expect(afterAdd?.length).toBe(3);

      // Omitted id_type & id_last4 keys leave stored values unchanged
      const { data: afterOmitted, error: omitErr } = await aFd1.client.rpc(
        "update_stay_guests",
        {
          _reservation_room_id: resSg.resRoomIds[0],
          _guests: [{ id: primaryId, full_name: "Kiran R. Deshmukh" }],
        }
      );
      expect(omitErr).toBeNull();
      const primAfterOmit = (afterOmitted as Array<Record<string, unknown>>).find(
        (g) => g.id === primaryId
      );
      expect(primAfterOmit?.full_name).toBe("Kiran R. Deshmukh");
      expect(primAfterOmit?.id_type).toBe("driving_licence");
      expect(primAfterOmit?.id_last4).toBe("M7P2");

      // Explicit JSON null clears id_type & id_last4
      const { data: afterClear, error: clearErr } = await aFd1.client.rpc(
        "update_stay_guests",
        {
          _reservation_room_id: resSg.resRoomIds[0],
          _guests: [{ id: primaryId, id_type: null, id_last4: null }],
          _note: "Cleared ID typo before re-entering",
        }
      );
      expect(clearErr).toBeNull();
      const primAfterClear = (afterClear as Array<Record<string, unknown>>).find(
        (g) => g.id === primaryId
      );
      expect(primAfterClear?.id_type).toBeNull();
      expect(primAfterClear?.id_last4).toBeNull();

      // Cannot deactivate primary guest
      const companionAdult = (afterClear as Array<Record<string, unknown>>).find(
        (g) => g.full_name === "Meera Companion"
      )!;
      const deactComp = await aFd1.client.rpc("update_stay_guests", {
        _reservation_room_id: resSg.resRoomIds[0],
        _guests: [
          { id: companionAdult.id, is_active: false },
          { id: primaryId, is_active: false },
        ],
      });
      expect(deactComp.error?.code).toBe("23514");

      // Adult floor check in Room 2 while keeping Room 1 primary active
      const twoRmFloor = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(24),
        1,
        [
          { room_id: rmFloor1, adults: 1, children: 0 },
          { room_id: rmFloor2, adults: 1, children: 1 },
        ],
        "adult-floor"
      );
      const { error: ciFloorErr } = await aPm1.client.rpc("check_in_reservation", {
        _reservation_id: twoRmFloor.id,
        _idempotency_key: `ci-floor-${RUN_ID}`,
        _allow_early_checkin_override: true,
        _override_reason: "Early check-in",
        _room_assignments: [
          {
            reservation_room_id: twoRmFloor.byRoom[rmFloor1],
            stay_guests: [
              { full_name: "Arjun Nair", guest_kind: "adult", is_primary: true },
            ],
          },
          {
            reservation_room_id: twoRmFloor.byRoom[rmFloor2],
            stay_guests: [
              { full_name: "Sole Room2 Adult", guest_kind: "adult", is_primary: false },
              { full_name: "Room2 Child", guest_kind: "child", is_primary: false },
            ],
          },
        ],
      });
      expect(ciFloorErr).toBeNull();

      const { data: r2Guests } = await aFd1.client
        .from("stay_guests")
        .select("id, full_name, guest_kind")
        .eq("reservation_room_id", twoRmFloor.byRoom[rmFloor2]);
      const soleAdultR2 = r2Guests!.find((g) => g.guest_kind === "adult")!;

      const emptyAdultsErr = await aFd1.client.rpc("update_stay_guests", {
        _reservation_room_id: twoRmFloor.byRoom[rmFloor2],
        _guests: [{ id: soleAdultR2.id, is_active: false }],
      });
      expect(emptyAdultsErr.error?.code).toBe("23514");
      expect(emptyAdultsErr.error?.message).toMatch(/At least one active adult/i);

      // Checkout freezes update_stay_guests
      const { error: coSgErr } = await aFd1.client.rpc("check_out_reservation", {
        _reservation_id: resSg.id,
        _idempotency_key: `co-sg-upd-${RUN_ID}`,
      });
      expect(coSgErr).toBeNull();

      const frozenErr = await aFd1.client.rpc("update_stay_guests", {
        _reservation_room_id: resSg.resRoomIds[0],
        _guests: [{ id: companionAdult.id, full_name: "After Checkout Edit" }],
      });
      expect(frozenErr.error?.code).toBe("P0001");
      expect(frozenErr.error?.message).toMatch(/only be updated while reservation is checked_in/i);

      const { data: sgAudits } = await admin
        .from("audit_logs")
        .select("metadata")
        .eq("org_id", orgAId)
        .eq("entity_type", "stay_guests");
      expect(JSON.stringify(sgAudits)).not.toContain("M7P2");
    });
  });

  describe("5. Check-Out Dirty Handoff & Early Checkout Allocation Rule", () => {
    it("marks rooms dirty on checkout from any cleaning status and enforces early-checkout allocation policy", async () => {
      const rmAvail = await freshRoom("available");
      const rmCleaned = await freshRoom("available");
      const rmEarlyRel = await freshRoom("available");

      await aFd1.client.rpc("transition_room_status", {
        _room_id: rmCleaned,
        _expected_status: "available",
        _to_status: "dirty",
      });
      await aHk1.client.rpc("transition_room_status", {
        _room_id: rmCleaned,
        _expected_status: "dirty",
        _to_status: "cleaning",
      });
      await aHk1.client.rpc("transition_room_status", {
        _room_id: rmCleaned,
        _expected_status: "cleaning",
        _to_status: "cleaned",
      });

      const resCo = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [
          { room_id: rmAvail, adults: 1, children: 0 },
          { room_id: rmCleaned, adults: 1, children: 0 },
        ],
        "co-dirty-handoff",
        "walk_in"
      );

      const ciCo = await aPm1.client.rpc("check_in_reservation", {
        _reservation_id: resCo.id,
        _idempotency_key: `ci-co-${RUN_ID}`,
        _allow_dirty_override: true,
        _override_reason: "Testing checkout dirty handoff from available and cleaned",
        _room_assignments: [
          {
            reservation_room_id: resCo.byRoom[rmAvail],
            stay_guests: [{ full_name: "Guest One", guest_kind: "adult", is_primary: true }],
          },
          {
            reservation_room_id: resCo.byRoom[rmCleaned],
            stay_guests: [{ full_name: "Guest Two", guest_kind: "adult", is_primary: false }],
          },
        ],
      });
      expect(ciCo.error).toBeNull();

      // Default release_room_on_early_checkout = false: marks both dirty & keeps allocation held
      const { data: coOut, error: coErr } = await aFd1.client.rpc(
        "check_out_reservation",
        {
          _reservation_id: resCo.id,
          _idempotency_key: `co-default-${RUN_ID}`,
        }
      );
      expect(coErr).toBeNull();
      expect(coOut[0].out_status).toBe("checked_out");
      expect(coOut[0].out_overstay_minutes).toBe(0);

      const { data: rmsAfter } = await aFd1.client
        .from("rooms")
        .select("id, status")
        .in("id", [rmAvail, rmCleaned]);
      expect(rmsAfter?.find((r) => r.id === rmAvail)?.status).toBe("dirty");
      expect(rmsAfter?.find((r) => r.id === rmCleaned)?.status).toBe("dirty");

      const walkinStillHeld = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestWithId,
        _booking_source: "walk_in",
        _arrival_at: offsetIso(0.5),
        _days: 1,
        _rooms: [{ room_id: rmAvail, adults: 1, children: 0 }],
        _idempotency_key: `held-early-co-${RUN_ID}`,
      });
      expect(walkinStillHeld.error?.code).toBe("23P01");

      // Setting release_room_on_early_checkout = true releases allocation immediately on early checkout
      const { error: setEarlyErr } = await aPm1.client
        .from("hotel_settings")
        .update({ release_room_on_early_checkout: true })
        .eq("org_id", orgAId)
        .eq("property_id", propA1Id);
      expect(setEarlyErr).toBeNull();

      const resEarlyRel = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: rmEarlyRel, adults: 1, children: 0 }],
        "early-co-rel",
        "walk_in"
      );
      await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: resEarlyRel.id,
        _idempotency_key: `ci-early-rel-${RUN_ID}`,
      });
      const coEarlyRel = await aFd1.client.rpc("check_out_reservation", {
        _reservation_id: resEarlyRel.id,
        _idempotency_key: `co-early-rel-${RUN_ID}`,
      });
      expect(coEarlyRel.error).toBeNull();

      const walkinAfterRel = await aFd1.client.rpc("create_reservation", {
        _property_id: propA1Id,
        _guest_id: guestWithId,
        _booking_source: "walk_in",
        _arrival_at: offsetIso(0.5),
        _days: 1,
        _rooms: [{ room_id: rmEarlyRel, adults: 1, children: 0 }],
        _idempotency_key: `walkin-rel-ok-${RUN_ID}`,
      });
      expect(walkinAfterRel.error).toBeNull();

      await aPm1.client
        .from("hotel_settings")
        .update({ release_room_on_early_checkout: false })
        .eq("org_id", orgAId)
        .eq("property_id", propA1Id);
    });
  });

  describe("6. Idempotency Replays & All 4 Concurrency Races (Promise.all)", () => {
    it("supports idempotent replay for check-in and check-out and rejects mismatched or reused keys with 23505", async () => {
      const rmIdemp = await freshRoom();

      const rIdemp = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: rmIdemp, adults: 1, children: 0 }],
        "idemp-ci-co",
        "walk_in"
      );

      const ciKey = `ci-idemp-${RUN_ID}`;
      const ci1 = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: rIdemp.id,
        _idempotency_key: ciKey,
      });
      expect(ci1.error).toBeNull();
      expect(ci1.data[0].out_was_replay).toBe(false);

      const ci2 = await aFd2.client.rpc("check_in_reservation", {
        _reservation_id: rIdemp.id,
        _idempotency_key: ciKey,
      });
      expect(ci2.error).toBeNull();
      expect(ci2.data[0].out_was_replay).toBe(true);
      expect(ci2.data[0].out_checked_in_at).toBe(ci1.data[0].out_checked_in_at);

      const ciMismatch = await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: rIdemp.id,
        _idempotency_key: ciKey,
        _primary_id_type: "pan",
        _primary_id_last4: "B2C3",
      });
      expect(ciMismatch.error?.code).toBe("23505");

      const coKey = `co-idemp-${RUN_ID}`;
      const co1 = await aFd1.client.rpc("check_out_reservation", {
        _reservation_id: rIdemp.id,
        _idempotency_key: coKey,
      });
      expect(co1.error).toBeNull();
      expect(co1.data[0].out_was_replay).toBe(false);

      const co2 = await aFd2.client.rpc("check_out_reservation", {
        _reservation_id: rIdemp.id,
        _idempotency_key: coKey,
      });
      expect(co2.error).toBeNull();
      expect(co2.data[0].out_was_replay).toBe(true);
      expect(co2.data[0].out_checked_out_at).toBe(co1.data[0].out_checked_out_at);

      const otherReady = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(30),
        1,
        [{ room_id: rmIdemp, adults: 1, children: 0 }],
        "idemp-other"
      );
      const reusedKeyErr = await aPm1.client.rpc("check_in_reservation", {
        _reservation_id: otherReady.id,
        _idempotency_key: ciKey,
      });
      expect(reusedKeyErr.error?.code).toBe("23505");
    });

    it("resolves Race 1 (two staff check-in) and Race 2 (check-in vs cancel) with exactly one winner", async () => {
      const roomRace1 = await freshRoom();
      const roomRace2 = await freshRoom();

      const resRace1 = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: roomRace1, adults: 1, children: 0 }],
        "race1-double-ci",
        "walk_in"
      );
      const [ciA, ciB] = await Promise.all([
        aFd1.client.rpc("check_in_reservation", {
          _reservation_id: resRace1.id,
          _idempotency_key: `r1-staffA-${RUN_ID}`,
        }),
        aFd2.client.rpc("check_in_reservation", {
          _reservation_id: resRace1.id,
          _idempotency_key: `r1-staffB-${RUN_ID}`,
        }),
      ]);
      const r1Ok = [ciA, ciB].filter((x) => !x.error);
      const r1Fail = [ciA, ciB].filter((x) => x.error);
      expect(r1Ok).toHaveLength(1);
      expect(r1Fail).toHaveLength(1);
      expect(r1Fail[0].error?.code).toBe("P0001");

      const resRace2 = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: roomRace2, adults: 1, children: 0 }],
        "race2-ci-vs-cancel",
        "walk_in"
      );
      const [ciTry, cancelTry] = await Promise.all([
        aFd1.client.rpc("check_in_reservation", {
          _reservation_id: resRace2.id,
          _idempotency_key: `r2-ci-${RUN_ID}`,
        }),
        aPm1.client.rpc("cancel_reservation", {
          _reservation_id: resRace2.id,
          _reason: "Guest cancelled concurrently",
        }),
      ]);
      const r2Ok = [ciTry, cancelTry].filter((x) => !x.error);
      const r2Fail = [ciTry, cancelTry].filter((x) => x.error);
      expect(r2Ok).toHaveLength(1);
      expect(r2Fail).toHaveLength(1);
      expect(r2Fail[0].error?.code).toBe("P0001");
    });

    it("resolves Race 3 (check-in vs maintenance block) and Race 4 (check-in vs late guest checkout & swap race)", async () => {
      const roomRace3 = await freshRoom();
      const roomRace4a = await freshRoom();
      const roomRace4b = await freshRoom();
      const scratchA = await freshRoom();
      const scratchB = await freshRoom();

      const resBlockRace = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(-12),
        1,
        [{ room_id: roomRace3, adults: 1, children: 0 }],
        "race3-block"
      );
      const [ciBlockTry, blkInsertTry] = await Promise.all([
        aFd1.client.rpc("check_in_reservation", {
          _reservation_id: resBlockRace.id,
          _idempotency_key: `r3-ci-${RUN_ID}`,
        }),
        aPm1.client.from("room_allocations").insert({
          org_id: orgAId,
          property_id: propA1Id,
          room_id: roomRace3,
          kind: "block",
          block_type: "out_of_order",
          starts_at: offsetIso(13),
          ends_at: offsetIso(30),
          reason: "Urgent pipe repair",
          status: "active",
        }),
      ]);
      const r3Ok = [ciBlockTry, blkInsertTry].filter((x) => !x.error);
      const r3Fail = [ciBlockTry, blkInsertTry].filter((x) => x.error);
      expect(r3Ok).toHaveLength(1);
      expect(r3Fail).toHaveLength(1);
      expect(r3Fail[0].error?.code).toBe("23P01");

      const lateStay = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: roomRace4a, adults: 1, children: 0 }],
        "race4a-late",
        "walk_in"
      );
      await aFd1.client.rpc("check_in_reservation", {
        _reservation_id: lateStay.id,
        _idempotency_key: `ci-r4a-late-${RUN_ID}`,
      });
      const incoming = await createRes(
        aFd1.client,
        guestNoId,
        offsetIso(25),
        1,
        [{ room_id: roomRace4a, adults: 1, children: 0 }],
        "race4a-next"
      );

      const [coLate, ciIncoming] = await Promise.all([
        aFd1.client.rpc("check_out_reservation", {
          _reservation_id: lateStay.id,
          _idempotency_key: `co-r4a-${RUN_ID}`,
        }),
        aPm1.client.rpc("check_in_reservation", {
          _reservation_id: incoming.id,
          _idempotency_key: `ci-r4a-in-${RUN_ID}`,
          _primary_id_type: "aadhaar",
          _primary_id_last4: "L9R4",
          _allow_early_checkin_override: true,
          _override_reason: "Racing late checkout",
        }),
      ]);
      expect(coLate.error).toBeNull();
      expect(ciIncoming.error).not.toBeNull();
      expect(["23P01", "P0001"]).toContain(ciIncoming.error?.code);

      const swapR1 = await createRes(
        aFd1.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: scratchA, adults: 1, children: 0 }],
        "r4b-1",
        "walk_in"
      );
      const swapR2 = await createRes(
        aFd2.client,
        guestWithId,
        offsetIso(0),
        1,
        [{ room_id: scratchB, adults: 1, children: 0 }],
        "r4b-2",
        "walk_in"
      );

      const [win1, win2] = await Promise.all([
        aFd1.client.rpc("check_in_reservation", {
          _reservation_id: swapR1.id,
          _idempotency_key: `r4b-swap1-${RUN_ID}`,
          _room_assignments: [
            { reservation_room_id: swapR1.resRoomIds[0], room_id: roomRace4b },
          ],
        }),
        aFd2.client.rpc("check_in_reservation", {
          _reservation_id: swapR2.id,
          _idempotency_key: `r4b-swap2-${RUN_ID}`,
          _room_assignments: [
            { reservation_room_id: swapR2.resRoomIds[0], room_id: roomRace4b },
          ],
        }),
      ]);
      const r4bOk = [win1, win2].filter((x) => !x.error);
      const r4bFail = [win1, win2].filter((x) => x.error);
      expect(r4bOk).toHaveLength(1);
      expect(r4bFail).toHaveLength(1);
      expect(r4bFail[0].error?.code).toBe("23P01");
    });
  });
});
