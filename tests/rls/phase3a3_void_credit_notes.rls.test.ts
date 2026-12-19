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
const RUN_ID = `p3a3-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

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

describe("Phase 3a-3 Void Invoice, Credit Notes & Replacement Invoices RLS Suite", () => {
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
  let aHk1: { id: string; email: string; client: SupabaseClient };
  let aAcc1: { id: string; email: string; client: SupabaseClient };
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
        room_number: `V${seq.toString().padStart(3, "0")}`,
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
    roomId: string,
    tag: string,
    days = 2
  ): Promise<{ id: string; code: string }> {
    const { data: resData, error: resErr } = await client.rpc("create_reservation", {
      _property_id: propertyId,
      _guest_id: guestId,
      _booking_source: "walk_in",
      _arrival_at: offsetIso(-1),
      _days: days,
      _rooms: [{ room_id: roomId, adults: 2, children: 0 }],
      _idempotency_key: `r3a3-${tag}-${RUN_ID}`,
    });
    expect(resErr).toBeNull();
    const resId = resData[0].out_reservation_id as string;
    const code = resData[0].out_reservation_code as string;

    const { data: rrRows } = await admin
      .from("reservation_rooms")
      .select("id, room_id")
      .eq("reservation_id", resId);

    const assignments = (rrRows ?? []).map((rr) => ({
      reservation_room_id: rr.id,
      room_id: rr.room_id,
      adults: 2,
      children: 0,
      stay_guests: [
        {
          full_name: `Guest ${tag}`,
          guest_kind: "adult",
          is_primary: true,
          id_type: "aadhaar",
          id_last4: "4321",
        },
      ],
    }));

    const { error: ciErr } = await client.rpc("check_in_reservation", {
      _reservation_id: resId,
      _idempotency_key: `ci3a3-${tag}-${RUN_ID}`,
      _room_assignments: assignments,
    });
    expect(ciErr).toBeNull();

    const { error: coErr } = await client.rpc("check_out_reservation", {
      _reservation_id: resId,
      _idempotency_key: `co3a3-${tag}-${RUN_ID}`,
    });
    expect(coErr).toBeNull();

    return { id: resId, code };
  }

  let baseResId: string;
  let baseInvoiceId: string;
  let baseChargeId: string;
  let baseInvoiceGrandTotal: number;
  let propBInvoiceId: string;

  beforeAll(async () => {
    aOwner = await createAuthedUser(admin, "a-owner");
    aAdmin = await createAuthedUser(admin, "a-admin");
    aPm1 = await createAuthedUser(admin, "a-pm1");
    aFd1 = await createAuthedUser(admin, "a-fd1");
    aHk1 = await createAuthedUser(admin, "a-hk1");
    aAcc1 = await createAuthedUser(admin, "a-acc1");
    aInactive = await createAuthedUser(admin, "a-inactive");
    bOwner = await createAuthedUser(admin, "b-owner");

    const { data: orgAData, error: orgAErr } = await aOwner.client.rpc(
      "create_org_with_owner",
      {
        _org_name: `Org A 3a3 ${RUN_ID}`,
        _org_slug: `org-a-3a3-${RUN_ID}`.toLowerCase(),
        _property_name: "Sample Hotel A1",
        _property_code: "A1",
        _timezone: "Asia/Kolkata",
        _currency_code: "INR",
      }
    );
    expect(orgAErr).toBeNull();
    orgAId = orgAData[0].out_org_id;
    propA1Id = orgAData[0].out_property_id;

    await aOwner.client
      .from("hotel_settings")
      .update({
        legal_name: "Sample Hospitality Pvt Ltd",
        gstin: "27ABCDE1234F1Z5",
        invoice_prefix: "INV",
        receipt_prefix: "RCP",
        front_desk_charge_limit_paise: 50000, // ₹500
      })
      .eq("property_id", propA1Id);

    const { data: propA2 } = await aOwner.client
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
    propA2Id = propA2!.id;
    await aOwner.client.from("hotel_settings").insert({
      org_id: orgAId,
      property_id: propA2Id,
      invoice_prefix: "INV",
      receipt_prefix: "RCP",
    });

    const { data: orgBData } = await bOwner.client.rpc("create_org_with_owner", {
      _org_name: `Org B 3a3 ${RUN_ID}`,
      _org_slug: `org-b-3a3-${RUN_ID}`.toLowerCase(),
      _property_name: "Sample Hotel B1",
      _property_code: "B1",
      _timezone: "Asia/Kolkata",
      _currency_code: "INR",
    });
    orgBId = orgBData[0].out_org_id;
    propB1Id = orgBData[0].out_property_id;

    await inviteAndAccept(aOwner.client, orgAId, null, "org_admin", aAdmin, "adm");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "property_manager", aPm1, "pm1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "front_desk", aFd1, "fd1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "housekeeping", aHk1, "hk1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "accounting", aAcc1, "acc1");
    await inviteAndAccept(aOwner.client, orgAId, propA1Id, "front_desk", aInactive, "ina");

    await aOwner.client
      .from("staff_memberships")
      .update({ is_active: false })
      .eq("org_id", orgAId)
      .eq("user_id", aInactive.id);

    // Tax rules on A1, A2, B1
    await aPm1.client.from("property_tax_rules").insert([
      {
        org_id: orgAId,
        property_id: propA1Id,
        name: "Room 12%",
        charge_scope: "room",
        min_tariff_paise: 0,
        max_tariff_paise: null,
        tax_rate_bps: 1200,
        split_mode: "equal_two_part",
        component_1_label: "CGST",
        component_2_label: "SGST",
        is_active: true,
      },
      {
        org_id: orgAId,
        property_id: propA1Id,
        name: "Manual 5%",
        charge_scope: "manual_charges",
        tax_rate_bps: 500,
        split_mode: "single",
        component_1_label: "Tax",
        is_active: true,
      },
    ]);
    await aOwner.client.from("property_tax_rules").insert({
      org_id: orgAId,
      property_id: propA2Id,
      name: "Zero Tax A2",
      charge_scope: "room",
      min_tariff_paise: 0,
      max_tariff_paise: null,
      tax_rate_bps: 0,
      split_mode: "single",
      is_active: true,
    });
    await bOwner.client.from("property_tax_rules").insert({
      org_id: orgBId,
      property_id: propB1Id,
      name: "Org B 10%",
      charge_scope: "room",
      min_tariff_paise: 0,
      max_tariff_paise: null,
      tax_rate_bps: 1000,
      split_mode: "single",
      is_active: true,
    });

    // Room types
    const { data: rtA1 } = await aOwner.client
      .from("room_types")
      .insert({
        org_id: orgAId,
        property_id: propA1Id,
        code: "STD",
        name: "Standard A1",
        base_occupancy: 2,
        max_occupancy: 3,
        max_adults: 2,
        max_children: 1,
        base_rate_paise: 200000,
      })
      .select("id")
      .single();
    rtA1StdId = rtA1!.id;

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
        base_rate_paise: 200000,
      })
      .select("id")
      .single();
    rtB1StdId = rtB1!.id;

    // Guests + identities
    const { data: g1 } = await aFd1.client
      .from("guests")
      .insert({ org_id: orgAId, property_id: propA1Id, full_name: "Guest A1", mobile: "+919876543210" })
      .select("id")
      .single();
    guestA1Id = g1!.id;
    await aFd1.client.from("guest_identities").insert({
      org_id: orgAId, property_id: propA1Id, guest_id: guestA1Id, id_type: "aadhaar", id_last4: "4321",
    });

    const { data: g2 } = await aOwner.client
      .from("guests")
      .insert({ org_id: orgAId, property_id: propA2Id, full_name: "Guest A2", mobile: "+919876543211" })
      .select("id")
      .single();
    guestA2Id = g2!.id;
    await aOwner.client.from("guest_identities").insert({
      org_id: orgAId, property_id: propA2Id, guest_id: guestA2Id, id_type: "aadhaar", id_last4: "5678",
    });

    const { data: gb } = await bOwner.client
      .from("guests")
      .insert({ org_id: orgBId, property_id: propB1Id, full_name: "Guest B1", mobile: "+919876543212" })
      .select("id")
      .single();
    guestB1Id = gb!.id;
    await bOwner.client.from("guest_identities").insert({
      org_id: orgBId, property_id: propB1Id, guest_id: guestB1Id, id_type: "aadhaar", id_last4: "9012",
    });

    // Base checked-out stay with ₹300 manual charge + issued invoice
    const rm1 = await freshRoom(propA1Id, rtA1StdId);
    const baseStay = await createCheckedOutStay(aFd1.client, propA1Id, guestA1Id, rm1, "base", 2);
    baseResId = baseStay.id;

    const { data: chg } = await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: baseResId,
      _charge_kind: "damage",
      _description: "Broken saucer",
      _amount_paise: 30000,
      _reason: "Housekeeping check",
      _idempotency_key: `base-chg-3a3-${RUN_ID}`,
    });
    baseChargeId = chg[0].out_charge_id;

    const { data: inv } = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: baseResId,
      _idempotency_key: `base-inv-3a3-${RUN_ID}`,
    });
    baseInvoiceId = inv[0].out_invoice_id;
    baseInvoiceGrandTotal = Number(inv[0].out_grand_total_paise);

    // Org B invoice
    const rmB = await freshRoom(propB1Id, rtB1StdId, bOwner.client);
    const bStay = await createCheckedOutStay(bOwner.client, propB1Id, guestB1Id, rmB, "bbase", 1);
    const { data: bInv } = await bOwner.client.rpc("issue_invoice", {
      _reservation_id: bStay.id,
      _idempotency_key: `bbase-inv-3a3-${RUN_ID}`,
    });
    propBInvoiceId = bInv[0].out_invoice_id;
  });

  it("enforces manager-only voiding and cross-tenant/role isolation on credit_notes", async () => {
    // Anon blocked
    expect((await anon.from("credit_notes").select("id").limit(1)).error?.code).toBe("42501");
    expect((await anon.rpc("void_invoice_and_issue_credit_note", {
      _invoice_id: baseInvoiceId, _reason: "Anon", _idempotency_key: `anon-void-${RUN_ID}`,
    })).error?.code).toBe("42501");

    // front_desk & accounting CANNOT void
    for (const actor of [aFd1, aAcc1, aHk1, aInactive, bOwner]) {
      const res = await actor.client.rpc("void_invoice_and_issue_credit_note", {
        _invoice_id: baseInvoiceId,
        _reason: "Unauthorized void",
        _idempotency_key: `unauth-v-${actor.id.slice(0, 8)}-${RUN_ID}`,
      });
      expect(res.error?.code).toBe("42501");
    }

    // Empty reason refused (22023)
    const emptyRsn = await aPm1.client.rpc("void_invoice_and_issue_credit_note", {
      _invoice_id: baseInvoiceId,
      _reason: "   ",
      _idempotency_key: `empty-rsn-${RUN_ID}`,
    });
    expect(emptyRsn.error?.code).toBe("22023");

    // Secret columns blocked on credit_notes (42501)
    for (const col of ["idempotency_key", "idempotency_hash"]) {
      expect((await aOwner.client.from("credit_notes").select(col).limit(1)).error?.code).toBe("42501");
    }

    // Cross-tenant void refused
    expect((await aOwner.client.rpc("void_invoice_and_issue_credit_note", {
      _invoice_id: propBInvoiceId,
      _reason: "Cross tenant",
      _idempotency_key: `xtenant-v-${RUN_ID}`,
    })).error?.code).toBe("42501");
  });

  it("voids once under Promise.all, preserves old lines byte-identically, prevents double counting, blocks editing voided-invoice charges, and links replacement cleanly", async () => {
    // Snapshot original invoice lines BEFORE voiding
    const { data: beforeLines } = await aOwner.client
      .from("invoice_lines")
      .select("id, description, quantity, unit_amount_paise, amount_before_tax_paise, tax_amount_paise, line_total_paise")
      .eq("invoice_id", baseInvoiceId)
      .order("line_order", { ascending: true });

    const voidKey1 = `void-race-1-${RUN_ID}`;
    const voidKey2 = `void-race-2-${RUN_ID}`;

    // Concurrent void attempts by two managers -> EXACTLY ONE succeeds
    const [v1, v2] = await Promise.all([
      aPm1.client.rpc("void_invoice_and_issue_credit_note", {
        _invoice_id: baseInvoiceId,
        _reason: "Wrong room charge noted",
        _idempotency_key: voidKey1,
      }),
      aOwner.client.rpc("void_invoice_and_issue_credit_note", {
        _invoice_id: baseInvoiceId,
        _reason: "Wrong room charge noted",
        _idempotency_key: voidKey2,
      }),
    ]);

    const ok = [v1, v2].filter((x) => !x.error);
    const fail = [v1, v2].filter((x) => x.error);
    expect(ok.length).toBe(1);
    expect(fail.length).toBe(1);
    expect(fail[0].error?.code).toBe("P0001");

    const cn = ok[0].data[0];
    const winnerKey = v1.error ? voidKey2 : voidKey1;
    const cnId = cn.out_credit_note_id as string;
    expect(cn.out_carried_over_charge_count).toBe(1);
    expect(Number(cn.out_total_paise)).toBe(baseInvoiceGrandTotal);

    // Double void refused (P0001)
    expect((await aAdmin.client.rpc("void_invoice_and_issue_credit_note", {
      _invoice_id: baseInvoiceId,
      _reason: "Try again",
      _idempotency_key: `double-v-${RUN_ID}`,
    })).error?.code).toBe("P0001");

    // Idempotent replay returns same credit note; different reason -> 23505
    const replay = await aOwner.client.rpc("void_invoice_and_issue_credit_note", {
      _invoice_id: baseInvoiceId,
      _reason: "Wrong room charge noted",
      _idempotency_key: winnerKey,
    });
    expect(replay.error).toBeNull();
    expect(replay.data[0].out_was_replay).toBe(true);
    expect(replay.data[0].out_credit_note_id).toBe(cnId);

    const mismatch = await aOwner.client.rpc("void_invoice_and_issue_credit_note", {
      _invoice_id: baseInvoiceId,
      _reason: "Different reason",
      _idempotency_key: winnerKey,
    });
    expect(mismatch.error?.code).toBe("23505");

    // Old invoice lines are BYTE-IDENTICAL after voiding
    const { data: afterLines } = await aOwner.client
      .from("invoice_lines")
      .select("id, description, quantity, unit_amount_paise, amount_before_tax_paise, tax_amount_paise, line_total_paise")
      .eq("invoice_id", baseInvoiceId)
      .order("line_order", { ascending: true });
    expect(afterLines).toEqual(beforeLines);

    // BEFORE replacement exists: get_invoice & get_credit_note return NULL replacement link
    const { data: voidInvBefore } = await aAcc1.client.rpc("get_invoice", { _invoice_id: baseInvoiceId });
    expect(voidInvBefore[0].out_status).toBe("voided");
    expect(voidInvBefore[0].out_credit_note_number).toBe(cn.out_credit_note_number);
    expect(voidInvBefore[0].out_replaced_by_invoice_id).toBeNull();
    expect(voidInvBefore[0].out_replaced_by_invoice_number).toBeNull();

    const { data: cnBefore } = await aAcc1.client.rpc("get_credit_note", { _credit_note_id: cnId });
    expect(cnBefore[0].out_replacement_invoice_id).toBeNull();
    expect(cnBefore[0].out_replacement_invoice_number).toBeNull();

    // Housekeeping, inactive, cross-tenant blocked on credit_notes
    for (const actor of [aHk1, aInactive, bOwner]) {
      expect((await actor.client.from("credit_notes").select("id").eq("id", cnId)).data).toEqual([]);
      expect((await actor.client.rpc("get_credit_note", { _credit_note_id: cnId })).error?.code).toBe("42501");
    }

    // Carry-over DOUBLE COUNTING check: folio manual total MUST stay 30000 (NOT 60000!)
    const { data: folio } = await aAcc1.client.rpc("get_reservation_folio", { _reservation_id: baseResId });
    expect(Number(folio[0].out_manual_charges_total_paise)).toBe(30000);
    const manualRows = folio[0].out_manual_charges as Array<{
      id: string; invoice_id: string | null; invoice_status: string | null; is_active_in_folio: boolean; reason: string;
    }>;
    expect(manualRows.length).toBe(2);
    const origRow = manualRows.find((r) => r.id === baseChargeId)!;
    const carryRow = manualRows.find((r) => r.id !== baseChargeId)!;
    expect(origRow.invoice_id).toBe(baseInvoiceId);
    expect(origRow.invoice_status).toBe("voided");
    expect(origRow.is_active_in_folio).toBe(false);
    expect(carryRow.invoice_id).toBeNull();
    expect(carryRow.is_active_in_folio).toBe(true);
    expect(carryRow.reason).toContain("Carried over from voided invoice");

    // Charge attached to VOIDED invoice CANNOT be voided or edited
    expect((await aPm1.client.rpc("void_folio_charge", { _charge_id: baseChargeId, _reason: "No" })).error?.code).toBe("P0001");
    expect((await aOwner.client.from("folio_charges").update({ amount_paise: 1 }).eq("id", baseChargeId)).error?.code).toBe("42501");

    // Front desk limit is NOT double counted (30000 + 20000 = 50000 <= 50000 -> OK; + 10000 -> 42501!)
    const fdAddOk = await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: baseResId,
      _charge_kind: "other",
      _description: "Extra pillow",
      _amount_paise: 20000,
      _reason: "Within remaining limit",
      _idempotency_key: `fd-nodbl-ok-${RUN_ID}`,
    });
    expect(fdAddOk.error).toBeNull();

    const fdAddOver = await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: baseResId,
      _charge_kind: "other",
      _description: "Too much",
      _amount_paise: 10000,
      _reason: "Over limit",
      _idempotency_key: `fd-nodbl-fail-${RUN_ID}`,
    });
    expect(fdAddOver.error?.code).toBe("42501");

    // Void that extra ₹200 charge so nothing changed, and confirm replacement total == voided total!
    expect((await aPm1.client.rpc("void_folio_charge", {
      _charge_id: fdAddOk.data[0].out_charge_id, _reason: "Remove test extra",
    })).error).toBeNull();

    const { data: repl, error: replErr } = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: baseResId,
      _idempotency_key: `repl-inv-3a3-${RUN_ID}`,
    });
    expect(replErr).toBeNull();
    expect(Number(repl[0].out_grand_total_paise)).toBe(baseInvoiceGrandTotal);

    const replId = repl[0].out_invoice_id as string;
    const replNo = repl[0].out_invoice_number as string;

    const { data: replGet } = await aAcc1.client.rpc("get_invoice", { _invoice_id: replId });
    expect(replGet[0].out_replaces_invoice_id).toBe(baseInvoiceId);

    const { data: voidInvAfter } = await aAcc1.client.rpc("get_invoice", { _invoice_id: baseInvoiceId });
    expect(voidInvAfter[0].out_replaced_by_invoice_id).toBe(replId);
    expect(voidInvAfter[0].out_replaced_by_invoice_number).toBe(replNo);

    const { data: cnAfter } = await aAcc1.client.rpc("get_credit_note", { _credit_note_id: cnId });
    expect(cnAfter[0].out_replacement_invoice_id).toBe(replId);
    expect(cnAfter[0].out_replacement_invoice_number).toBe(replNo);
  });

  it("allows voiding a carried-over charge and adding a fresh one before issuing replacement", async () => {
    const rm = await freshRoom(propA1Id, rtA1StdId);
    const st = await createCheckedOutStay(aFd1.client, propA1Id, guestA1Id, rm, "carryvoid", 1);

    await aFd1.client.rpc("add_folio_charge", {
      _reservation_id: st.id,
      _charge_kind: "damage",
      _description: "Old charge",
      _amount_paise: 10000,
      _reason: "Initial",
      _idempotency_key: `cv-chg-${RUN_ID}`,
    });
    const { data: inv1 } = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: st.id,
      _idempotency_key: `cv-inv1-${RUN_ID}`,
    });
    const { error: vErr } = await aPm1.client.rpc("void_invoice_and_issue_credit_note", {
      _invoice_id: inv1[0].out_invoice_id,
      _reason: "Adjust manual charge",
      _idempotency_key: `cv-void-${RUN_ID}`,
    });
    expect(vErr).toBeNull();

    const { data: folio } = await aPm1.client.rpc("get_reservation_folio", { _reservation_id: st.id });
    const carryCopy = (folio[0].out_manual_charges as Array<{ id: string; invoice_id: string | null }>).find(
      (r) => r.invoice_id === null
    )!;
    expect(carryCopy).toBeTruthy();

    // Void carry-over copy cleanly
    const { error: vcErr } = await aPm1.client.rpc("void_folio_charge", {
      _charge_id: carryCopy.id,
      _reason: "Waived by manager",
    });
    expect(vcErr).toBeNull();

    // Re-add a fresh ₹200 charge and issue replacement
    await aPm1.client.rpc("add_folio_charge", {
      _reservation_id: st.id,
      _charge_kind: "other",
      _description: "New replacement charge",
      _amount_paise: 20000,
      _reason: "Corrected charge",
      _idempotency_key: `cv-new-${RUN_ID}`,
    });
    const { data: inv2, error: i2Err } = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: st.id,
      _idempotency_key: `cv-inv2-${RUN_ID}`,
    });
    expect(i2Err).toBeNull();
    // 1 day room (200000 + 24000 tax) + new manual (20000 + 1000 tax) = 245000
    expect(Number(inv2[0].out_grand_total_paise)).toBe(245000);
  });

  it("issues gapless credit_note_number under Promise.all and after a rolled-back void", async () => {
    // Use isolated propA2 so credit note numbers start at CN-000001
    const invIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const rm = await freshRoom(propA2Id, rtA2StdId, aOwner.client);
      const st = await createCheckedOutStay(aOwner.client, propA2Id, guestA2Id, rm, `cnseq-${i}`, 1);
      const { data: inv } = await aOwner.client.rpc("issue_invoice", {
        _reservation_id: st.id,
        _idempotency_key: `cnseq-inv-${i}-${RUN_ID}`,
      });
      invIds.push(inv[0].out_invoice_id);
    }

    const batch = await Promise.all(
      invIds.slice(0, 3).map((iid, idx) =>
        aOwner.client.rpc("void_invoice_and_issue_credit_note", {
          _invoice_id: iid,
          _reason: `Batch void ${idx}`,
          _idempotency_key: `cnseq-b-${idx}-${RUN_ID}`,
        })
      )
    );
    for (const b of batch) expect(b.error).toBeNull();
    expect(batch.map((b) => b.data[0].out_credit_note_number as string).sort()).toEqual([
      "CN-000001",
      "CN-000002",
      "CN-000003",
    ]);

    // Roll back real void_invoice_and_issue_credit_note call
    const pg = new PgClient({ connectionString: SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
    await pg.connect();
    try {
      await pg.query("BEGIN");
      await pg.query(
        `SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)`,
        [aOwner.id]
      );
      const { rows } = await pg.query(
        `SELECT out_credit_note_number FROM public.void_invoice_and_issue_credit_note($1::uuid, 'Will rollback', $2::text)`,
        [invIds[3], `cnseq-rb-${RUN_ID}`]
      );
      expect(rows[0].out_credit_note_number).toBe("CN-000004");
      await pg.query("ROLLBACK");
    } finally {
      await pg.end();
    }

    const committed = await aOwner.client.rpc("void_invoice_and_issue_credit_note", {
      _invoice_id: invIds[3],
      _reason: "Committed void",
      _idempotency_key: `cnseq-ok-${RUN_ID}`,
    });
    expect(committed.error).toBeNull();
    expect(committed.data[0].out_credit_note_number).toBe("CN-000004");
  });

  it("blocks privileged UPDATE of non-void columns, voided->issued reversal, credit_notes writes, session flag leaks, and audit secrets", async () => {
    // Self-contained stay -> issue -> void so this test works standalone (e.g. under mutation checks)
    const rm = await freshRoom(propA1Id, rtA1StdId);
    const st = await createCheckedOutStay(aFd1.client, propA1Id, guestA1Id, rm, "privcheck", 1);
    const { data: privInv, error: piErr } = await aFd1.client.rpc("issue_invoice", {
      _reservation_id: st.id,
      _idempotency_key: `priv-inv-${RUN_ID}`,
    });
    expect(piErr).toBeNull();
    const privInvId = privInv[0].out_invoice_id as string;

    const { error: pvErr } = await aPm1.client.rpc("void_invoice_and_issue_credit_note", {
      _invoice_id: privInvId,
      _reason: "Self-contained void test",
      _idempotency_key: `priv-void-${RUN_ID}`,
    });
    expect(pvErr).toBeNull();

    const pg = new PgClient({ connectionString: SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
    await pg.connect();
    try {
      // Even WITH hms.allow_invoice_void = 'on', updating guest_name or replaces_invoice_id fails 42501
      await pg.query("BEGIN");
      await pg.query(`SELECT set_config('hms.allow_invoice_void', 'on', true)`);
      await expect(
        pg.query(`UPDATE public.invoices SET guest_name = 'Evil' WHERE id = $1`, [privInvId])
      ).rejects.toMatchObject({ code: "42501" });
      await pg.query("ROLLBACK");

      await pg.query("BEGIN");
      await pg.query(`SELECT set_config('hms.allow_invoice_void', 'on', true)`);
      await expect(
        pg.query(`UPDATE public.invoices SET replaces_invoice_id = $2 WHERE id = $1`, [
          privInvId,
          baseInvoiceId,
        ])
      ).rejects.toMatchObject({ code: "42501" });
      await pg.query("ROLLBACK");

      // Reversing voided -> issued fails 42501 even with flag on
      await pg.query("BEGIN");
      await pg.query(`SELECT set_config('hms.allow_invoice_void', 'on', true)`);
      await expect(
        pg.query(
          `UPDATE public.invoices SET status = 'issued', voided_at = NULL, voided_by = NULL, void_reason = NULL, credit_note_id = NULL WHERE id = $1`,
          [privInvId]
        )
      ).rejects.toMatchObject({ code: "42501" });
      await pg.query("ROLLBACK");

      // credit_notes immutable even by privileged connection
      await expect(
        pg.query(`UPDATE public.credit_notes SET reason = 'Tamper' WHERE original_invoice_id = $1`, [privInvId])
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        pg.query(`DELETE FROM public.credit_notes WHERE original_invoice_id = $1`, [privInvId])
      ).rejects.toMatchObject({ code: "42501" });

      // Failed void does NOT leave hms.allow_invoice_void = 'on' in the same session
      await pg.query(
        `SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, false)`,
        [aOwner.id]
      );
      await expect(
        pg.query(`SELECT public.void_invoice_and_issue_credit_note($1::uuid, 'Fail again', $2::text)`, [
          privInvId,
          `flag-leak-${RUN_ID}`,
        ])
      ).rejects.toMatchObject({ code: "P0001" });
      const { rows: flagRows } = await pg.query(
        `SELECT current_setting('hms.allow_invoice_void', true) AS flag_val`
      );
      expect(flagRows[0].flag_val).not.toBe("on");
    } finally {
      await pg.end();
    }

    // Authenticated client cannot UPDATE/DELETE credit_notes or invoices directly (42501)
    expect((await aOwner.client.from("credit_notes").delete().eq("original_invoice_id", privInvId)).error?.code).toBe("42501");
    expect((await aOwner.client.from("invoices").update({ status: "issued" }).eq("id", privInvId)).error?.code).toBe("42501");

    // Audit rows for credit_notes and invoices.voided contain ZERO idempotency secrets
    const { data: cnAudits } = await admin
      .from("audit_logs")
      .select("entity_type, action, metadata")
      .eq("org_id", orgAId)
      .eq("entity_type", "credit_notes");
    expect(cnAudits!.length).toBeGreaterThanOrEqual(1);
    for (const row of cnAudits!) {
      const txt = JSON.stringify(row.metadata);
      expect(txt).not.toContain("idempotency_key");
      expect(txt).not.toContain("idempotency_hash");
    }

    const { data: invVoidAudits } = await admin
      .from("audit_logs")
      .select("entity_type, action, metadata")
      .eq("org_id", orgAId)
      .eq("entity_type", "invoices")
      .eq("action", "invoices.voided")
      .eq("entity_id", privInvId);
    expect(invVoidAudits!.length).toBe(1);
    const vTxt = JSON.stringify(invVoidAudits![0].metadata);
    expect(vTxt).not.toContain("idempotency_key");
    expect(vTxt).not.toContain("idempotency_hash");
  });
});
