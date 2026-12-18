import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client as PgClient } from "pg";
import { resolveSafeTestDbUrl } from "./mutation-checks.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_DIR = path.resolve(__dirname, "..");

function extractBlock(sql, startMarker, endMarker) {
  const startIdx = sql.indexOf(startMarker);
  if (startIdx === -1) {
    throw new Error(`Start marker not found: ${startMarker}`);
  }
  const endIdx = sql.indexOf(endMarker, startIdx);
  if (endIdx === -1) {
    throw new Error(`End marker not found: ${endMarker}`);
  }
  return sql.slice(startIdx, endIdx + endMarker.length);
}

function runTargeted2c1Test(testNamePattern, testFile = "tests/rls/phase2c1_checkin_checkout.rls.test.ts") {
  const res = spawnSync(
    "npx",
    [
      "vitest",
      "run",
      testFile,
      "--config",
      "vitest.rls.config.mts",
      "-t",
      testNamePattern,
    ],
    {
      cwd: REPO_DIR,
      encoding: "utf8",
      env: process.env,
    }
  );
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function summarizeVitestOutput(out) {
  const lines = out.split(/\r?\n/);
  const kept = lines.filter(
    (l) =>
      l.includes("FAIL") ||
      l.includes("AssertionError") ||
      l.includes("Expected:") ||
      l.includes("Received:") ||
      l.includes("× ") ||
      l.includes("✓ ") ||
      l.includes("Tests ")
  );
  return kept.slice(-18).join("\n");
}

export function assertMutationTestFailed(specName, res) {
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (res.status === 0 || !/\b1 failed\b/.test(combined)) {
    throw new Error(
      `Mutation check did not fail for ${specName} (status=${res.status}): expected a target test failure.`
    );
  }
}

async function runMutationCheck(pg, spec, onlyPrefixes) {
  if (
    onlyPrefixes &&
    onlyPrefixes.length > 0 &&
    !onlyPrefixes.some((p) => spec.name.startsWith(`${p}.`))
  ) {
    return;
  }
  console.log(`\n=== 2c-1 MUTATION CHECK: ${spec.name} ===`);
  try {
    await pg.query(spec.breakSql);
    const res = runTargeted2c1Test(spec.testPattern, spec.testFile);
    assertMutationTestFailed(spec.name, res);
    const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
    console.log(`Target test FAILED as expected (exit ${res.status}):`);
    console.log(summarizeVitestOutput(combined));
  } finally {
    await pg.query(spec.restoreSql);
    const proof = await spec.verifyRestore(pg);
    console.log(`RESTORE PROOF (${spec.name}): ${JSON.stringify(proof)}`);
  }
}

async function main() {
  const { dbUrl, projectHost } = resolveSafeTestDbUrl();
  console.log(`Verified hms-test target host: ${projectHost}`);

  const migrationSql = fs.readFileSync(
    path.join(REPO_DIR, "supabase/migrations/0006_phase2c1_checkin_checkout.sql"),
    "utf8"
  );

  const ORIG_GUARD_ROOMS_UPDATE = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.guard_rooms_update()",
    "END;\n$$;"
  );
  const ORIG_GUARD_STAY_GUESTS = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.guard_stay_guests_write()",
    "END;\n$$;"
  );
  const ORIG_CHECK_IN = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.check_in_reservation(",
    "END;\n$$;"
  );
  const ORIG_UPDATE_STAY_GUESTS = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.update_stay_guests(",
    "END;\n$$;"
  );
  const ORIG_CHECK_OUT = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.check_out_reservation(",
    "END;\n$$;"
  );
  const ORIG_LIST_AVAIL = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.list_available_rooms(",
    "END;\n$$;"
  );
  const ORIG_CREATE_RES = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.create_reservation(",
    "END;\n$$;"
  );
  const ORIG_TRG_AUDIT_STAY_GUESTS = extractBlock(
    migrationSql,
    "CREATE TRIGGER trg_audit_stay_guests",
    "FOR EACH ROW EXECUTE FUNCTION public.audit_stay_guest_changes();"
  );
  const ORIG_POLICY_STAY_GUESTS_SELECT = extractBlock(
    migrationSql,
    "CREATE POLICY stay_guests_select ON public.stay_guests",
    ");"
  );

  const onlyPrefix = process.argv.slice(2);
  const pg = new PgClient({ connectionString: dbUrl });
  await pg.connect();

  try {
    // 1. Remove hms.allow_checkout_dirty flag inside check_out_reservation
    const brokenCheckout = ORIG_CHECK_OUT.replace(
      "PERFORM set_config('hms.allow_checkout_dirty', 'on', true);",
      "-- mutated: removed checkout dirty handoff flag"
    );
    if (brokenCheckout === ORIG_CHECK_OUT) {
      throw new Error("Failed to mutate ORIG_CHECK_OUT");
    }
    await runMutationCheck(
      pg,
      {
        name: "1. check_out_reservation allow_checkout_dirty flag",
        testPattern:
          "marks rooms dirty on checkout from any cleaning status and enforces early-checkout allocation policy",
        breakSql: brokenCheckout,
        restoreSql: ORIG_CHECK_OUT,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.check_out_reservation(uuid,text)'::regprocedure) LIKE '%allow_checkout_dirty%' AS has_checkout_dirty_flag"
          );
          if (!r.rows[0].has_checkout_dirty_flag) {
            throw new Error("Restore failed for check_out_reservation");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    // 2. Remove overdue checked_in block inside create_reservation
    const brokenOverdueCreate = ORIG_CREATE_RES.replace(
      /-- Block booking if an overdue checked_in stay still holds this room[\s\S]*?IF FOUND THEN[\s\S]*?END IF;\s*END IF;/,
      "-- mutated: removed overdue checked_in stay block"
    );
    if (brokenOverdueCreate === ORIG_CREATE_RES) {
      throw new Error("Failed to mutate ORIG_CREATE_RES (overdue block)");
    }
    await runMutationCheck(
      pg,
      {
        name: "2. create_reservation overdue stay block",
        testPattern:
          "blocks walk-in and availability when an overdue stay is checked in, and allows same-day turnover after due_out",
        breakSql: brokenOverdueCreate,
        restoreSql: ORIG_CREATE_RES,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.create_reservation(uuid,uuid,text,timestamptz,integer,jsonb,text,text,text)'::regprocedure) LIKE '%r.due_out_at < now()%' AS has_overdue_guard"
          );
          if (!r.rows[0].has_overdue_guard) {
            throw new Error("Restore failed for create_reservation (overdue guard)");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    // 3. Remove due_out_at < now() condition so non-overdue checked-in stays falsely block same-day turnover
    const brokenSameDayAvail = ORIG_LIST_AVAIL.replace(
      "AND res.due_out_at < now()",
      "-- mutated: dropped due_out_at < now()"
    );
    const brokenSameDayCreate = ORIG_CREATE_RES.replace(
      "AND r.due_out_at < now()",
      "-- mutated: dropped r.due_out_at < now()"
    );
    if (
      brokenSameDayAvail === ORIG_LIST_AVAIL ||
      brokenSameDayCreate === ORIG_CREATE_RES
    ) {
      throw new Error("Failed to mutate list_available_rooms/create_reservation for same-day turnover");
    }
    await runMutationCheck(
      pg,
      {
        name: "3. due_out_at < now() allows same-day turnover",
        testPattern:
          "blocks walk-in and availability when an overdue stay is checked in, and allows same-day turnover after due_out",
        breakSql: `${brokenSameDayAvail}\n${brokenSameDayCreate}`,
        restoreSql: `${ORIG_LIST_AVAIL}\n${ORIG_CREATE_RES}`,
        verifyRestore: async (client) => {
          const r = await client.query(`
            SELECT
              pg_get_functiondef('public.list_available_rooms(uuid,timestamptz,integer)'::regprocedure) LIKE '%res.due_out_at < now()%' AS avail_ok,
              pg_get_functiondef('public.create_reservation(uuid,uuid,text,timestamptz,integer,jsonb,text,text,text)'::regprocedure) LIKE '%r.due_out_at < now()%' AS create_ok
          `);
          if (!r.rows[0].avail_ok || !r.rows[0].create_ok) {
            throw new Error("Restore failed for same-day turnover rule");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    // 4. Swap trg_audit_stay_guests to generic audit_table_changes()
    await runMutationCheck(
      pg,
      {
        name: "4. trg_audit_stay_guests redacts id_last4",
        testPattern:
          "handles returning guest identity upsert without leaking id_last4 digits into audit_logs",
        breakSql: `
          DROP TRIGGER trg_audit_stay_guests ON public.stay_guests;
          CREATE TRIGGER trg_audit_stay_guests
            AFTER INSERT OR UPDATE OR DELETE ON public.stay_guests
            FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();
        `,
        restoreSql: `
          DROP TRIGGER IF EXISTS trg_audit_stay_guests ON public.stay_guests;
          ${ORIG_TRG_AUDIT_STAY_GUESTS}
        `,
        verifyRestore: async (client) => {
          const r = await client.query(`
            SELECT p.proname
            FROM pg_trigger t
            JOIN pg_proc p ON p.oid = t.tgfoid
            WHERE t.tgrelid = 'public.stay_guests'::regclass
              AND t.tgname = 'trg_audit_stay_guests'
              AND NOT t.tgisinternal
          `);
          if (r.rows[0]?.proname !== "audit_stay_guest_changes") {
            throw new Error("Restore failed for trg_audit_stay_guests");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    // 5. Broaden stay_guests_select to expose stay_guests to accounting
    await runMutationCheck(
      pg,
      {
        name: "5. stay_guests_select blocks accounting RLS",
        testPattern:
          "enforces stay_guests, reservation direct UPDATE 42501, flag containment, and list_room_occupancy zero-PII isolation",
        breakSql: `
          DROP POLICY stay_guests_select ON public.stay_guests;
          CREATE POLICY stay_guests_select ON public.stay_guests
            FOR SELECT USING (
              public.get_property_access_role(org_id, property_id)
                IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
            );
        `,
        restoreSql: `
          DROP POLICY IF EXISTS stay_guests_select ON public.stay_guests;
          ${ORIG_POLICY_STAY_GUESTS_SELECT}
        `,
        verifyRestore: async (client) => {
          const r = await client.query(`
            SELECT qual
            FROM pg_policies
            WHERE schemaname = 'public'
              AND tablename = 'stay_guests'
              AND policyname = 'stay_guests_select'
          `);
          const qual = r.rows[0]?.qual ?? "";
          if (qual.includes("accounting")) {
            throw new Error("Restore failed for stay_guests_select");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    // 6. (a) Revert COALESCE fix in guard_rooms_update
    const brokenCoalesceRooms = ORIG_GUARD_ROOMS_UPDATE.replace(
      "_allow_checkout_dirty boolean := COALESCE(current_setting('hms.allow_checkout_dirty', true) = 'on', false);",
      "_allow_checkout_dirty boolean := (current_setting('hms.allow_checkout_dirty', true) = 'on');"
    );
    if (brokenCoalesceRooms === ORIG_GUARD_ROOMS_UPDATE) {
      throw new Error("Failed to mutate ORIG_GUARD_ROOMS_UPDATE");
    }
    await runMutationCheck(
      pg,
      {
        name: "6. (a) guard_rooms_update COALESCE fix",
        testFile: "tests/rls/phase2a_inventory.rls.test.ts",
        testPattern:
          "enforces role transition graph, writes 1 log per change, 0 for no-op, and resolves concurrent double-tap to 1 winner",
        breakSql: brokenCoalesceRooms,
        restoreSql: ORIG_GUARD_ROOMS_UPDATE,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.guard_rooms_update()'::regprocedure) LIKE '%COALESCE(current_setting%' AS has_coalesce_fix"
          );
          if (!r.rows[0].has_coalesce_fix) {
            throw new Error("Restore failed for guard_rooms_update COALESCE fix");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    // 7. (b) Remove 12-hour check-in window inside check_in_reservation
    const broken12hWindow = ORIG_CHECK_IN.replace(
      /-- Check 12-hour pre-arrival check-in window[\s\S]*?IF now\(\) < \(_res\.arrival_at - interval '12 hours'\) THEN[\s\S]*?END IF;\s*END IF;/,
      "-- mutated: removed 12h pre-arrival check-in window"
    );
    if (broken12hWindow === ORIG_CHECK_IN) {
      throw new Error("Failed to mutate ORIG_CHECK_IN (12h window)");
    }
    await runMutationCheck(
      pg,
      {
        name: "7. (b) check_in_reservation 12-hour check-in window",
        testPattern:
          "enforces 12h arrival window, physical room readiness, missing ID check, and manager overrides with required reasons",
        breakSql: broken12hWindow,
        restoreSql: ORIG_CHECK_IN,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.check_in_reservation(uuid,text,jsonb,text,text,boolean,boolean,boolean,boolean,text)'::regprocedure) LIKE '%_res.arrival_at - interval ''12 hours''%' AS has_12h_window"
          );
          if (!r.rows[0].has_12h_window) {
            throw new Error("Restore failed for check_in_reservation (12h window)");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    // 8. (c) Remove primary-ID requirement inside check_in_reservation
    const brokenPrimaryIdReq = ORIG_CHECK_IN.replace(
      /IF NOT _has_primary_id THEN[\s\S]*?An override reason is required when primary ID is missing[\s\S]*?END IF;\s*END IF;/,
      "-- mutated: removed primary-ID requirement"
    );
    if (brokenPrimaryIdReq === ORIG_CHECK_IN) {
      throw new Error("Failed to mutate ORIG_CHECK_IN (primary ID check)");
    }
    await runMutationCheck(
      pg,
      {
        name: "8. (c) check_in_reservation primary-ID requirement",
        testPattern:
          "enforces 12h arrival window, physical room readiness, missing ID check, and manager overrides with required reasons",
        breakSql: brokenPrimaryIdReq,
        restoreSql: ORIG_CHECK_IN,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.check_in_reservation(uuid,text,jsonb,text,text,boolean,boolean,boolean,boolean,text)'::regprocedure) LIKE '%IF NOT _has_primary_id THEN%' AS has_primary_id_check"
          );
          if (!r.rows[0].has_primary_id_check) {
            throw new Error("Restore failed for check_in_reservation (primary ID)");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    // 9. (d) Remove freeze of stay_guests after check-out (in both update_stay_guests and guard_stay_guests_write)
    const brokenGuardStayFreeze = ORIG_GUARD_STAY_GUESTS.replace(
      /IF NOT FOUND OR _res_status <> 'checked_in' THEN[\s\S]*?END IF;/,
      "-- mutated: removed stay_guests checked_in freeze in trigger"
    );
    const brokenRpcStayFreeze = ORIG_UPDATE_STAY_GUESTS.replace(
      /IF _res\.status <> 'checked_in' THEN[\s\S]*?END IF;/,
      "-- mutated: removed stay_guests checked_in freeze in RPC"
    );
    if (
      brokenGuardStayFreeze === ORIG_GUARD_STAY_GUESTS ||
      brokenRpcStayFreeze === ORIG_UPDATE_STAY_GUESTS
    ) {
      throw new Error("Failed to mutate stay_guests freeze checks");
    }
    await runMutationCheck(
      pg,
      {
        name: "9. (d) stay_guests freeze after check-out",
        testPattern:
          "preserves omitted id fields, clears explicit JSON null, prevents emptying adults, and freezes after checkout",
        breakSql: `${brokenGuardStayFreeze}\n${brokenRpcStayFreeze}`,
        restoreSql: `${ORIG_GUARD_STAY_GUESTS}\n${ORIG_UPDATE_STAY_GUESTS}`,
        verifyRestore: async (client) => {
          const r = await client.query(`
            SELECT
              pg_get_functiondef('public.guard_stay_guests_write()'::regprocedure) LIKE '%_res_status <> ''checked_in''%' AS trig_frozen,
              pg_get_functiondef('public.update_stay_guests(uuid,jsonb,text)'::regprocedure) LIKE '%_res.status <> ''checked_in''%' AS rpc_frozen
          `);
          if (!r.rows[0].trig_frozen || !r.rows[0].rpc_frozen) {
            throw new Error("Restore failed for stay_guests freeze");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    // 10. (e) Remove active-adult floor in update_stay_guests
    const brokenAdultFloor = ORIG_UPDATE_STAY_GUESTS.replace(
      /IF _adult_count < 1 THEN[\s\S]*?USING ERRCODE = '23514';\s*END IF;/,
      "-- mutated: removed active-adult floor"
    );
    if (brokenAdultFloor === ORIG_UPDATE_STAY_GUESTS) {
      throw new Error("Failed to mutate ORIG_UPDATE_STAY_GUESTS (adult floor)");
    }
    await runMutationCheck(
      pg,
      {
        name: "10. (e) update_stay_guests active-adult floor",
        testPattern:
          "preserves omitted id fields, clears explicit JSON null, prevents emptying adults, and freezes after checkout",
        breakSql: brokenAdultFloor,
        restoreSql: ORIG_UPDATE_STAY_GUESTS,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.update_stay_guests(uuid,jsonb,text)'::regprocedure) LIKE '%IF _adult_count < 1 THEN%' AS has_adult_floor"
          );
          if (!r.rows[0].has_adult_floor) {
            throw new Error("Restore failed for update_stay_guests (adult floor)");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    console.log("\nALL PHASE 2C-1 MUTATION CHECKS FAILED WHEN BROKEN AND RESTORED CLEANLY.");
  } finally {
    await pg.end();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
