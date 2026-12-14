import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client as PgClient } from "pg";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_DIR = path.resolve(__dirname, "..");

export function parseEnvFile(filePath) {
  const out = {};
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function extractSupabaseProjectRefFromApiUrl(rawUrl, label) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Refusing to run: ${label} is not a valid URL.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!host.endsWith(".supabase.co")) {
    throw new Error(
      `Refusing to run: ${label} host (${host}) is not a *.supabase.co project host.`
    );
  }
  const ref = host.slice(0, -".supabase.co".length);
  if (!ref || ref.includes(".")) {
    throw new Error(
      `Refusing to run: could not extract a clean project ref from ${label}.`
    );
  }
  return { host, ref };
}

function extractSupabaseProjectRefFromDbUrl(rawDbUrl) {
  let parsed;
  try {
    parsed = new URL(rawDbUrl);
  } catch {
    throw new Error("Refusing to run: SUPABASE_DB_URL in .env.test.local is invalid.");
  }

  const host = parsed.hostname.toLowerCase();
  // Direct Supabase connection: db.<ref>.supabase.co
  if (host.startsWith("db.") && host.endsWith(".supabase.co")) {
    return host.slice("db.".length, -".supabase.co".length);
  }

  // Supabase Session / Transaction pooler: postgres.<ref>@*.pooler.supabase.com
  if (host.endsWith(".pooler.supabase.com")) {
    const user = decodeURIComponent(parsed.username);
    const dotIdx = user.indexOf(".");
    if (dotIdx !== -1) {
      const ref = user.slice(dotIdx + 1);
      if (ref) return ref.toLowerCase();
    }
  }

  throw new Error(
    `Refusing to run: could not verify Supabase project ref in SUPABASE_DB_URL host (${host}).`
  );
}

/**
 * Safety guard: refuses to run unless SUPABASE_DB_URL is loaded strictly from .env.test.local,
 * its Supabase project matches NEXT_PUBLIC_SUPABASE_URL in .env.test.local, and it is distinct from .env.local.
 * @param {{ repoDir?: string; processEnv?: Record<string, string | undefined> }} [opts]
 */
export function resolveSafeTestDbUrl({
  repoDir = REPO_DIR,
  processEnv = /** @type {Record<string, string | undefined>} */ (process.env),
} = {}) {
  const envTestPath = path.join(repoDir, ".env.test.local");
  const envLocalPath = path.join(repoDir, ".env.local");

  if (!fs.existsSync(envTestPath)) {
    throw new Error("Refusing to run: .env.test.local not found.");
  }

  const envTest = parseEnvFile(envTestPath);
  const testDbUrl = envTest.SUPABASE_DB_URL;
  const testApiUrl = envTest.NEXT_PUBLIC_SUPABASE_URL;

  if (!testDbUrl) {
    throw new Error("Refusing to run: SUPABASE_DB_URL is missing in .env.test.local.");
  }
  if (!testApiUrl) {
    throw new Error(
      "Refusing to run: NEXT_PUBLIC_SUPABASE_URL is missing in .env.test.local."
    );
  }

  if (
    processEnv.SUPABASE_DB_URL &&
    processEnv.SUPABASE_DB_URL !== testDbUrl
  ) {
    throw new Error(
      "Refusing to run: environment SUPABASE_DB_URL does not match .env.test.local."
    );
  }

  const testApi = extractSupabaseProjectRefFromApiUrl(
    testApiUrl,
    ".env.test.local NEXT_PUBLIC_SUPABASE_URL"
  );
  const dbRef = extractSupabaseProjectRefFromDbUrl(testDbUrl);

  if (dbRef !== testApi.ref) {
    throw new Error(
      `Refusing to run: SUPABASE_DB_URL project (${dbRef}) does not match NEXT_PUBLIC_SUPABASE_URL project (${testApi.ref}) in .env.test.local.`
    );
  }

  if (fs.existsSync(envLocalPath)) {
    const envLocal = parseEnvFile(envLocalPath);
    if (envLocal.NEXT_PUBLIC_SUPABASE_URL) {
      const devApi = extractSupabaseProjectRefFromApiUrl(
        envLocal.NEXT_PUBLIC_SUPABASE_URL,
        ".env.local NEXT_PUBLIC_SUPABASE_URL"
      );
      if (devApi.ref === dbRef || devApi.host === testApi.host) {
        throw new Error(
          `Refusing to run against hms-dev (${devApi.host})!`
        );
      }
    }
  }

  return { dbUrl: testDbUrl, projectHost: testApi.host, projectRef: dbRef };
}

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

