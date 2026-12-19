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

function runTargeted3a3Test(testNamePattern) {
  const res = spawnSync(
    "npx",
    [
      "vitest",
      "run",
      "tests/rls/phase3a3_void_credit_notes.rls.test.ts",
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
  console.log(`\n=== 3a-3 MUTATION CHECK: ${spec.name} ===`);
  try {
    await pg.query(spec.breakSql);
    const res = runTargeted3a3Test(spec.testPattern);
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
  console.log(`Running Phase 3a-3 mutation checks strictly against ${projectHost}`);

  const migSql = fs.readFileSync(
    path.join(REPO_DIR, "supabase/migrations/0009_phase3a3_void_credit_notes.sql"),
    "utf8"
  );

  const sumActiveFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.sum_active_manual_charges_paise(",
    "$$;"
  );
  const voidRpcFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.void_invoice_and_issue_credit_note(",
    "$$;"
  );
  const preventInvFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.prevent_invoices_mutation()",
    "$$;"
  );
  const auditCnFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.audit_credit_note_changes()",
    "$$;"
  );

  const brokenSumDoubleCount = sumActiveFn.replace(
    "AND (fc.invoice_id IS NULL OR inv.status = 'issued')",
    "AND true"
  );
  const brokenVoidAllowFd = voidRpcFn.replace(
    "IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager') THEN",
    "IF _role IS NULL OR _role NOT IN ('owner', 'org_admin', 'property_manager', 'front_desk') THEN"
  );
  const brokenPreventInvReopen = preventInvFn.replace(
    "IF OLD.status <> 'issued' OR NEW.status <> 'voided' THEN",
    "IF false THEN"
  );
  const brokenAuditCnSecrets = auditCnFn.replace(
    "to_jsonb(NEW) - 'idempotency_key' - 'idempotency_hash'",
    "to_jsonb(NEW)"
  );

  if (brokenSumDoubleCount === sumActiveFn) throw new Error("brokenSumDoubleCount unchanged");
  if (brokenVoidAllowFd === voidRpcFn) throw new Error("brokenVoidAllowFd unchanged");
  if (brokenPreventInvReopen === preventInvFn) throw new Error("brokenPreventInvReopen unchanged");
  if (brokenAuditCnSecrets === auditCnFn) throw new Error("brokenAuditCnSecrets unchanged");

  const specs = [
    {
      name: "1. Double-count voided-invoice charges in sum_active_manual_charges_paise",
      breakSql: brokenSumDoubleCount,
      restoreSql: sumActiveFn,
      verifySql:
        "SELECT prosrc LIKE '%inv.status = ''issued''%' AS excludes_voided_inv FROM pg_proc WHERE proname = 'sum_active_manual_charges_paise';",
      testPattern: "voids once under Promise.all",
    },
    {
      name: "2. Allow front_desk in void_invoice_and_issue_credit_note",
      breakSql: brokenVoidAllowFd,
      restoreSql: voidRpcFn,
      verifySql:
        "SELECT prosrc NOT LIKE '%''property_manager'', ''front_desk''%' AS fd_blocked FROM pg_proc WHERE proname = 'void_invoice_and_issue_credit_note';",
      testPattern: "enforces manager-only voiding",
    },
    {
      name: "3. Allow voided -> issued reversal in prevent_invoices_mutation",
      breakSql: brokenPreventInvReopen,
      restoreSql: preventInvFn,
      verifySql:
        "SELECT prosrc LIKE '%OLD.status <> ''issued'' OR NEW.status <> ''voided''%' AS blocks_reopen FROM pg_proc WHERE proname = 'prevent_invoices_mutation';",
      testPattern: "blocks privileged UPDATE of non-void columns",
    },
    {
      name: "4. Grant SELECT (idempotency_key) on credit_notes",
      breakSql: "GRANT SELECT (idempotency_key) ON public.credit_notes TO authenticated;",
      restoreSql: "REVOKE SELECT (idempotency_key) ON public.credit_notes FROM authenticated;",
      verifySql:
        "SELECT column_name FROM information_schema.column_privileges WHERE table_name='credit_notes' AND grantee='authenticated' AND column_name IN ('idempotency_key','idempotency_hash');",
      testPattern: "enforces manager-only voiding",
    },
    {
      name: "5. Stop stripping idempotency secrets in audit_credit_note_changes",
      breakSql: brokenAuditCnSecrets,
      restoreSql: auditCnFn,
      verifySql:
        "SELECT prosrc LIKE '%- ''idempotency_key'' - ''idempotency_hash''%' AS strips_secrets FROM pg_proc WHERE proname = 'audit_credit_note_changes';",
      testPattern: "blocks privileged UPDATE of non-void columns",
    },
  ];

  const onlyArgIdx = process.argv.indexOf("--only");
  const onlyPrefixes =
    onlyArgIdx !== -1 && process.argv[onlyArgIdx + 1]
      ? process.argv[onlyArgIdx + 1].split(",").map((s) => s.trim())
      : null;

  const pg = new PgClient({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
  await pg.connect();
  try {
    for (const spec of specs) {
      if (
        onlyPrefixes &&
        !onlyPrefixes.some((p) => spec.name.startsWith(`${p}.`))
      ) {
        continue;
      }
      await runMutationCheck(pg, spec);
    }
  } finally {
    await pg.end();
  }
  console.log("\nSelected Phase 3a-3 mutation checks FAILED as expected and were RESTORED.");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
