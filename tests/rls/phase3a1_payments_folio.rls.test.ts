import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import {
  computeReservationTotalBeforeTaxPaise,
  computeRoomChargePaise,
  type RoomChargeInput,
} from "@/lib/reservations/pricing";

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
const RUN_ID = `p3a1-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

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

describe("Phase 3a-1 Payments, Document Sequences & Manual Folio Charges RLS Suite", () => {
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
  let rtA2StdId: string;
  let rtB1StdId: string;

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

  let roomSeq = 1;
  async function freshRoom(
    propertyId = propA1Id,
    roomTypeId = rtA1StdId,
    client: SupabaseClient = aOwner.client
  ): Promise<string> {
    const seq = roomSeq++;
    const { data, error } = await client
      .from("rooms")
      .insert({
        org_id: propertyId === propB1Id ? orgBId : orgAId,
        property_id: propertyId,
        room_type_id: roomTypeId,
        room_number: `P${seq.toString().padStart(3, "0")}`,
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
    propertyId: string,
    guestId: string,
    roomId: string,
    tag: string,
    opts?: { days?: number; adults?: number; children?: number; arrivalHours?: number }
  ): Promise<{ id: string; code: string; resRoomId: string }> {
    const { data, error } = await client.rpc("create_reservation", {
      _property_id: propertyId,
      _guest_id: guestId,
      _booking_source: "phone",
      _arrival_at: offsetIso(opts?.arrivalHours ?? 24),
      _days: opts?.days ?? 2,
      _rooms: [
        {
          room_id: roomId,
          adults: opts?.adults ?? 2,
          children: opts?.children ?? 0,
        },
      ],
      _idempotency_key: `res-${tag}-${RUN_ID}`,
    });
    expect(error).toBeNull();
    const resId = data[0].out_reservation_id as string;
    const code = data[0].out_reservation_code as string;
    const { data: rr } = await admin
      .from("reservation_rooms")
      .select("id")
      .eq("reservation_id", resId)
      .single();
    return { id: resId, code, resRoomId: rr!.id as string };
  }

  async function inviteAndAccept(
    inviter: SupabaseClient,
    orgId: string,
    propertyId: string | null,
    role: string,
    user: { email: string; client: SupabaseClient },
    tag: string
  ) {
    const rawToken = `tok-${tag}-${RUN_ID}-${crypto.randomBytes(6).toString("hex")}`;
    const { error: invErr } = await inviter.from("staff_invitations").insert({
      org_id: orgId,
      property_id: propertyId,
      email: user.email,
      role,
      token_hash: hashToken(rawToken),
      invited_by: (await inviter.auth.getUser()).data.user!.id,
      expires_at: offsetIso(24),
    });
    expect(invErr).toBeNull();
    const { error: accErr } = await user.client.rpc("accept_invitation", {
      _token: rawToken,
    });
    expect(accErr).toBeNull();
  }

  let baseResId: string;
  let baseResRoomId: string;
  let baseRoomId: string;
  let propBResId: string;
  let seededPaymentId: string;
  let seededChargeId: string;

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
        _org_name: `Org A 3a1 ${RUN_ID}`,
        _org_slug: `org-a-3a1-${RUN_ID}`.toLowerCase(),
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
        _org_name: `Org B 3a1 ${RUN_ID}`,
        _org_slug: `org-b-3a1-${RUN_ID}`.toLowerCase(),
        _property_name: "Property B1",
        _property_code: "B1",
        _timezone: "Asia/Kolkata",
        _currency_code: "INR",
      }
    );
    expect(orgBErr).toBeNull();
    orgBId = orgBData[0].out_org_id;
    propB1Id = orgBData[0].out_property_id;

    // Configure front_desk_charge_limit_paise = 50000 (₹500) on A1, and receipt_prefix on A2
    const { error: hsA1Err } = await aOwner.client
      .from("hotel_settings")
      .update({
        front_desk_charge_limit_paise: 50000,
        receipt_prefix: "RCP",
      })
      .eq("property_id", propA1Id);
    expect(hsA1Err).toBeNull();

    const { error: hsA2Err } = await aOwner.client
      .from("hotel_settings")
      .insert({
        org_id: orgAId,
        property_id: propA2Id,
        receipt_prefix: "SEQ",
        invoice_prefix: "INV",
        front_desk_charge_limit_paise: 50000,
      });
    expect(hsA2Err).toBeNull();

    await inviteAndAccept(aOwner.client, orgAId, null, "org_admin", aAdmin, "adm");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "property_manager", aPm1, "pm1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "front_desk", aFd1, "fd1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "front_desk", aFd2, "fd2");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "housekeeping", aHk1, "hk1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "accounting", aAcc1, "acc1");
    await inviteAndAccept(aOwner.client, orgAId, propA2Id, "property_manager", aPm2, "pm2");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "front_desk", aInactive, "ina");

    const { error: deactErr } = await aOwner.client
      .from("staff_memberships")
      .update({ is_active: false })
      .eq("org_id", orgAId)
      .eq("user_id", aInactive.id);
    expect(deactErr).toBeNull();

    // Room types
    const { data: rtA1, error: rtA1Err } = await aOwner.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "STD",
        name: "Standard Room",
        base_occupancy: 2,
        max_occupancy: 4,
        max_adults: 3,
        max_children: 2,
        base_rate_paise: 250000,
        extra_adult_rate_paise: 70000,
        extra_child_rate_paise: 40000,
      })
      .select("id")
      .single();
    expect(rtA1Err).toBeNull();
    rtA1StdId = rtA1!.id;

    const { data: rtA2, error: rtA2Err } = await aOwner.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA2Id,
        code: "STD",
        name: "Standard Room A2",
        base_occupancy: 2,
        max_occupancy: 4,
        max_adults: 3,
        max_children: 2,
        base_rate_paise: 200000,
        extra_adult_rate_paise: 50000,
        extra_child_rate_paise: 30000,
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
        name: "Standard Room B1",
        base_occupancy: 2,
        max_occupancy: 4,
        max_adults: 3,
        max_children: 2,
        base_rate_paise: 300000,
        extra_adult_rate_paise: 80000,
        extra_child_rate_paise: 50000,
      })
      .select("id")
      .single();
    expect(rtB1Err).toBeNull();
    rtB1StdId = rtB1!.id;

    // Guests
    const { data: gA1, error: gA1Err } = await aFd1.client
      .from("guests")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        full_name: "Guest A1",
        mobile: "+919876543210",
      })
      .select("id")
      .single();
    expect(gA1Err).toBeNull();
    guestA1Id = gA1!.id;

    const { data: gA2, error: gA2Err } = await aOwner.client
      .from("guests")
      .insert({
        org_id: orgAId,
        property_id: propA2Id,
        full_name: "Guest A2",
        mobile: "+919876543211",
      })
      .select("id")
      .single();
    expect(gA2Err).toBeNull();
    guestA2Id = gA2!.id;

    const { data: gB1, error: gB1Err } = await bOwner.client
      .from("guests")
      .insert({
        org_id: orgBId,
        property_id: propB1Id,
        full_name: "Guest B1",
        mobile: "+919876543212",
      })
      .select("id")
      .single();
    expect(gB1Err).toBeNull();
    guestB1Id = gB1!.id;

    baseRoomId = await freshRoom();
    const baseRes = await createRes(aFd1.client, propA1Id, guestA1Id, baseRoomId, "base");
    baseResId = baseRes.id;
    baseResRoomId = baseRes.resRoomId;

    const bRoom = await freshRoom(propB1Id, rtB1StdId, bOwner.client);
    const bRes = await createRes(bOwner.client, propB1Id, guestB1Id, bRoom, "bbase");
    propBResId = bRes.id;

    // Seed one payment and one folio charge on baseRes
    const { data: payData, error: payErr } = await aFd1.client.rpc("record_payment", {
      _reservation_id: baseResId,
      _entry_kind: "advance",
      _payment_method: "upi",
      _amount_paise: 100000,
      _idempotency_key: `seed-pay-key-${RUN_ID}`,
      _reference_no: "UTR123456",
      _note: "Seed advance",
    });
    expect(payErr).toBeNull();
    seededPaymentId = payData[0].out_payment_id;

    const { data: chData, error: chErr } = await aPm1.client.rpc("add_folio_charge", {
      _reservation_id: baseResId,
      _charge_kind: "damage",
      _description: "Seed broken glass",
      _amount_paise: 25000,
      _reason: "Room check report",
      _idempotency_key: `seed-chg-key-${RUN_ID}`,
      _reservation_room_id: baseResRoomId,
    });
    expect(chErr).toBeNull();
    seededChargeId = chData[0].out_charge_id;
  });

  it("enforces role and cross-tenant isolation across payments, folio_charges, sequences, and RPCs", async () => {
    // Anon blocked everywhere
    for (const tbl of ["property_document_sequences", "payments", "folio_charges"]) {
      const { error } = await anon.from(tbl).select("id").limit(1);
      expect(error?.code).toBe("42501");
    }
    for (const fn of [
      { name: "get_reservation_folio", args: { _reservation_id: baseResId } },
      {
        name: "record_payment",
        args: {
          _reservation_id: baseResId,
          _entry_kind: "advance",
          _payment_method: "cash",
          _amount_paise: 1000,
          _idempotency_key: `anon-pay-${RUN_ID}`,
        },
      },
      {
        name: "add_folio_charge",
        args: {
          _reservation_id: baseResId,
          _charge_kind: "other",
          _description: "Test",
          _amount_paise: 1000,
          _reason: "Test",
          _idempotency_key: `anon-chg-${RUN_ID}`,
        },
      },
      {
        name: "void_folio_charge",
        args: { _charge_id: seededChargeId, _reason: "Anon attempt" },
      },
    ]) {
      const { error } = await anon.rpc(fn.name, fn.args);
      expect(error?.code).toBe("42501");
    }

    // Housekeeping, inactive, cross-tenant owner, and A2 property manager see zero rows
    for (const actor of [aHk1, aInactive, bOwner, aPm2]) {
      const p = await actor.client.from("payments").select("id").eq("reservation_id", baseResId);
      expect(p.error).toBeNull();
      expect(p.data).toEqual([]);

      const fc = await actor.client
        .from("folio_charges")
        .select("id")
        .eq("reservation_id", baseResId);
      expect(fc.error).toBeNull();
      expect(fc.data).toEqual([]);

      const sq = await actor.client
        .from("property_document_sequences")
        .select("id")
        .eq("property_id", propA1Id);
      expect(sq.error).toBeNull();
      expect(sq.data).toEqual([]);

      const f = await actor.client.rpc("get_reservation_folio", { _reservation_id: baseResId });
      expect(f.error?.code).toBe("42501");
    }

    // Accounting CAN read payments, folio_charges, sequences, and get_reservation_folio
    const accPay = await aAcc1.client
      .from("payments")
      .select("id, amount_paise, receipt_number")
      .eq("id", seededPaymentId);
    expect(accPay.error).toBeNull();
    expect(accPay.data?.length).toBe(1);

    const accChg = await aAcc1.client
      .from("folio_charges")
      .select("id, amount_paise")
      .eq("id", seededChargeId);
    expect(accChg.error).toBeNull();
    expect(accChg.data?.length).toBe(1);

    const accFolio = await aAcc1.client.rpc("get_reservation_folio", {
      _reservation_id: baseResId,
    });
    expect(accFolio.error).toBeNull();
    expect(accFolio.data?.length).toBe(1);

    // Accounting and housekeeping CANNOT write anything
    for (const actor of [aAcc1, aHk1]) {
      const rp = await actor.client.rpc("record_payment", {
        _reservation_id: baseResId,
        _entry_kind: "advance",
        _payment_method: "cash",
        _amount_paise: 1000,
        _idempotency_key: `blk-pay-${actor.id.slice(0, 8)}-${RUN_ID}`,
      });
      expect(rp.error?.code).toBe("42501");

      const ac = await actor.client.rpc("add_folio_charge", {
        _reservation_id: baseResId,
        _charge_kind: "other",
        _description: "Blocked",
        _amount_paise: 1000,
        _reason: "Blocked",
        _idempotency_key: `blk-chg-${actor.id.slice(0, 8)}-${RUN_ID}`,
      });
      expect(ac.error?.code).toBe("42501");

      const vc = await actor.client.rpc("void_folio_charge", {
        _charge_id: seededChargeId,
        _reason: "Blocked",
      });
      expect(vc.error?.code).toBe("42501");
    }

    // Org A owner cannot touch Org B reservation
    const crossF = await aOwner.client.rpc("get_reservation_folio", {
      _reservation_id: propBResId,
    });
    expect(crossF.error?.code).toBe("42501");
  });

  it("blocks selecting idempotency_key and idempotency_hash from payments and folio_charges (42501)", async () => {
    for (const col of ["idempotency_key", "idempotency_hash"]) {
      const pErr = (
        await aOwner.client.from("payments").select(col).eq("id", seededPaymentId)
      ).error;
      expect(pErr?.code).toBe("42501");

      const fErr = (
        await aOwner.client.from("folio_charges").select(col).eq("id", seededChargeId)
      ).error;
      expect(fErr?.code).toBe("42501");
    }
  });

  it("blocks direct INSERT/UPDATE/DELETE on payments, folio_charges, and property_document_sequences", async () => {
    // Authenticated direct writes fail with 42501
    const pIns = await aOwner.client.from("payments").insert({
      org_id: orgAId,
      property_id: propA1Id,
      reservation_id: baseResId,
      entry_kind: "advance",
      payment_method: "cash",
      amount_paise: 1000,
      currency_code: "INR",
      receipt_number: "RCP-FAKE-1",
      received_by: aOwner.id,
      idempotency_key: `dir-pay-${RUN_ID}`,
      idempotency_hash: hashToken("fake"),
    });
    expect(pIns.error?.code).toBe("42501");

    const pUpd = await aOwner.client
      .from("payments")
      .update({ amount_paise: 500 })
      .eq("id", seededPaymentId);
    expect(pUpd.error?.code).toBe("42501");

    const pDel = await aOwner.client.from("payments").delete().eq("id", seededPaymentId);
    expect(pDel.error?.code).toBe("42501");

    const fcUpd = await aOwner.client
      .from("folio_charges")
      .update({ amount_paise: 500 })
      .eq("id", seededChargeId);
    expect(fcUpd.error?.code).toBe("42501");

    const fcDel = await aOwner.client
      .from("folio_charges")
      .delete()
      .eq("id", seededChargeId);
    expect(fcDel.error?.code).toBe("42501");

    const sqUpd = await aOwner.client
      .from("property_document_sequences")
      .update({ last_seq: 999 })
      .eq("property_id", propA1Id);
    expect(sqUpd.error?.code).toBe("42501");

    // Even privileged DB session is blocked by triggers (immutability & flag guards)
    const pg = new PgClient({
      connectionString: SUPABASE_DB_URL,
      ssl: { rejectUnauthorized: false },
    });
    await pg.connect();
    try {
      await expect(
        pg.query(`UPDATE public.payments SET amount_paise = 1 WHERE id = $1`, [seededPaymentId])
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        pg.query(`DELETE FROM public.payments WHERE id = $1`, [seededPaymentId])
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        pg.query(`DELETE FROM public.folio_charges WHERE id = $1`, [seededChargeId])
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        pg.query(`UPDATE public.folio_charges SET amount_paise = 1 WHERE id = $1`, [
          seededChargeId,
        ])
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        pg.query(
          `UPDATE public.folio_charges SET invoice_id = gen_random_uuid() WHERE id = $1`,
          [seededChargeId]
        )
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        pg.query(
          `UPDATE public.property_document_sequences SET last_seq = last_seq + 1 WHERE property_id = $1`,
          [propA1Id]
        )
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await pg.end();
    }
  });

  it("enforces record_payment idempotency, mismatch 23505, and cross-reservation reuse 23505", async () => {
    const rId = await freshRoom();
    const res1 = await createRes(aFd1.client, propA1Id, guestA1Id, rId, "pidemp1");
    const rId2 = await freshRoom();
    const res2 = await createRes(aFd1.client, propA1Id, guestA1Id, rId2, "pidemp2");
    const key = `pay-idem-exact-${RUN_ID}`;

    const first = await aFd1.client.rpc("record_payment", {
      _reservation_id: res1.id,
      _entry_kind: "advance",
      _payment_method: "cash",
      _amount_paise: 50000,
      _idempotency_key: key,
      _note: "First tap",
    });
    expect(first.error).toBeNull();
    expect(first.data[0].out_was_replay).toBe(false);
    expect(first.data[0].out_receipt_number).toMatch(/^RCP-\d{6}$/);

    // Replay returns identical payment
    const replay = await aFd1.client.rpc("record_payment", {
      _reservation_id: res1.id,
      _entry_kind: "advance",
      _payment_method: "cash",
      _amount_paise: 50000,
      _idempotency_key: key,
      _note: "First tap",
    });
    expect(replay.error).toBeNull();
    expect(replay.data[0].out_was_replay).toBe(true);
    expect(replay.data[0].out_payment_id).toBe(first.data[0].out_payment_id);
    expect(replay.data[0].out_receipt_number).toBe(first.data[0].out_receipt_number);

    // Same key, different amount -> 23505
    const diffPayload = await aFd1.client.rpc("record_payment", {
      _reservation_id: res1.id,
      _entry_kind: "advance",
      _payment_method: "cash",
      _amount_paise: 60000,
      _idempotency_key: key,
      _note: "First tap",
    });
    expect(diffPayload.error?.code).toBe("23505");

    // Same key, different reservation -> 23505
    const diffRes = await aFd1.client.rpc("record_payment", {
      _reservation_id: res2.id,
      _entry_kind: "advance",
      _payment_method: "cash",
      _amount_paise: 50000,
      _idempotency_key: key,
      _note: "First tap",
    });
    expect(diffRes.error?.code).toBe("23505");

    // Since Stage 2 (0008), a nonexistent _invoice_id fails composite FK/lookup check (23503)
    const invLink = await aFd1.client.rpc("record_payment", {
      _reservation_id: res1.id,
      _entry_kind: "settlement",
      _payment_method: "upi",
      _amount_paise: 1000,
      _idempotency_key: `inv-blk-${RUN_ID}`,
      _invoice_id: crypto.randomUUID(),
    });
    expect(invLink.error?.code).toBe("23503");
  });

  it("enforces refund role rules, required note, and prevents concurrent over-refunds (Promise.all)", async () => {
    const rId = await freshRoom();
    const res = await createRes(aFd1.client, propA1Id, guestA1Id, rId, "refund-race");

    const adv = await aFd1.client.rpc("record_payment", {
      _reservation_id: res.id,
      _entry_kind: "advance",
      _payment_method: "upi",
      _amount_paise: 100000,
      _idempotency_key: `ref-adv-${RUN_ID}`,
    });
    expect(adv.error).toBeNull();

    // front_desk cannot refund
    const fdRef = await aFd1.client.rpc("record_payment", {
      _reservation_id: res.id,
      _entry_kind: "refund",
      _payment_method: "upi",
      _amount_paise: 10000,
      _idempotency_key: `ref-fd-blk-${RUN_ID}`,
      _note: "Guest requested",
    });
    expect(fdRef.error?.code).toBe("42501");

    // refund requires note
    const noNote = await aPm1.client.rpc("record_payment", {
      _reservation_id: res.id,
      _entry_kind: "refund",
      _payment_method: "upi",
      _amount_paise: 10000,
      _idempotency_key: `ref-nonote-${RUN_ID}`,
    });
    expect(noNote.error?.code).toBe("22023");

    // Two concurrent refunds of full 100000 -> EXACTLY ONE succeeds
    const [r1, r2] = await Promise.all([
      aPm1.client.rpc("record_payment", {
        _reservation_id: res.id,
        _entry_kind: "refund",
        _payment_method: "upi",
        _amount_paise: 100000,
        _idempotency_key: `ref-race-1-${RUN_ID}`,
        _note: "Race refund 1",
      }),
      aOwner.client.rpc("record_payment", {
        _reservation_id: res.id,
        _entry_kind: "refund",
        _payment_method: "upi",
        _amount_paise: 100000,
        _idempotency_key: `ref-race-2-${RUN_ID}`,
        _note: "Race refund 2",
      }),
    ]);

    const successes = [r1, r2].filter((r) => !r.error);
    const failures = [r1, r2].filter((r) => r.error);
    expect(successes.length).toBe(1);
    expect(failures.length).toBe(1);
    expect(failures[0].error?.code).toBe("P0001");
    expect(successes[0].data[0].out_receipt_number).toBeNull();

    const { data: folio } = await aOwner.client.rpc("get_reservation_folio", {
      _reservation_id: res.id,
    });
    expect(Number(folio[0].out_total_refunds_paise)).toBe(100000);
    expect(Number(folio[0].out_net_paid_paise)).toBe(0);
  });

  it("enforces add_folio_charge idempotency, mismatch 23505, and concurrent double-tap creates exactly one charge", async () => {
    const rId = await freshRoom();
    const res = await createRes(aFd1.client, propA1Id, guestA1Id, rId, "chg-race");
    const dupKey = `chg-doubletap-${RUN_ID}`;

    const [c1, c2] = await Promise.all([
      aFd1.client.rpc("add_folio_charge", {
        _reservation_id: res.id,
        _charge_kind: "damage",
        _description: "Stained bedsheet",
        _amount_paise: 20000,
        _reason: "Housekeeping check",
        _idempotency_key: dupKey,
      }),
      aFd2.client.rpc("add_folio_charge", {
        _reservation_id: res.id,
        _charge_kind: "damage",
        _description: "Stained bedsheet",
        _amount_paise: 20000,
        _reason: "Housekeeping check",
        _idempotency_key: dupKey,
      }),
    ]);

    expect(c1.error).toBeNull();
    expect(c2.error).toBeNull();
    expect(c1.data[0].out_charge_id).toBe(c2.data[0].out_charge_id);

    const replays = [c1.data[0].out_was_replay, c2.data[0].out_was_replay].filter(Boolean);
    expect(replays.length).toBe(1);

    const { count } = await admin
      .from("folio_charges")
      .select("id", { count: "exact", head: true })
      .eq("reservation_id", res.id);
    expect(count).toBe(1);

    // Same key, different amount -> 23505
    const mismatch = await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: res.id,
      _charge_kind: "damage",
      _description: "Stained bedsheet",
      _amount_paise: 25000,
      _reason: "Housekeeping check",
      _idempotency_key: dupKey,
    });
    expect(mismatch.error?.code).toBe("23505");

    // Non-positive charge fails 22023
    const zeroChg = await aPm1.client.rpc("add_folio_charge", {
      _reservation_id: res.id,
      _charge_kind: "other",
      _description: "Zero",
      _amount_paise: 0,
      _reason: "Test",
      _idempotency_key: `chg-zero-${RUN_ID}`,
    });
    expect(zeroChg.error?.code).toBe("22023");

    const negChg = await aPm1.client.rpc("add_folio_charge", {
      _reservation_id: res.id,
      _charge_kind: "other",
      _description: "Discount attempt",
      _amount_paise: -500,
      _reason: "Test",
      _idempotency_key: `chg-neg-${RUN_ID}`,
    });
    expect(negChg.error?.code).toBe("22023");
  });

  it("enforces cumulative front_desk_charge_limit_paise and excludes voided charges", async () => {
    const rId = await freshRoom();
    const res = await createRes(aFd1.client, propA1Id, guestA1Id, rId, "fd-cum-limit");

    // Limit on A1 is 50000 paise (₹500). Add 20000 + 25000 = 45000 -> OK
    const ch1 = await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: res.id,
      _charge_kind: "other",
      _description: "Extra towel",
      _amount_paise: 20000,
      _reason: "Requested extra set",
      _idempotency_key: `fd-lim-1-${RUN_ID}`,
    });
    expect(ch1.error).toBeNull();

    const ch2 = await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: res.id,
      _charge_kind: "damage",
      _description: "Broken mug",
      _amount_paise: 25000,
      _reason: "Reported at desk",
      _idempotency_key: `fd-lim-2-${RUN_ID}`,
    });
    expect(ch2.error).toBeNull();

    // Third charge of 10000 is individually under 50000, but cumulative = 55000 > 50000 -> 42501!
    const ch3Fail = await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: res.id,
      _charge_kind: "other",
      _description: "Iron fee",
      _amount_paise: 10000,
      _reason: "Express iron",
      _idempotency_key: `fd-lim-3-${RUN_ID}`,
    });
    expect(ch3Fail.error?.code).toBe("42501");
    expect(ch3Fail.error?.message).toMatch(/exceeds front desk limit/i);

    // Front desk cannot void ch1
    const fdVoid = await aFd1.client.rpc("void_folio_charge", {
      _charge_id: ch1.data[0].out_charge_id,
      _reason: "Try void",
    });
    expect(fdVoid.error?.code).toBe("42501");

    // Manager voids ch1 (reason required)
    const emptyVoid = await aPm1.client.rpc("void_folio_charge", {
      _charge_id: ch1.data[0].out_charge_id,
      _reason: "   ",
    });
    expect(emptyVoid.error?.code).toBe("22023");

    const okVoid = await aPm1.client.rpc("void_folio_charge", {
      _charge_id: ch1.data[0].out_charge_id,
      _reason: "Entered by mistake",
    });
    expect(okVoid.error).toBeNull();
    expect(okVoid.data[0].out_is_voided).toBe(true);

    // Double void blocked
    const dupVoid = await aPm1.client.rpc("void_folio_charge", {
      _charge_id: ch1.data[0].out_charge_id,
      _reason: "Again",
    });
    expect(dupVoid.error?.code).toBe("P0001");

    // Now active sum is 25000, so ch3 (10000) succeeds (total 35000 <= 50000)!
    const ch3Ok = await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: res.id,
      _charge_kind: "other",
      _description: "Iron fee",
      _amount_paise: 10000,
      _reason: "Express iron",
      _idempotency_key: `fd-lim-3-${RUN_ID}`,
    });
    expect(ch3Ok.error).toBeNull();

    // Manager has no limit
    const mgrBig = await aPm1.client.rpc("add_folio_charge", {
      _reservation_id: res.id,
      _charge_kind: "damage",
      _description: "TV screen replacement",
      _amount_paise: 1500000,
      _reason: "Major damage",
      _idempotency_key: `mgr-big-${RUN_ID}`,
    });
    expect(mgrBig.error).toBeNull();
  });

  it("returns zero room charges and waived flag for cancelled and no_show folios while preserving refunds/net paid", async () => {
    const rCancel = await freshRoom();
    const cancelRes = await createRes(aFd1.client, propA1Id, guestA1Id, rCancel, "cancel-folio");

    const adv = await aFd1.client.rpc("record_payment", {
      _reservation_id: cancelRes.id,
      _entry_kind: "advance",
      _payment_method: "cash",
      _amount_paise: 120000,
      _idempotency_key: `cn-adv-${RUN_ID}`,
    });
    expect(adv.error).toBeNull();

    const { error: cancelErr } = await aPm1.client.rpc("cancel_reservation", {
      _reservation_id: cancelRes.id,
      _reason: "Guest plan changed",
    });
    expect(cancelErr).toBeNull();

    const { data: cf1, error: cf1Err } = await aAcc1.client.rpc("get_reservation_folio", {
      _reservation_id: cancelRes.id,
    });
    expect(cf1Err).toBeNull();
    expect(cf1[0].out_reservation_status).toBe("cancelled");
    expect(cf1[0].out_charges_waived).toBe(true);
    expect(cf1[0].out_room_lines).toEqual([]);
    expect(Number(cf1[0].out_room_subtotal_paise)).toBe(0);
    expect(Number(cf1[0].out_manual_charges_total_paise)).toBe(0);
    expect(Number(cf1[0].out_total_charges_before_tax_paise)).toBe(0);
    expect(Number(cf1[0].out_total_advances_paise)).toBe(120000);
    expect(Number(cf1[0].out_net_paid_paise)).toBe(120000);
    expect(Number(cf1[0].out_balance_before_tax_paise)).toBe(-120000);

    // Refund on cancelled booking works and brings net paid & balance to 0
    const ref = await aPm1.client.rpc("record_payment", {
      _reservation_id: cancelRes.id,
      _entry_kind: "refund",
      _payment_method: "cash",
      _amount_paise: 120000,
      _idempotency_key: `cn-ref-${RUN_ID}`,
      _note: "Full advance refunded",
    });
    expect(ref.error).toBeNull();

    const { data: cf2 } = await aAcc1.client.rpc("get_reservation_folio", {
      _reservation_id: cancelRes.id,
    });
    expect(Number(cf2[0].out_total_refunds_paise)).toBe(120000);
    expect(Number(cf2[0].out_net_paid_paise)).toBe(0);
    expect(Number(cf2[0].out_balance_before_tax_paise)).toBe(0);

    // No-show folio also waived
    const rNs = await freshRoom();
    const nsRes = await createRes(aFd1.client, propA1Id, guestA1Id, rNs, "noshow-folio", {
      arrivalHours: -2,
    });
    const { error: nsErr } = await aPm1.client.rpc("mark_reservation_no_show", {
      _reservation_id: nsRes.id,
      _reason: "Guest did not arrive",
    });
    expect(nsErr).toBeNull();

    const { data: nsf } = await aOwner.client.rpc("get_reservation_folio", {
      _reservation_id: nsRes.id,
    });
    expect(nsf[0].out_reservation_status).toBe("no_show");
    expect(nsf[0].out_charges_waived).toBe(true);
    expect(Number(nsf[0].out_total_charges_before_tax_paise)).toBe(0);
  });

  it("issues strictly gapless receipt numbers under Promise.all and after a rolled-back transaction", async () => {
    // Use isolated property A2 (prefix 'SEQ') so receipts start cleanly at SEQ-000001
    const resIds: string[] = [];
    for (let i = 0; i < 7; i++) {
      const rm = await freshRoom(propA2Id, rtA2StdId, aOwner.client);
      const r = await createRes(aOwner.client, propA2Id, guestA2Id, rm, `seq-${i}`, {
        arrivalHours: 24 + i * 72,
      });
      resIds.push(r.id);
    }

    const batch = await Promise.all(
      resIds.slice(0, 6).map((resId, idx) =>
        aOwner.client.rpc("record_payment", {
          _reservation_id: resId,
          _entry_kind: "advance",
          _payment_method: "upi",
          _amount_paise: 10000,
          _idempotency_key: `seq-batch-${idx}-${RUN_ID}`,
        })
      )
    );

    for (const r of batch) {
      expect(r.error).toBeNull();
    }
    const receipts = batch
      .map((r) => r.data[0].out_receipt_number as string)
      .sort();
    expect(receipts).toEqual([
      "SEQ-000001",
      "SEQ-000002",
      "SEQ-000003",
      "SEQ-000004",
      "SEQ-000005",
      "SEQ-000006",
    ]);

    // Roll back a transaction after calling the real record_payment RPC
    const pg = new PgClient({
      connectionString: SUPABASE_DB_URL,
      ssl: { rejectUnauthorized: false },
    });
    await pg.connect();
    try {
      await pg.query("BEGIN");
      await pg.query(
        `SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)`,
        [aOwner.id]
      );
      const { rows } = await pg.query(
        `SELECT out_receipt_number FROM public.record_payment($1::uuid, 'advance', 'cash', 10000, $2::text, NULL, 'Will rollback')`,
        [resIds[6], `seq-rb-rpc-${RUN_ID}`]
      );
      expect(rows[0].out_receipt_number).toBe("SEQ-000007");
      await pg.query("ROLLBACK");
    } finally {
      await pg.end();
    }

    // Next committed record_payment MUST still receive SEQ-000007 (zero gap)
    const afterRollback = await aOwner.client.rpc("record_payment", {
      _reservation_id: resIds[6],
      _entry_kind: "advance",
      _payment_method: "cash",
      _amount_paise: 10000,
      _idempotency_key: `seq-after-rb-${RUN_ID}`,
    });
    expect(afterRollback.error).toBeNull();
    expect(afterRollback.data[0].out_receipt_number).toBe("SEQ-000007");
  });

  it("matches lib/reservations/pricing.ts exactly across 10 fixed cases (including >32-bit int totals)", async () => {
    const cases: RoomChargeInput[] = [
      { days: 1, ratePer24hPaise: 250000, extraAdultRatePaise: 70000, extraChildRatePaise: 40000, baseOccupancySnapshot: 2, adults: 1, children: 0 },
      { days: 3, ratePer24hPaise: 250000, extraAdultRatePaise: 70000, extraChildRatePaise: 40000, baseOccupancySnapshot: 2, adults: 2, children: 0 },
      { days: 2, ratePer24hPaise: 250000, extraAdultRatePaise: 70000, extraChildRatePaise: 40000, baseOccupancySnapshot: 2, adults: 3, children: 0 },
      { days: 4, ratePer24hPaise: 250000, extraAdultRatePaise: 70000, extraChildRatePaise: 40000, baseOccupancySnapshot: 2, adults: 2, children: 2 },
      { days: 2, ratePer24hPaise: 250000, extraAdultRatePaise: 70000, extraChildRatePaise: 40000, baseOccupancySnapshot: 2, adults: 1, children: 1 },
      { days: 5, ratePer24hPaise: 250000, extraAdultRatePaise: 70000, extraChildRatePaise: 40000, baseOccupancySnapshot: 2, adults: 1, children: 3 },
      { days: 3, ratePer24hPaise: 320050, extraAdultRatePaise: 85025, extraChildRatePaise: 42575, baseOccupancySnapshot: 2, adults: 4, children: 2 },
      { days: 7, ratePer24hPaise: 0, extraAdultRatePaise: 0, extraChildRatePaise: 0, baseOccupancySnapshot: 2, adults: 2, children: 1 },
      { days: 90, ratePer24hPaise: 100000000, extraAdultRatePaise: 5000000, extraChildRatePaise: 2500000, baseOccupancySnapshot: 2, adults: 3, children: 1 },
      { days: 1, ratePer24hPaise: 180000, extraAdultRatePaise: 50000, extraChildRatePaise: 30000, baseOccupancySnapshot: 3, adults: 0, children: 4 },
    ];

    for (const input of cases) {
      const ts = computeRoomChargePaise(input);
      const { data, error } = await aOwner.client.rpc("compute_room_charge_paise", {
        _days: input.days,
        _rate_per_24h_paise: input.ratePer24hPaise,
        _extra_adult_rate_paise: input.extraAdultRatePaise,
        _extra_child_rate_paise: input.extraChildRatePaise,
        _base_occupancy_snapshot: input.baseOccupancySnapshot,
        _adults: input.adults,
        _children: input.children,
      });
      expect(error).toBeNull();
      const sqlRow = data[0];
      expect(Number(sqlRow.out_days)).toBe(ts.days);
      expect(Number(sqlRow.out_base_room_charge_paise)).toBe(ts.baseRoomChargePaise);
      expect(Number(sqlRow.out_extra_adults)).toBe(ts.extraAdults);
      expect(Number(sqlRow.out_extra_children)).toBe(ts.extraChildren);
      expect(Number(sqlRow.out_extra_adult_charge_paise)).toBe(ts.extraAdultChargePaise);
      expect(Number(sqlRow.out_extra_child_charge_paise)).toBe(ts.extraChildChargePaise);
      expect(Number(sqlRow.out_per_24h_total_paise)).toBe(ts.per24hTotalPaise);
      expect(Number(sqlRow.out_total_before_tax_paise)).toBe(ts.totalBeforeTaxPaise);
      expect(sqlRow.out_tax_label).toBe(ts.taxLabel);
    }

    // Also verify get_reservation_folio room subtotal matches computeReservationTotalBeforeTaxPaise
    const { data: folio } = await aOwner.client.rpc("get_reservation_folio", {
      _reservation_id: baseResId,
    });
    const tsTotal = computeReservationTotalBeforeTaxPaise(
      [
        {
          ratePer24hPaise: 250000,
          extraAdultRatePaise: 70000,
          extraChildRatePaise: 40000,
          baseOccupancySnapshot: 2,
          adults: 2,
          children: 0,
        },
      ],
      2
    );
    expect(Number(folio[0].out_room_subtotal_paise)).toBe(tsTotal.totalBeforeTaxPaise);
    expect(folio[0].out_tax_label).toBe(tsTotal.taxLabel);
  });

  it("writes audit_logs for sequences, payments, and folio_charges without idempotency secrets", async () => {
    const { data: payAudits, error: pErr } = await admin
      .from("audit_logs")
      .select("org_id, property_id, entity_type, entity_id, actor_user_id, metadata")
      .eq("org_id", orgAId)
      .eq("entity_type", "payments")
      .eq("entity_id", seededPaymentId);
    expect(pErr).toBeNull();
    expect(payAudits!.length).toBeGreaterThanOrEqual(1);
    expect(payAudits![0].property_id).toBe(propA1Id);
    expect(payAudits![0].actor_user_id).toBe(aFd1.id);
    const payMetaText = JSON.stringify(payAudits![0].metadata);
    expect(payMetaText).not.toContain("idempotency_key");
    expect(payMetaText).not.toContain("idempotency_hash");
    expect(payMetaText).not.toContain(`seed-pay-key-${RUN_ID}`);

    const { data: chgAudits, error: cErr } = await admin
      .from("audit_logs")
      .select("org_id, property_id, entity_type, entity_id, actor_user_id, metadata")
      .eq("org_id", orgAId)
      .eq("entity_type", "folio_charges")
      .eq("entity_id", seededChargeId);
    expect(cErr).toBeNull();
    expect(chgAudits!.length).toBeGreaterThanOrEqual(1);
    expect(chgAudits![0].property_id).toBe(propA1Id);
    expect(chgAudits![0].actor_user_id).toBe(aPm1.id);
    const chgMetaText = JSON.stringify(chgAudits![0].metadata);
    expect(chgMetaText).not.toContain("idempotency_key");
    expect(chgMetaText).not.toContain("idempotency_hash");
    expect(chgMetaText).not.toContain(`seed-chg-key-${RUN_ID}`);

    const { data: seqAudits, error: sErr } = await admin
      .from("audit_logs")
      .select("org_id, property_id, entity_type")
      .eq("org_id", orgAId)
      .eq("property_id", propA1Id)
      .eq("entity_type", "property_document_sequences");
    expect(sErr).toBeNull();
    expect(seqAudits!.length).toBeGreaterThanOrEqual(1);
  });
});