function runTargetedTest(testNamePattern) {
  const res = spawnSync(
    "npx",
    [
      "vitest",
      "run",
      "tests/rls/phase2b1_reservations.rls.test.ts",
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
      l.includes("Expected") ||
      l.includes("× ") ||
      l.includes("✓ ") ||
      l.includes("Tests ")
  );
  return kept.slice(-18).join("\n");
}

async function runMutationCheck(pg, spec, onlyPrefix) {
  if (onlyPrefix && !spec.name.startsWith(`${onlyPrefix}.`)) {
    return;
  }
  console.log(`\n=== MUTATION CHECK: ${spec.name} ===`);
  try {
    await pg.query(spec.breakSql);
    const res = runTargetedTest(spec.testPattern);
    if (res.status === 0) {
      throw new Error(
        `MUTATION CHECK FAILED TO CATCH BUG for ${spec.name}: test unexpectedly passed!`
      );
    }
    console.log(`Target test FAILED as expected (exit ${res.status}):`);
    console.log(summarizeVitestOutput(res.stdout + "\n" + res.stderr));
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
    path.join(REPO_DIR, "supabase/migrations/0005_phase2b1_reservations.sql"),
    "utf8"
  );

  const ORIG_GUARD_RES_INSERT = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.guard_reservations_insert()",
    "END;\n$$;"
  );
  const ORIG_CREATE_RES = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.create_reservation(",
    "END;\n$$;"
  );
  const ORIG_MARK_NO_SHOW = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.mark_reservation_no_show(",
    "END;\n$$;"
  );
  const ORIG_LIST_AVAIL = extractBlock(
    migrationSql,
    "CREATE OR REPLACE FUNCTION public.list_available_rooms(",
    "END;\n$$;"
  );
  const ORIG_TRG_AUDIT_GUEST_ID = extractBlock(
    migrationSql,
    "CREATE TRIGGER trg_audit_guest_identities",
    "FOR EACH ROW EXECUTE FUNCTION public.audit_guest_identity_changes();"
  );
  const ORIG_TRG_AUDIT_RES = extractBlock(
    migrationSql,
    "CREATE TRIGGER trg_audit_reservations",
    "FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();"
  );
  const ORIG_POLICY_GUEST_ID_SELECT = extractBlock(
    migrationSql,
    "CREATE POLICY guest_identities_select ON public.guest_identities",
    ");"
  );

  const onlyPrefix = process.argv[2];
  const pg = new PgClient({ connectionString: dbUrl });
  await pg.connect();

  try {
    const brokenGuard = ORIG_GUARD_RES_INSERT.replace(
      /IF NEW\.departure_at IS DISTINCT FROM[\s\S]*?USING ERRCODE = '23514';\s*END IF;/,
      "-- mutated: removed 24h departure check"
    );
    if (brokenGuard === ORIG_GUARD_RES_INSERT) {
      throw new Error("Failed to mutate ORIG_GUARD_RES_INSERT");
    }
    await runMutationCheck(
      pg,
      {
        name: "1. guard_reservations_insert 24h departure check",
        testPattern:
          "computes departure_at = arrival_at \\+ days \\* 24 hours regardless of DST timezone",
        breakSql: brokenGuard,
        restoreSql: ORIG_GUARD_RES_INSERT,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.guard_reservations_insert()'::regprocedure) LIKE '%IS DISTINCT FROM (NEW.arrival_at + (NEW.days * interval ''24 hours''))%' AS has_24h_guard"
          );
          if (!r.rows[0].has_24h_guard) {
            throw new Error("Restore failed for guard_reservations_insert");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    const brokenCreate = ORIG_CREATE_RES.replace(
      /IF _arrival_at > now\(\) \+ interval '366 days' THEN[\s\S]*?END IF;/,
      "-- mutated: removed 366d upper bound check"
    );
    if (brokenCreate === ORIG_CREATE_RES) {
      throw new Error("Failed to mutate ORIG_CREATE_RES");
    }
    await runMutationCheck(
      pg,
      {
        name: "2. create_reservation 366-day max arrival guard",
        testPattern: "rejects 400 days ahead \\(22023\\)",
        breakSql: brokenCreate,
        restoreSql: `
          ${ORIG_CREATE_RES}
          REVOKE ALL ON FUNCTION public.create_reservation(uuid, uuid, text, timestamptz, integer, jsonb, text, text, text) FROM PUBLIC, anon;
          GRANT EXECUTE ON FUNCTION public.create_reservation(uuid, uuid, text, timestamptz, integer, jsonb, text, text, text) TO authenticated;
        `,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.create_reservation(uuid, uuid, text, timestamptz, integer, jsonb, text, text, text)'::regprocedure) LIKE '%366 days%' AS has_366d_guard"
          );
          if (!r.rows[0].has_366d_guard) {
            throw new Error("Restore failed for create_reservation");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    const brokenListAvail = ORIG_LIST_AVAIL.replace(
      /AND NOT EXISTS \([\s\S]*?\)\s*ORDER BY rm\.room_number;/,
      "ORDER BY rm.room_number;"
    );
    if (brokenListAvail === ORIG_LIST_AVAIL) {
      throw new Error("Failed to mutate ORIG_LIST_AVAIL");
    }
    await runMutationCheck(
      pg,
      {
        name: "3. list_available_rooms active allocation exclusion",
        testPattern: "agrees between list_available_rooms and create_reservation",
        breakSql: brokenListAvail,
        restoreSql: `
          ${ORIG_LIST_AVAIL}
          REVOKE ALL ON FUNCTION public.list_available_rooms(uuid, timestamptz, integer) FROM PUBLIC, anon;
          GRANT EXECUTE ON FUNCTION public.list_available_rooms(uuid, timestamptz, integer) TO authenticated;
        `,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.list_available_rooms(uuid, timestamptz, integer)'::regprocedure) LIKE '%room_allocations%' AS has_alloc_filter"
          );
          if (!r.rows[0].has_alloc_filter) {
            throw new Error("Restore failed for list_available_rooms");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    const brokenNoShow = ORIG_MARK_NO_SHOW.replace(
      /IF now\(\) < _res\.arrival_at THEN[\s\S]*?END IF;/,
      "-- mutated: removed before-arrival guard"
    );
    if (brokenNoShow === ORIG_MARK_NO_SHOW) {
      throw new Error("Failed to mutate ORIG_MARK_NO_SHOW");
    }
    await runMutationCheck(
      pg,
      {
        name: "4. mark_reservation_no_show before-arrival check",
        testPattern: "blocks mark_reservation_no_show before arrival_at",
        breakSql: brokenNoShow,
        restoreSql: `
          ${ORIG_MARK_NO_SHOW}
          REVOKE ALL ON FUNCTION public.mark_reservation_no_show(uuid, text) FROM PUBLIC, anon;
          GRANT EXECUTE ON FUNCTION public.mark_reservation_no_show(uuid, text) TO authenticated;
        `,
        verifyRestore: async (client) => {
          const r = await client.query(
            "SELECT pg_get_functiondef('public.mark_reservation_no_show(uuid, text)'::regprocedure) LIKE '%now() < _res.arrival_at%' AS has_arrival_guard"
          );
          if (!r.rows[0].has_arrival_guard) {
            throw new Error("Restore failed for mark_reservation_no_show");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    await runMutationCheck(
      pg,
      {
        name: "5. trg_audit_guest_identities id_last4 privacy trigger",
        testPattern: "NEVER puts id_last4 into audit metadata JSON",
        breakSql: `
          DROP TRIGGER trg_audit_guest_identities ON public.guest_identities;
          CREATE TRIGGER trg_audit_guest_identities
            AFTER INSERT OR UPDATE OR DELETE ON public.guest_identities
            FOR EACH ROW EXECUTE FUNCTION public.audit_table_changes();
        `,
        restoreSql: `
          DROP TRIGGER IF EXISTS trg_audit_guest_identities ON public.guest_identities;
          ${ORIG_TRG_AUDIT_GUEST_ID}
        `,
        verifyRestore: async (client) => {
          const r = await client.query(
            `SELECT p.proname
             FROM pg_trigger t
             JOIN pg_proc p ON p.oid = t.tgfoid
             WHERE t.tgrelid = 'public.guest_identities'::regclass
               AND t.tgname = 'trg_audit_guest_identities'
               AND NOT t.tgisinternal`
          );
          if (r.rows[0]?.proname !== "audit_guest_identity_changes") {
            throw new Error("Restore failed for trg_audit_guest_identities");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    await runMutationCheck(
      pg,
      {
        name: "6. trg_audit_reservations audit trigger",
        testPattern: "writes accurate audit_logs for guests, reservations",
        breakSql: "DROP TRIGGER trg_audit_reservations ON public.reservations;",
        restoreSql: `
          DROP TRIGGER IF EXISTS trg_audit_reservations ON public.reservations;
          ${ORIG_TRG_AUDIT_RES}
        `,
        verifyRestore: async (client) => {
          const r = await client.query(
            `SELECT t.tgname, p.proname
             FROM pg_trigger t
             JOIN pg_proc p ON p.oid = t.tgfoid
             WHERE t.tgrelid = 'public.reservations'::regclass
               AND t.tgname = 'trg_audit_reservations'
               AND NOT t.tgisinternal`
          );
          if (r.rows.length !== 1) {
            throw new Error("Restore failed for trg_audit_reservations");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    await runMutationCheck(
      pg,
      {
        name: "7. guest_identities_select blocks accounting RLS",
        testPattern: "gives accounting zero access to guest_identities",
        breakSql: `
          DROP POLICY guest_identities_select ON public.guest_identities;
          CREATE POLICY guest_identities_select ON public.guest_identities
            FOR SELECT USING (
              public.get_property_access_role(org_id, property_id)
                IN ('owner', 'org_admin', 'property_manager', 'front_desk', 'accounting')
            );
        `,
        restoreSql: `
          DROP POLICY IF EXISTS guest_identities_select ON public.guest_identities;
          ${ORIG_POLICY_GUEST_ID_SELECT}
        `,
        verifyRestore: async (client) => {
          const r = await client.query(
            `SELECT qual
             FROM pg_policies
             WHERE schemaname = 'public'
               AND tablename = 'guest_identities'
               AND policyname = 'guest_identities_select'`
          );
          const qual = r.rows[0]?.qual ?? "";
          if (qual.includes("accounting")) {
            throw new Error("Restore failed for guest_identities_select");
          }
          return r.rows[0];
        },
      },
      onlyPrefix
    );

    console.log("\nALL MUTATION CHECKS FAILED WHEN BROKEN AND RESTORED CLEANLY.");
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
