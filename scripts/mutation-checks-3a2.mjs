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

function runTargeted3a2Test(testNamePattern) {
  const res = spawnSync(
    "npx",
    [
      "vitest",
      "run",
      "tests/rls/phase3a2_tax_invoices.rls.test.ts",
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
  console.log(`\n=== 3a-2 MUTATION CHECK: ${spec.name} ===`);
  try {
    await pg.query(spec.breakSql);
    const res = runTargeted3a2Test(spec.testPattern);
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
  console.log(`Running Phase 3a-2 mutation checks strictly against ${projectHost}`);

  const migSql = fs.readFileSync(
    path.join(REPO_DIR, "supabase/migrations/0008_phase3a2_tax_invoices.sql"),
    "utf8"
  );

  const selectRuleFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.select_room_tax_rule(",
    "$$;"
  );
  const computeTaxFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.compute_line_tax_paise(",
    "$$;"
  );
  const auditInvFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.audit_invoice_changes()",
    "$$;"
  );
  const recordPrintFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.record_invoice_print(",
    "$$;"
  );
  const issueInvFn = extractBlock(
    migSql,
    "CREATE OR REPLACE FUNCTION public.issue_invoice(",
    "$$;"
  );

  const brokenSelectRuleInclusive = selectRuleFn.replace(
    "AND (tr.max_tariff_paise IS NULL OR _per_24h_total_paise < tr.max_tariff_paise)\n  LIMIT 1",
    "AND (tr.max_tariff_paise IS NULL OR _per_24h_total_paise <= tr.max_tariff_paise)\n  ORDER BY tr.min_tariff_paise ASC\n  LIMIT 1"
  );
  const brokenComputeTaxTruncate = computeTaxFn.replace(
    "_tax := ((_amount_before_tax_paise * _tax_rate_bps::bigint) + 5000) / 10000;",
    "_tax := (_amount_before_tax_paise * _tax_rate_bps::bigint) / 10000;"
  );
  const brokenAuditInvFn = auditInvFn.replace(
    "to_jsonb(NEW) - 'idempotency_key' - 'idempotency_hash'",
    "to_jsonb(NEW)"
  );
  const brokenRecordPrintLabel = recordPrintFn.replace(
    "_label := CASE WHEN _next_num = 1 THEN 'ORIGINAL' ELSE 'DUPLICATE' END;",
    "_label := 'ORIGINAL';"
  );
  const brokenIssueSumCheck = issueInvFn.replace(
    "IF _check_sub <> _subtotal\n     OR _check_tax <> _tax_total\n     OR _check_grand <> _grand_total",
    "IF false"
  );

  if (brokenSelectRuleInclusive === selectRuleFn) throw new Error("brokenSelectRuleInclusive unchanged");
  if (brokenComputeTaxTruncate === computeTaxFn) throw new Error("brokenComputeTaxTruncate unchanged");
  if (brokenAuditInvFn === auditInvFn) throw new Error("brokenAuditInvFn unchanged");
  if (brokenRecordPrintLabel === recordPrintFn) throw new Error("brokenRecordPrintLabel unchanged");
  if (brokenIssueSumCheck === issueInvFn) throw new Error("brokenIssueSumCheck unchanged");

  const specs = [
    {
      name: "1. Change half-open '<' to '<=' in select_room_tax_rule",
      breakSql: brokenSelectRuleInclusive,
      restoreSql: selectRuleFn,
      verifySql:
        "SELECT prosrc LIKE '%_per_24h_total_paise < tr.max_tariff_paise%' AS is_half_open FROM pg_proc WHERE proname = 'select_room_tax_rule';",
      testPattern: "places boundary price",
    },
    {
      name: "2. Remove half-up +5000 rounding in compute_line_tax_paise",
      breakSql: brokenComputeTaxTruncate,
      restoreSql: computeTaxFn,
      verifySql:
        "SELECT prosrc LIKE '%+ 5000%' AS has_half_up FROM pg_proc WHERE proname = 'compute_line_tax_paise';",
      testPattern: "rounds tax half-up in pure integer math",
    },
    {
      name: "3. Grant SELECT (idempotency_key) on invoices",
      breakSql: "GRANT SELECT (idempotency_key) ON public.invoices TO authenticated;",
      restoreSql: "REVOKE SELECT (idempotency_key) ON public.invoices FROM authenticated;",
      verifySql:
        "SELECT column_name FROM information_schema.column_privileges WHERE table_name='invoices' AND grantee='authenticated' AND column_name IN ('idempotency_key','idempotency_hash');",
      testPattern: "blocks selecting idempotency secrets on invoices",
    },
    {
      name: "4. Stop stripping idempotency secrets in audit_invoice_changes",
      breakSql: brokenAuditInvFn,
      restoreSql: auditInvFn,
      verifySql:
        "SELECT prosrc LIKE '%- ''idempotency_key'' - ''idempotency_hash''%' AS strips_secrets FROM pg_proc WHERE proname = 'audit_invoice_changes';",
      testPattern: "logs ORIGINAL then DUPLICATE prints",
    },
    {
      name: "5. Always return ORIGINAL in record_invoice_print",
      breakSql: brokenRecordPrintLabel,
      restoreSql: recordPrintFn,
      verifySql:
        "SELECT prosrc LIKE '%ELSE ''DUPLICATE''%' AS has_dup_label FROM pg_proc WHERE proname = 'record_invoice_print';",
      testPattern: "logs ORIGINAL then DUPLICATE prints",
    },
    {
      name: "6. Disable post-insert sum-of-lines check in issue_invoice",
      breakSql: brokenIssueSumCheck,
      restoreSql: issueInvFn,
      verifySql:
        "SELECT prosrc LIKE '%IF _check_sub <> _subtotal%' AS has_sum_check FROM pg_proc WHERE proname = 'issue_invoice';",
      testPattern: "serializes concurrent rule edit vs issue_invoice",
    },
    {
      name: "7. Drop trg_invoices_immutable",
      breakSql: "DROP TRIGGER trg_invoices_immutable ON public.invoices;",
      restoreSql:
        "CREATE TRIGGER trg_invoices_immutable BEFORE UPDATE OR DELETE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.prevent_invoices_mutation();",
      verifySql:
        "SELECT tgname FROM pg_trigger WHERE tgname = 'trg_invoices_immutable' AND tgrelid = 'public.invoices'::regclass;",
      testPattern: "blocks selecting idempotency secrets on invoices",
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
  console.log("\nSelected Phase 3a-2 mutation checks FAILED as expected and were RESTORED.");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
