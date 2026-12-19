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
  if (startIdx === -1) throw new Error(`Start marker not found: ${startMarker}`);
  const endIdx = sql.indexOf(endMarker, startIdx);
  if (endIdx === -1) throw new Error(`End marker not found: ${endMarker}`);
  return sql.slice(startIdx, endIdx + endMarker.length);
}

function runTargeted3a1Test(testNamePattern) {
  const res = spawnSync(
    "npx",
    [
      "vitest",
      "run",
      "tests/rls/phase3a1_payments_folio.rls.test.ts",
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

function assertMutationTestFailed(specName, res) {
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (res.status === 0 || !/\b1 failed\b/.test(combined)) {
    throw new Error(
      `Mutation check did not fail for ${specName} (status=${res.status}): expected a target test failure.`
    );
  }
}

async function runMutationCheck(pg, spec) {
  console.log(`\n=== 3a-1 MUTATION CHECK: ${spec.name} ===`);
  try {
    await pg.query(spec.breakSql);
    const res = runTargeted3a1Test(spec.testPattern);
    assertMutationTestFailed(spec.name, res);
    const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
    console.log(`Target test FAILED as expected (exit ${res.status}):`);
    console.log(summarizeVitestOutput(combined));
  } finally {
    await pg.query(spec.restoreSql);
    const proof = await pg.query(spec.verifySql);
    console.log(`RESTORE PROOF (${spec.name}):`, JSON.stringify(proof.rows));
  }
}

async function main() {
  const { dbUrl, projectHost } = resolveSafeTestDbUrl({ repoDir: REPO_DIR });
  console.log(`Running Phase 3a-1 mutation checks strictly against ${projectHost}`);

  const migSql = fs.readFileSync(
    path.join(REPO_DIR, "supabase/migrations/0007_phase3a1_payments_folio.sql"),
    "utf8"
  );

  const auditPayFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.audit_payment_changes()",
    "$$;"
  );
  const addFolioFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.add_folio_charge(",
    "$$;"
  );
  const recordPayFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.record_payment(",
    "$$;"
  );
  const getFolioFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.get_reservation_folio(",
    "$$;"
  );

  const brokenAuditPayFn = auditPayFn.replace(
    "to_jsonb(NEW) - 'idempotency_key' - 'idempotency_hash'",
    "to_jsonb(NEW)"
  );
  const brokenAddFolioCumulative = addFolioFn.replace(
    "IF (_existing_active_sum + _amount_paise::bigint) > _fd_limit::bigint THEN",
    "IF _amount_paise::bigint > _fd_limit::bigint THEN"
  );
  const brokenAddFolioHash = addFolioFn.replace(
    "IF _existing_fc.idempotency_hash <> _payload_hash THEN",
    "IF false THEN"
  );
  const brokenRecordPayRefund = recordPayFn.replace(
    "IF _amount_paise::bigint > _net_paid THEN",
    "IF false THEN"
  );
  const brokenGetFolioWaived = getFolioFn.replace(
    "_charges_waived := _res.status IN ('cancelled', 'no_show');",
    "_charges_waived := false;"
  );

  const specs = [
    {
      name: "1. Drop trg_payments_immutable",
      breakSql: "DROP TRIGGER trg_payments_immutable ON public.payments;",
      restoreSql:
        "CREATE TRIGGER trg_payments_immutable BEFORE UPDATE OR DELETE ON public.payments FOR EACH ROW EXECUTE FUNCTION public.prevent_payments_mutation();",
      verifySql:
        "SELECT tgname FROM pg_trigger WHERE tgname = 'trg_payments_immutable' AND tgrelid = 'public.payments'::regclass;",
      testPattern: "blocks direct INSERT/UPDATE/DELETE",
    },
    {
      name: "2. Grant SELECT (idempotency_key) on payments",
      breakSql: "GRANT SELECT (idempotency_key) ON public.payments TO authenticated;",
      restoreSql: "REVOKE SELECT (idempotency_key) ON public.payments FROM authenticated;",
      verifySql:
        "SELECT column_name FROM information_schema.column_privileges WHERE table_name='payments' AND grantee='authenticated' AND column_name IN ('idempotency_key','idempotency_hash');",
      testPattern: "blocks selecting idempotency_key and idempotency_hash",
    },
    {
      name: "3. Remove cumulative sum in front_desk_charge_limit check",
      breakSql: brokenAddFolioCumulative,
      restoreSql: addFolioFn,
      verifySql:
        "SELECT prosrc LIKE '%_existing_active_sum + _amount_paise%' AS has_cumulative_check FROM pg_proc WHERE proname = 'add_folio_charge';",
      testPattern: "enforces cumulative front_desk_charge_limit_paise",
    },
    {
      name: "4. Remove idempotency_hash mismatch check in add_folio_charge",
      breakSql: brokenAddFolioHash,
      restoreSql: addFolioFn,
      verifySql:
        "SELECT prosrc LIKE '%_existing_fc.idempotency_hash <> _payload_hash%' AS has_hash_check FROM pg_proc WHERE proname = 'add_folio_charge';",
      testPattern: "enforces add_folio_charge idempotency",
    },
    {
      name: "5. Remove over-refund guard in record_payment",
      breakSql: brokenRecordPayRefund,
      restoreSql: recordPayFn,
      verifySql:
        "SELECT prosrc LIKE '%_amount_paise::bigint > _net_paid%' AS has_refund_guard FROM pg_proc WHERE proname = 'record_payment';",
      testPattern: "prevents concurrent over-refunds",
    },
    {
      name: "6. Disable cancelled/no_show zeroing in get_reservation_folio",
      breakSql: brokenGetFolioWaived,
      restoreSql: getFolioFn,
      verifySql:
        "SELECT prosrc LIKE '%_res.status IN (''cancelled'', ''no_show'')%' AS has_waived_check FROM pg_proc WHERE proname = 'get_reservation_folio';",
      testPattern: "returns zero room charges and waived flag",
    },
    {
      name: "7. Stop stripping idempotency secrets in audit_payment_changes",
      breakSql: brokenAuditPayFn,
      restoreSql: auditPayFn,
      verifySql:
        "SELECT prosrc LIKE '%- ''idempotency_key'' - ''idempotency_hash''%' AS strips_secrets FROM pg_proc WHERE proname = 'audit_payment_changes';",
      testPattern: "writes audit_logs for sequences, payments, and folio_charges",
    },
  ];

  // Safety sanity: verify each mutation actually changed the SQL text
  if (brokenAuditPayFn === auditPayFn) throw new Error("brokenAuditPayFn unchanged");
  if (brokenAddFolioCumulative === addFolioFn) throw new Error("brokenAddFolioCumulative unchanged");
  if (brokenAddFolioHash === addFolioFn) throw new Error("brokenAddFolioHash unchanged");
  if (brokenRecordPayRefund === recordPayFn) throw new Error("brokenRecordPayRefund unchanged");
  if (brokenGetFolioWaived === getFolioFn) throw new Error("brokenGetFolioWaived unchanged");

  const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
  await pg.connect();
  try {
    for (const spec of specs) {
      await runMutationCheck(pg, spec);
    }
  } finally {
    await pg.end();
  }
  console.log("\nAll 7 Phase 3a-1 mutation checks FAILED as expected and were RESTORED.");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
