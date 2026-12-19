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
const RUN_ID = `p3a2-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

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

describe("Phase 3a-2 Tax Rules, Locked Invoices & Print Logs RLS Suite", () => {
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const anon = makeAnonClient();

  let orgAId: string;
  let propA1Id: string;
  let propA2Id: string;
  let propA3NoRulesId: string;
  let orgBId: string;
  let propB1Id: string;

  let rtA1LowId: string; // 200000 paise/24h -> Band 1 [0, 300000) -> 12%
  let rtA1HighId: string; // 300000 paise/24h -> Band 2 [300000, NULL) -> 18%
  let rtA2StdId: string;
  let rtA3StdId: string;
  let rtB1StdId: string;

  let ruleA1LowId: string;
  let ruleA1HighId: string;
  let ruleA1ManualId: string;

  let guestA1Id: string;
  let guestA2Id: string;
  let guestA3Id: string;
  let guestB1Id: string;

  let aOwner: { id: string; email: string; client: SupabaseClient };
  let aAdmin: { id: string; email: string; client: SupabaseClient };
  let aPm1: { id: string; email: string; client: SupabaseClient };
  let aFd1: { id: string; email: string; client: SupabaseClient };
  let aFd2: { id: string; email: string; client: SupabaseClient };
  let aHk1: { id: string; email: string; client: SupabaseClient };
  let aAcc1: { id: string; email: string; client: SupabaseClient };
  let aInactive: { id: string; email: string; client: SupabaseClient };
  let bOwner: { id: string; email: string; client: SupabaseClient };

  let roomSeq = 1;
  async function freshRoom(
    propertyId = propA1Id,
    roomTypeId = rtA1LowId,
    client: SupabaseClient = aOwner.client
  ): Promise<string> {
    const seq = roomSeq++;
    const { data, error } = await client
      .from("rooms")
      .insert({
        org_id: propertyId === propB1Id ? orgBId : orgAId,
        property_id: propertyId,
        room_type_id: roomTypeId,
        room_number: `T${seq.toString().padStart(3, "0")}`,
        floor: "1",
        wing: "Main",
        status: "available",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    return data!.id as string;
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

  async function createCheckedOutStay(
    client: SupabaseClient,
    propertyId: string,
    guestId: string,
    rooms: { room_id: string; adults: number; children: number }[],
    tag: string,
    days = 2,
    opts?: { skipCheckout?: boolean }
  ): Promise<{ id: string; code: string; resRoomIds: string[] }> {
    const { data: resData, error: resErr } = await client.rpc("create_reservation", {
      _property_id: propertyId,
      _guest_id: guestId,
      _booking_source: "walk_in",
      _arrival_at: offsetIso(-1),
      _days: days,
      _rooms: rooms,
      _idempotency_key: `r3a2-${tag}-${RUN_ID}`,
    });
    expect(resErr).toBeNull();
    const resId = resData[0].out_reservation_id as string;
    const code = resData[0].out_reservation_code as string;

    const { data: rrRows, error: rrErr } = await admin
      .from("reservation_rooms")
      .select("id, room_id")
      .eq("reservation_id", resId);
    expect(rrErr).toBeNull();

    const assignments = (rrRows ?? []).map((rr, idx) => ({
      reservation_room_id: rr.id,
      room_id: rr.room_id,
      adults: rooms.find((rm) => rm.room_id === rr.room_id)?.adults ?? 1,
      children: rooms.find((rm) => rm.room_id === rr.room_id)?.children ?? 0,
      stay_guests: [
        {
          full_name: `Guest ${tag} ${idx + 1}`,
          guest_kind: "adult",
          is_primary: idx === 0,
          id_type: "aadhaar",
          id_last4: "4321",
        },
      ],
    }));

    const { error: ciErr } = await client.rpc("check_in_reservation", {
      _reservation_id: resId,
      _idempotency_key: `ci3a2-${tag}-${RUN_ID}`,
      _room_assignments: assignments,
    });
    expect(ciErr).toBeNull();

    if (!opts?.skipCheckout) {
      const { error: coErr } = await client.rpc("check_out_reservation", {
        _reservation_id: resId,
        _idempotency_key: `co3a2-${tag}-${RUN_ID}`,
      });
      expect(coErr).toBeNull();
    }

    return { id: resId, code, resRoomIds: (rrRows ?? []).map((r) => r.id as string) };
  }

  let baseResId: string;
  let baseInvoiceId: string;
  let baseChargeId: string;
  let propBResId: string;
  let propBInvoiceId: string;

  beforeAll(async () => {
    aOwner = await createAuthedUser(admin, "a-owner");
    aAdmin = await createAuthedUser(admin, "a-admin");
    aPm1 = await createAuthedUser(admin, "a-pm1");
    aFd1 = await createAuthedUser(admin, "a-fd1");
    aFd2 = await createAuthedUser(admin, "a-fd2");
    aHk1 = await createAuthedUser(admin, "a-hk1");
    aAcc1 = await createAuthedUser(admin, "a-acc1");
    aInactive = await createAuthedUser(admin, "a-inactive");
    bOwner = await createAuthedUser(admin, "b-owner");

    const { data: orgAData, error: orgAErr } = await aOwner.client.rpc(
      "create_org_with_owner",
      {
        _org_name: `Org A 3a2 ${RUN_ID}`,
        _org_slug: `org-a-3a2-${RUN_ID}`.toLowerCase(),
        _property_name: "Sample Hotel A1",
        _property_code: "A1",
        _timezone: "Asia/Kolkata",
        _currency_code: "INR",
      }
    );
    expect(orgAErr).toBeNull();
    orgAId = orgAData[0].out_org_id;
    propA1Id = orgAData[0].out_property_id;

    // Set address INCLUDING country_code='IN' so we verify country_code is NOT appended
    const { error: propUpdErr } = await aOwner.client
      .from("properties")
      .update({
        address_line1: "12 MG Road",
        city: "Pune",
        state: "Maharashtra",
        postal_code: "411001",
        country_code: "IN",
        phone: "02012345678",
        email: "desk@sample.test",
      })
      .eq("id", propA1Id);
    expect(propUpdErr).toBeNull();

    const { error: hsA1Err } = await aOwner.client
      .from("hotel_settings")
      .update({
        legal_name: "Sample Hospitality Pvt Ltd",
        gstin: "27ABCDE1234F1Z5",
        invoice_prefix: "INV",
        receipt_prefix: "RCP",
        front_desk_charge_limit_paise: 100000,
      })
      .eq("property_id", propA1Id);
    expect(hsA1Err).toBeNull();

    const { data: propA2, error: pA2Err } = await aOwner.client
      .from("properties")
      .insert({
        org_id: orgAId,
        name: "Sample Hotel A2",
        code: "A2",
        timezone: "Asia/Kolkata",
        currency_code: "INR",
      })
      .select("id")
      .single();
    expect(pA2Err).toBeNull();
    propA2Id = propA2!.id;

    await aOwner.client.from("hotel_settings").insert({
      org_id: orgAId,
      property_id: propA2Id,
      invoice_prefix: "TAX",
      receipt_prefix: "RCP",
    });

    const { data: propA3, error: pA3Err } = await aOwner.client
      .from("properties")
      .insert({
        org_id: orgAId,
        name: "Sample Hotel A3 No Rules",
        code: "A3",
        timezone: "Asia/Kolkata",
        currency_code: "INR",
      })
      .select("id")
      .single();
    expect(pA3Err).toBeNull();
    propA3NoRulesId = propA3!.id;

    const { data: orgBData, error: orgBErr } = await bOwner.client.rpc(
      "create_org_with_owner",
      {
        _org_name: `Org B 3a2 ${RUN_ID}`,
        _org_slug: `org-b-3a2-${RUN_ID}`.toLowerCase(),
        _property_name: "Sample Hotel B1",
        _property_code: "B1",
        _timezone: "Asia/Kolkata",
        _currency_code: "INR",
      }
    );
    expect(orgBErr).toBeNull();
    orgBId = orgBData[0].out_org_id;
    propB1Id = orgBData[0].out_property_id;

    await inviteAndAccept(aOwner.client, orgAId, null, "org_admin", aAdmin, "adm");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "property_manager", aPm1, "pm1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "front_desk", aFd1, "fd1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "front_desk", aFd2, "fd2");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "housekeeping", aHk1, "hk1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "accounting", aAcc1, "acc1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "front_desk", aInactive, "ina");

    await aOwner.client
      .from("staff_memberships")
      .update({ is_active: false })
      .eq("org_id", orgAId)
      .eq("user_id", aInactive.id);

    // Tax rules on propA1: [0, 300000) -> 12%, [300000, NULL) -> 18%, manual -> 5%
    const { data: rLow, error: rlErr } = await aPm1.client
      .from("property_tax_rules")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        name: "Room Low Band 12%",
        charge_scope: "room",
        min_tariff_paise: 0,
        max_tariff_paise: 300000,
        tax_rate_bps: 1200,
        split_mode: "equal_two_part",
        component_1_label: "CGST",
        component_2_label: "SGST",
        sac_code: "996311",
        is_active: true,
      })
      .select("id")
      .single();
    expect(rlErr).toBeNull();
    ruleA1LowId = rLow!.id;

    const { data: rHigh, error: rhErr } = await aPm1.client
      .from("property_tax_rules")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        name: "Room High Band 18%",
        charge_scope: "room",
        min_tariff_paise: 300000,
        max_tariff_paise: null,
        tax_rate_bps: 1800,
        split_mode: "equal_two_part",
        component_1_label: "CGST",
        component_2_label: "SGST",
        sac_code: "996311",
        is_active: true,
      })
      .select("id")
      .single();
    expect(rhErr).toBeNull();
    ruleA1HighId = rHigh!.id;

    const { data: rMan, error: rmErr } = await aPm1.client
      .from("property_tax_rules")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        name: "Manual Charges 5%",
        charge_scope: "manual_charges",
        tax_rate_bps: 500,
        split_mode: "single",
        component_1_label: "Tax",
        is_active: true,
      })
      .select("id")
      .single();
    expect(rmErr).toBeNull();
    ruleA1ManualId = rMan!.id;

    // Tax rule on propA2 (0% single) and propB1 (10% single)
    const { error: a2RuleErr } = await aOwner.client.from("property_tax_rules").insert({
      org_id: orgAId,
      property_id: propA2Id,
      name: "Zero Tax",
      charge_scope: "room",
      min_tariff_paise: 0,
      max_tariff_paise: null,
      tax_rate_bps: 0,
      split_mode: "single",
      is_active: true,
    });
    expect(a2RuleErr).toBeNull();

    const { error: bRuleErr } = await bOwner.client.from("property_tax_rules").insert({
      org_id: orgBId,
      property_id: propB1Id,
      name: "Org B Tax",
      charge_scope: "room",
      min_tariff_paise: 0,
      max_tariff_paise: null,
      tax_rate_bps: 1000,
      split_mode: "single",
      is_active: true,
    });
    expect(bRuleErr).toBeNull();

    // Room types
    const { data: rtLow } = await aOwner.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "LOW",
        name: "Standard Low",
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
    rtA1LowId = rtLow!.id;

    const { data: rtHigh } = await aOwner.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "HIGH",
        name: "Deluxe Boundary",
        base_occupancy: 2,
        max_occupancy: 4,
        max_adults: 3,
        max_children: 2,
        base_rate_paise: 300000, // EXACTLY at Band 1 max -> must fall into Band 2 (18%)!
        extra_adult_rate_paise: 70000,
        extra_child_rate_paise: 40000,
      })
      .select("id")
      .single();
    rtA1HighId = rtHigh!.id;

    const { data: rtA2 } = await aOwner.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA2Id,
        code: "STD",
        name: "Standard A2",
        base_occupancy: 2,
        max_occupancy: 3,
        max_adults: 2,
        max_children: 1,
        base_rate_paise: 150000,
      })
      .select("id")
      .single();
    rtA2StdId = rtA2!.id;

    const { data: rtA3 } = await aOwner.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA3NoRulesId,
        code: "STD",
        name: "Standard A3",
        base_occupancy: 2,
        max_occupancy: 3,
        max_adults: 2,
        max_children: 1,
        base_rate_paise: 150000,
      })
      .select("id")
      .single();
    rtA3StdId = rtA3!.id;

    const { data: rtB1 } = await bOwner.client
      .from("room_types")
      .insert({
        org_id: orgBId,
        property_id: propB1Id,
        code: "STD",
        name: "Standard B1",
        base_occupancy: 2,
        max_occupancy: 3,
        max_adults: 2,
        max_children: 1,
        base_rate_paise: 220000,
      })
      .select("id")
      .single();
    rtB1StdId = rtB1!.id;

    // Guests (with guest_identities for check-in requirement)
    const { data: g1 } = await aFd1.client
      .from("guests")
      .insert({ org_id: orgAId, property_id: propA1Id, full_name: "Guest One", mobile: "+919876543210" })
      .select("id")
      .single();
    guestA1Id = g1!.id;
    expect(
      (
        await aFd1.client.from("guest_identities").insert({
          org_id: orgAId,
          property_id: propA1Id,
          guest_id: guestA1Id,
          id_type: "aadhaar",
          id_last4: "4321",
        })
      ).error
    ).toBeNull();

    const { data: g2 } = await aOwner.client
      .from("guests")
      .insert({ org_id: orgAId, property_id: propA2Id, full_name: "Guest Two", mobile: "+919876543211" })
      .select("id")
      .single();
    guestA2Id = g2!.id;
    expect(
      (
        await aOwner.client.from("guest_identities").insert({
          org_id: orgAId,
          property_id: propA2Id,
          guest_id: guestA2Id,
          id_type: "aadhaar",
          id_last4: "5678",
        })
      ).error
    ).toBeNull();

    const { data: g3 } = await aOwner.client
      .from("guests")
      .insert({ org_id: orgAId, property_id: propA3NoRulesId, full_name: "Guest Three", mobile: "+919876543212" })
      .select("id")
      .single();
    guestA3Id = g3!.id;
    expect(
      (
        await aOwner.client.from("guest_identities").insert({
          org_id: orgAId,
          property_id: propA3NoRulesId,
          guest_id: guestA3Id,
          id_type: "aadhaar",
          id_last4: "9012",
        })
      ).error
    ).toBeNull();

    const { data: gb } = await bOwner.client
      .from("guests")
      .insert({ org_id: orgBId, property_id: propB1Id, full_name: "Guest B1", mobile: "+919876543213" })
      .select("id")
      .single();
    guestB1Id = gb!.id;
    expect(
      (
        await bOwner.client.from("guest_identities").insert({
          org_id: orgBId,
          property_id: propB1Id,
          guest_id: guestB1Id,
          id_type: "aadhaar",
          id_last4: "3456",
        })
      ).error
    ).toBeNull();

    // Base stay: record advance while checked_in, then check out, add manual charge, and issue invoice
    const baseRoom = await freshRoom(propA1Id, rtA1LowId);
    const baseStay = await createCheckedOutStay(
      aFd1.client,
      propA1Id,
      guestA1Id,
      [{ room_id: baseRoom, adults: 2, children: 0 }],
      "base",
      2,
      { skipCheckout: true }
    );
    baseResId = baseStay.id;

    const { error: advErr } = await aFd1.client.rpc("record_payment", {
      _reservation_id: baseResId,
      _entry_kind: "advance",
      _payment_method: "upi",
      _amount_paise: 100000,
      _idempotency_key: `base-adv-key-${RUN_ID}`,
    });
    expect(advErr).toBeNull();

    const { error: baseCoErr } = await aFd1.client.rpc("check_out_reservation", {
      _reservation_id: baseResId,
      _idempotency_key: `co3a2-base-${RUN_ID}`,
    });
    expect(baseCoErr).toBeNull();

    const { data: chgData, error: chgErr } = await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: baseResId,
      _charge_kind: "damage",
      _description: "Broken lamp",
      _amount_paise: 50000,
      _reason: "Room inspection",
      _idempotency_key: `base-chg-key-${RUN_ID}`,
    });
    expect(chgErr).toBeNull();
    baseChargeId = chgData[0].out_charge_id;

    const { data: invData, error: invErr } = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: baseResId,
      _idempotency_key: `base-inv-key-${RUN_ID}`,
    });
    expect(invErr).toBeNull();
    baseInvoiceId = invData[0].out_invoice_id;

    // Org B stay + invoice
    const bRoom = await freshRoom(propB1Id, rtB1StdId, bOwner.client);
    const bStay = await createCheckedOutStay(
      bOwner.client,
      propB1Id,
      guestB1Id,
      [{ room_id: bRoom, adults: 1, children: 0 }],
      "bbase",
      1
    );
    propBResId = bStay.id;
    const { data: bInv, error: bInvErr } = await bOwner.client.rpc("issue_invoice", {
      _reservation_id: propBResId,
      _idempotency_key: `bbase-inv-key-${RUN_ID}`,
    });
    expect(bInvErr).toBeNull();
    propBInvoiceId = bInv[0].out_invoice_id;
  });

  it("enforces role permissions: front_desk cannot write tax rules; accounting cannot issue/print/write; anon/housekeeping/cross-tenant blocked", async () => {
    // Anon blocked
    for (const tbl of ["property_tax_rules", "invoices", "invoice_lines", "invoice_print_logs"]) {
      const { error } = await anon.from(tbl).select("id").limit(1);
      expect(error?.code).toBe("42501");
    }
    expect((await anon.rpc("get_invoice", { _invoice_id: baseInvoiceId })).error?.code).toBe("42501");
    expect((await anon.rpc("issue_invoice", { _reservation_id: baseResId, _idempotency_key: `anon-inv-${RUN_ID}` })).error?.code).toBe("42501");
    expect((await anon.rpc("record_invoice_print", { _invoice_id: baseInvoiceId })).error?.code).toBe("42501");

    // Front desk cannot INSERT or UPDATE property_tax_rules
    const fdIns = await aFd1.client.from("property_tax_rules").insert({
      org_id: orgAId,
      property_id: propA1Id,
      name: "FD Hack Rule",
      charge_scope: "room",
      min_tariff_paise: 90000000,
      max_tariff_paise: 90000001,
      tax_rate_bps: 0,
      split_mode: "single",
    });
    expect(fdIns.error?.code).toBe("42501");

    const fdUpd = await aFd1.client
      .from("property_tax_rules")
      .update({ tax_rate_bps: 0 })
      .eq("id", ruleA1LowId);
    expect(fdUpd.error).toBeNull(); // RLS filters out row (0 rows updated)
    const { data: verifyRule } = await admin
      .from("property_tax_rules")
      .select("tax_rate_bps")
      .eq("id", ruleA1LowId)
      .single();
    expect(verifyRule!.tax_rate_bps).toBe(1200);

    // Accounting CAN read invoice/rules, CANNOT issue, print, or write rules
    const accInv = await aAcc1.client.rpc("get_invoice", { _invoice_id: baseInvoiceId });
    expect(accInv.error).toBeNull();
    expect(accInv.data[0].out_invoice_id).toBe(baseInvoiceId);

    const accIssue = await aAcc1.client.rpc("issue_invoice", {
      _reservation_id: baseResId,
      _idempotency_key: `acc-iss-${RUN_ID}`,
    });
    expect(accIssue.error?.code).toBe("42501");

    const accPrint = await aAcc1.client.rpc("record_invoice_print", {
      _invoice_id: baseInvoiceId,
    });
    expect(accPrint.error?.code).toBe("42501");

    const accRule = await aAcc1.client.from("property_tax_rules").insert({
      org_id: orgAId,
      property_id: propA1Id,
      name: "Acc Hack Rule",
      charge_scope: "room",
      min_tariff_paise: 80000000,
      max_tariff_paise: 80000001,
      tax_rate_bps: 0,
      split_mode: "single",
    });
    expect(accRule.error?.code).toBe("42501");

    // Housekeeping, inactive, and Org B owner see zero rows and fail RPCs
    for (const actor of [aHk1, aInactive, bOwner]) {
      expect((await actor.client.from("invoices").select("id").eq("id", baseInvoiceId)).data).toEqual([]);
      expect((await actor.client.from("invoice_lines").select("id").eq("invoice_id", baseInvoiceId)).data).toEqual([]);
      expect((await actor.client.from("invoice_print_logs").select("id").eq("invoice_id", baseInvoiceId)).data).toEqual([]);
      expect((await actor.client.from("property_tax_rules").select("id").eq("property_id", propA1Id)).data).toEqual([]);
      expect((await actor.client.rpc("get_invoice", { _invoice_id: baseInvoiceId })).error?.code).toBe("42501");
      expect((await actor.client.rpc("record_invoice_print", { _invoice_id: baseInvoiceId })).error?.code).toBe("42501");
    }

    // Org A cannot read Org B invoice
    expect((await aOwner.client.rpc("get_invoice", { _invoice_id: propBInvoiceId })).error?.code).toBe("42501");
  });

  it("blocks selecting idempotency secrets on invoices, direct writes on locked tables, and mismatched qty*unit", async () => {
    for (const col of ["idempotency_key", "idempotency_hash"]) {
      const { error } = await aOwner.client.from("invoices").select(col).eq("id", baseInvoiceId);
      expect(error?.code).toBe("42501");
    }

    expect((await aOwner.client.from("invoices").update({ status: "voided" }).eq("id", baseInvoiceId)).error?.code).toBe("42501");
    expect((await aOwner.client.from("invoices").delete().eq("id", baseInvoiceId)).error?.code).toBe("42501");
    expect((await aOwner.client.from("invoice_lines").delete().eq("invoice_id", baseInvoiceId)).error?.code).toBe("42501");
    expect((await aOwner.client.from("invoice_print_logs").delete().eq("invoice_id", baseInvoiceId)).error?.code).toBe("42501");
    expect((await aOwner.client.from("property_tax_rules").delete().eq("id", ruleA1LowId)).error?.code).toBe("42501");

    const pg = new PgClient({ connectionString: SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
    await pg.connect();
    try {
      await expect(
        pg.query(`UPDATE public.invoices SET guest_name = 'Tampered Name' WHERE id = $1`, [baseInvoiceId])
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        pg.query(`DELETE FROM public.invoices WHERE id = $1`, [baseInvoiceId])
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        pg.query(`DELETE FROM public.invoice_lines WHERE invoice_id = $1`, [baseInvoiceId])
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        pg.query(`DELETE FROM public.property_tax_rules WHERE id = $1`, [ruleA1LowId])
      ).rejects.toMatchObject({ code: "42501" });

      // CHECK amount_before_tax_paise = quantity * unit_amount_paise rejects bad line (23514)
      await pg.query("BEGIN");
      await pg.query(`SELECT set_config('hms.allow_invoice_write', 'on', true)`);
      await expect(
        pg.query(
          `INSERT INTO public.invoice_lines (
            org_id, property_id, invoice_id, line_order, line_kind, description,
            quantity, unit_amount_paise, amount_before_tax_paise,
            tax_rule_id, tax_rule_name, tax_rate_bps, tax_split_mode,
            tax_component_1_paise, tax_component_2_paise, tax_amount_paise, line_total_paise
          ) VALUES ($1,$2,$3,99,'room','Bad math',2,10000,19999,$4,'Bad',0,'single',0,0,0,19999)`,
          [orgAId, propA1Id, baseInvoiceId, ruleA1LowId]
        )
      ).rejects.toMatchObject({ code: "23514" });
      await pg.query("ROLLBACK");
    } finally {
      await pg.end();
    }
  });

  it("refuses overlapping room tax bands (23P01) and duplicate active manual_charges rule (23505)", async () => {
    const overlap = await aPm1.client.from("property_tax_rules").insert({
      org_id: orgAId,
      property_id: propA1Id,
      name: "Overlapping Band",
      charge_scope: "room",
      min_tariff_paise: 250000,
      max_tariff_paise: 350000,
      tax_rate_bps: 1500,
      split_mode: "single",
      is_active: true,
    });
    expect(overlap.error?.code).toBe("23P01");

    const dupManual = await aPm1.client.from("property_tax_rules").insert({
      org_id: orgAId,
      property_id: propA1Id,
      name: "Second Manual Rule",
      charge_scope: "manual_charges",
      tax_rate_bps: 1200,
      split_mode: "single",
      is_active: true,
    });
    expect(dupManual.error?.code).toBe("23505");

    expect(ruleA1HighId).toBeTruthy();
    expect(ruleA1ManualId).toBeTruthy();
  });

  it("places boundary price (300000) into the NEXT band and handles two rooms in different bands on one invoice", async () => {
    const rLow = await freshRoom(propA1Id, rtA1LowId);
    const rHigh = await freshRoom(propA1Id, rtA1HighId);
    const stay = await createCheckedOutStay(
      aFd1.client,
      propA1Id,
      guestA1Id,
      [
        { room_id: rLow, adults: 2, children: 0 }, // 200000/24h -> Band 1 (12%)
        { room_id: rHigh, adults: 2, children: 0 }, // 300000/24h EXACTLY -> Band 2 (18%)
      ],
      "twobands",
      2
    );

    const { data: issued, error } = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: stay.id,
      _idempotency_key: `twobands-inv-${RUN_ID}`,
    });
    expect(error).toBeNull();
    const { data: invData } = await aFd1.client.rpc("get_invoice", {
      _invoice_id: issued[0].out_invoice_id,
    });
    const lines = invData[0].out_lines as Array<Record<string, unknown>>;
    expect(lines.length).toBe(2);

    const lowLine = lines.find((l) => Number(l.unit_amount_paise) === 200000)!;
    const highLine = lines.find((l) => Number(l.unit_amount_paise) === 300000)!;
    expect(lowLine.tax_rate_bps).toBe(1200);
    expect(highLine.tax_rate_bps).toBe(1800);
    expect(Number(lowLine.tax_amount_paise)).toBe(48000); // 400000 * 12%
    expect(Number(highLine.tax_amount_paise)).toBe(108000); // 600000 * 18%
    expect(Number(invData[0].out_subtotal_before_tax_paise)).toBe(1000000);
    expect(Number(invData[0].out_tax_total_paise)).toBe(156000);
    expect(Number(invData[0].out_grand_total_paise)).toBe(1156000);
  });

  it("refuses issuing when no tax rule matches or when stay is not checked_out", async () => {
    const rNoRule = await freshRoom(propA3NoRulesId, rtA3StdId);
    const stayNoRule = await createCheckedOutStay(
      aOwner.client,
      propA3NoRulesId,
      guestA3Id,
      [{ room_id: rNoRule, adults: 1, children: 0 }],
      "norule",
      1
    );
    const noRuleRes = await aOwner.client.rpc("issue_invoice", {
      _reservation_id: stayNoRule.id,
      _idempotency_key: `norule-inv-${RUN_ID}`,
    });
    expect(noRuleRes.error?.code).toBe("P0001");
    expect(noRuleRes.error?.message).toBe(
      "No tax rule matches this charge; add a rule in Settings (use 0% if the hotel charges no tax)"
    );

    // Not checked out yet
    const rActive = await freshRoom(propA1Id, rtA1LowId);
    const activeStay = await createCheckedOutStay(
      aFd1.client,
      propA1Id,
      guestA1Id,
      [{ room_id: rActive, adults: 1, children: 0 }],
      "active-stay",
      1,
      { skipCheckout: true }
    );
    const notOutRes = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: activeStay.id,
      _idempotency_key: `notout-inv-${RUN_ID}`,
    });
    expect(notOutRes.error?.code).toBe("P0001");
  });

  it("rounds tax half-up in pure integer math and splits odd paise so components add up exactly", async () => {
    const cases = [
      { amt: 10, bps: 500, mode: "single", tax: 1, c1: 1, c2: 0 }, // 0.5 -> 1
      { amt: 9, bps: 500, mode: "single", tax: 0, c1: 0, c2: 0 }, // 0.45 -> 0
      { amt: 101, bps: 1200, mode: "equal_two_part", tax: 12, c1: 6, c2: 6 },
      { amt: 109, bps: 1200, mode: "equal_two_part", tax: 13, c1: 6, c2: 7 }, // odd 13 -> 6+7
      { amt: 9999, bps: 0, mode: "equal_two_part", tax: 0, c1: 0, c2: 0 },
      { amt: 1000, bps: 10000, mode: "equal_two_part", tax: 1000, c1: 500, c2: 500 },
      { amt: 9000000000, bps: 1800, mode: "equal_two_part", tax: 1620000000, c1: 810000000, c2: 810000000 },
    ];
    for (const c of cases) {
      const { data, error } = await aOwner.client.rpc("compute_line_tax_paise", {
        _amount_before_tax_paise: c.amt,
        _tax_rate_bps: c.bps,
        _split_mode: c.mode,
      });
      expect(error).toBeNull();
      expect(Number(data[0].out_tax_amount_paise)).toBe(c.tax);
      expect(Number(data[0].out_component_1_paise)).toBe(c.c1);
      expect(Number(data[0].out_component_2_paise)).toBe(c.c2);
      expect(Number(data[0].out_component_1_paise) + Number(data[0].out_component_2_paise)).toBe(
        Number(data[0].out_tax_amount_paise)
      );
    }
  });

  it("excludes country_code from property_address and keeps issued invoice immutable after upstream edits", async () => {
    const { data: before } = await aOwner.client.rpc("get_invoice", {
      _invoice_id: baseInvoiceId,
    });
    const invBefore = before[0];
    expect(invBefore.out_property_address).toBe("12 MG Road, Pune, Maharashtra, 411001");
    expect(invBefore.out_property_address).not.toContain("IN");

    // Mutate guest, room type rate, property, hotel_settings, and tax rule
    await aOwner.client.from("guests").update({ full_name: "Renamed Guest", mobile: "+919999999999" }).eq("id", guestA1Id);
    await aOwner.client.from("room_types").update({ base_rate_paise: 999999 }).eq("id", rtA1LowId);
    await aOwner.client.from("properties").update({ name: "Renamed Hotel" }).eq("id", propA1Id);
    await aOwner.client.from("hotel_settings").update({ legal_name: "Renamed Pvt Ltd" }).eq("property_id", propA1Id);
    await aPm1.client.from("property_tax_rules").update({ tax_rate_bps: 2800 }).eq("id", ruleA1LowId);

    const { data: after } = await aOwner.client.rpc("get_invoice", {
      _invoice_id: baseInvoiceId,
    });
    const invAfter = after[0];
    expect(invAfter.out_guest_name).toBe("Guest One");
    expect(invAfter.out_guest_mobile).toBe("+919876543210");
    expect(invAfter.out_property_name).toBe("Sample Hotel A1");
    expect(invAfter.out_hotel_legal_name).toBe("Sample Hospitality Pvt Ltd");
    expect(Number(invAfter.out_grand_total_paise)).toBe(Number(invBefore.out_grand_total_paise));
    expect((invAfter.out_lines as Array<{ tax_rate_bps: number }>)[0].tax_rate_bps).toBe(1200);

    // Restore ruleA1LowId back to 1200 bps & rtA1LowId rate
    await aPm1.client.from("property_tax_rules").update({ tax_rate_bps: 1200 }).eq("id", ruleA1LowId);
    await aOwner.client.from("room_types").update({ base_rate_paise: 200000 }).eq("id", rtA1LowId);
  });

  it("enforces idempotent replay, single active invoice under Promise.all, and blocks voiding invoiced charges", async () => {
    // Replay base invoice
    const replay = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: baseResId,
      _idempotency_key: `base-inv-key-${RUN_ID}`,
    });
    expect(replay.error).toBeNull();
    expect(replay.data[0].out_was_replay).toBe(true);
    expect(replay.data[0].out_invoice_id).toBe(baseInvoiceId);

    // Linked manual charge cannot be voided
    const voidLinked = await aPm1.client.rpc("void_folio_charge", {
      _charge_id: baseChargeId,
      _reason: "Try void after invoice",
    });
    expect(voidLinked.error?.code).toBe("P0001");

    // Two concurrent issue_invoice calls with different keys -> EXACTLY ONE succeeds
    const rId = await freshRoom(propA1Id, rtA1LowId);
    const stay = await createCheckedOutStay(
      aFd1.client,
      propA1Id,
      guestA1Id,
      [{ room_id: rId, adults: 1, children: 0 }],
      "inv-race",
      1
    );
    const [i1, i2] = await Promise.all([
      aFd1.client.rpc("issue_invoice", { _reservation_id: stay.id, _idempotency_key: `race-inv-1-${RUN_ID}` }),
      aFd2.client.rpc("issue_invoice", { _reservation_id: stay.id, _idempotency_key: `race-inv-2-${RUN_ID}` }),
    ]);
    const ok = [i1, i2].filter((x) => !x.error);
    const fail = [i1, i2].filter((x) => x.error);
    expect(ok.length).toBe(1);
    expect(fail.length).toBe(1);
    expect(fail[0].error?.code).toBe("23505");

    // Reusing key from base stay on another stay -> 23505
    const crossKey = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: stay.id,
      _idempotency_key: `base-inv-key-${RUN_ID}`,
    });
    expect(crossKey.error?.code).toBe("23505");
  });

  it("issues gapless invoice numbers under Promise.all and after a rolled-back issue_invoice", async () => {
    const stayIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const rm = await freshRoom(propA2Id, rtA2StdId, aOwner.client);
      const st = await createCheckedOutStay(
        aOwner.client,
        propA2Id,
        guestA2Id,
        [{ room_id: rm, adults: 1, children: 0 }],
        `invseq-${i}`,
        1
      );
      stayIds.push(st.id);
    }

    const batch = await Promise.all(
      stayIds.slice(0, 3).map((sid, idx) =>
        aOwner.client.rpc("issue_invoice", {
          _reservation_id: sid,
          _idempotency_key: `invseq-b-${idx}-${RUN_ID}`,
        })
      )
    );
    for (const r of batch) expect(r.error).toBeNull();
    expect(batch.map((r) => r.data[0].out_invoice_number as string).sort()).toEqual([
      "TAX-000001",
      "TAX-000002",
      "TAX-000003",
    ]);

    // Roll back real issue_invoice RPC inside a transaction
    const pg = new PgClient({ connectionString: SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
    await pg.connect();
    try {
      await pg.query("BEGIN");
      await pg.query(
        `SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)`,
        [aOwner.id]
      );
      const { rows } = await pg.query(
        `SELECT out_invoice_number FROM public.issue_invoice($1::uuid, $2::text)`,
        [stayIds[3], `invseq-rb-${RUN_ID}`]
      );
      expect(rows[0].out_invoice_number).toBe("TAX-000004");
      await pg.query("ROLLBACK");
    } finally {
      await pg.end();
    }

    const committed = await aOwner.client.rpc("issue_invoice", {
      _reservation_id: stayIds[3],
      _idempotency_key: `invseq-ok-${RUN_ID}`,
    });
    expect(committed.error).toBeNull();
    expect(committed.data[0].out_invoice_number).toBe("TAX-000004");
  });

  it("serializes concurrent rule edit vs issue_invoice so header always equals lines, and rejects corrupted line sums", async () => {
    const rm = await freshRoom(propA1Id, rtA1LowId);
    const stay = await createCheckedOutStay(
      aFd1.client,
      propA1Id,
      guestA1Id,
      [{ room_id: rm, adults: 2, children: 0 }],
      "rule-race",
      2
    );

    const [issRes] = await Promise.all([
      aFd1.client.rpc("issue_invoice", {
        _reservation_id: stay.id,
        _idempotency_key: `rule-race-inv-${RUN_ID}`,
      }),
      aPm1.client.from("property_tax_rules").update({ tax_rate_bps: 1500 }).eq("id", ruleA1LowId),
    ]);
    expect(issRes.error).toBeNull();
    const { data: invData } = await aOwner.client.rpc("get_invoice", {
      _invoice_id: issRes.data[0].out_invoice_id,
    });
    const lines = invData[0].out_lines as Array<{
      amount_before_tax_paise: number;
      tax_amount_paise: number;
      line_total_paise: number;
    }>;
    const sumSub = lines.reduce((a, l) => a + Number(l.amount_before_tax_paise), 0);
    const sumTax = lines.reduce((a, l) => a + Number(l.tax_amount_paise), 0);
    const sumTot = lines.reduce((a, l) => a + Number(l.line_total_paise), 0);
    expect(sumSub).toBe(Number(invData[0].out_subtotal_before_tax_paise));
    expect(sumTax).toBe(Number(invData[0].out_tax_total_paise));
    expect(sumTot).toBe(Number(invData[0].out_grand_total_paise));

    // Restore rate back to 1200 bps
    await aPm1.client.from("property_tax_rules").update({ tax_rate_bps: 1200 }).eq("id", ruleA1LowId);

    // Transactional fault-injection proving the post-insert sum-of-lines assertion rejects mismatch
    const rm2 = await freshRoom(propA1Id, rtA1LowId);
    const stay2 = await createCheckedOutStay(
      aFd1.client,
      propA1Id,
      guestA1Id,
      [{ room_id: rm2, adults: 1, children: 0 }],
      "sum-assert",
      1
    );
    const pg = new PgClient({ connectionString: SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
    await pg.connect();
    try {
      await pg.query("BEGIN");
      await pg.query(`
        CREATE OR REPLACE FUNCTION public.test_corrupt_line_sum() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.tax_amount_paise = 24000 THEN
            NEW.tax_amount_paise := 24001;
            NEW.tax_component_1_paise := 12001;
            NEW.line_total_paise := NEW.amount_before_tax_paise + NEW.tax_amount_paise;
          END IF;
          RETURN NEW;
        END; $$;
        CREATE TRIGGER trg_test_corrupt BEFORE INSERT ON public.invoice_lines
          FOR EACH ROW EXECUTE FUNCTION public.test_corrupt_line_sum();
      `);
      await pg.query(
        `SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)`,
        [aFd1.id]
      );
      await expect(
        pg.query(`SELECT public.issue_invoice($1::uuid, $2::text)`, [stay2.id, `corrupt-inv-${RUN_ID}`])
      ).rejects.toThrow(/Invoice line totals .* do not match header totals/);
      await pg.query("ROLLBACK");
    } finally {
      await pg.end();
    }
  });

  it("logs ORIGINAL then DUPLICATE prints, links post-issue payments live, and keeps audit logs secret-free", async () => {
    const p1 = await aFd1.client.rpc("record_invoice_print", { _invoice_id: baseInvoiceId });
    expect(p1.error).toBeNull();
    expect(p1.data[0].out_print_count).toBe(1);
    expect(p1.data[0].out_label).toBe("ORIGINAL");

    const [p2, p3] = await Promise.all([
      aFd1.client.rpc("record_invoice_print", { _invoice_id: baseInvoiceId }),
      aFd2.client.rpc("record_invoice_print", { _invoice_id: baseInvoiceId }),
    ]);
    expect(p2.error).toBeNull();
    expect(p3.error).toBeNull();
    expect([p2.data[0].out_print_count, p3.data[0].out_print_count].sort()).toEqual([2, 3]);
    expect(p2.data[0].out_label).toBe("DUPLICATE");
    expect(p3.data[0].out_label).toBe("DUPLICATE");

    // Wrong-reservation invoice link refused (23503)
    const wrongLink = await aFd1.client.rpc("record_payment", {
      _reservation_id: baseResId,
      _entry_kind: "settlement",
      _payment_method: "cash",
      _amount_paise: 10000,
      _idempotency_key: `bad-inv-link-${RUN_ID}`,
      _invoice_id: propBInvoiceId,
    });
    expect(wrongLink.error?.code).toBe("23503");

    // Record settlement linked to baseInvoiceId AFTER issue
    const { data: beforeInv } = await aAcc1.client.rpc("get_invoice", { _invoice_id: baseInvoiceId });
    const postPay = await aFd1.client.rpc("record_payment", {
      _reservation_id: baseResId,
      _entry_kind: "settlement",
      _payment_method: "cash",
      _amount_paise: 200000,
      _idempotency_key: `post-inv-pay-${RUN_ID}`,
      _invoice_id: baseInvoiceId,
    });
    expect(postPay.error).toBeNull();

    const { data: afterInv } = await aAcc1.client.rpc("get_invoice", { _invoice_id: baseInvoiceId });
    // Invoice snapshot untouched
    expect(Number(afterInv[0].out_net_paid_at_issue_paise)).toBe(Number(beforeInv[0].out_net_paid_at_issue_paise));
    expect(Number(afterInv[0].out_balance_due_at_issue_paise)).toBe(Number(beforeInv[0].out_balance_due_at_issue_paise));
    // Live fields updated
    expect(Number(afterInv[0].out_live_payments_after_issue_paise)).toBe(200000);
    expect(Number(afterInv[0].out_live_net_paid_paise)).toBe(Number(beforeInv[0].out_net_paid_at_issue_paise) + 200000);
    expect(Number(afterInv[0].out_live_balance_due_paise)).toBe(Number(beforeInv[0].out_balance_due_at_issue_paise) - 200000);
    expect(afterInv[0].out_print_count).toBe(3);

    // Audit rows exist for all 4 tables and NEVER leak idempotency secrets
    const { data: invAudits } = await admin
      .from("audit_logs")
      .select("entity_type, entity_id, metadata")
      .eq("org_id", orgAId)
      .eq("entity_type", "invoices")
      .eq("entity_id", baseInvoiceId);
    expect(invAudits!.length).toBe(1);
    const metaText = JSON.stringify(invAudits![0].metadata);
    expect(metaText).not.toContain("idempotency_key");
    expect(metaText).not.toContain("idempotency_hash");
    expect(metaText).not.toContain(`base-inv-key-${RUN_ID}`);

    for (const et of ["property_tax_rules", "invoice_lines", "invoice_print_logs"]) {
      const { count } = await admin
        .from("audit_logs")
        .select("id", { count: "exact", head: true })
        .eq("org_id", orgAId)
        .eq("entity_type", et);
      expect(count!).toBeGreaterThanOrEqual(1);
    }
  });
});
