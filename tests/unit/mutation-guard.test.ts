import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveSafeTestDbUrl } from "@/scripts/mutation-checks.mjs";

const tempDirs: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hms-mut-guard-"));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("scripts/mutation-checks.mjs safety guard", () => {
  it("refuses if .env.test.local is missing", () => {
    const dir = makeTempRepo({});
    expect(() => resolveSafeTestDbUrl({ repoDir: dir, processEnv: {} })).toThrow(
      /\.env\.test\.local not found/i
    );
  });

  it("refuses if process.env.SUPABASE_DB_URL overrides .env.test.local", () => {
    const dir = makeTempRepo({
      ".env.test.local": [
        "NEXT_PUBLIC_SUPABASE_URL=https://testproj123.supabase.co",
        "SUPABASE_DB_URL=postgresql://postgres.testproj123:pass@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres",
      ].join("\n"),
    });
    expect(() =>
      resolveSafeTestDbUrl({
        repoDir: dir,
        processEnv: {
          SUPABASE_DB_URL:
            "postgresql://postgres.other999:pass@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres",
        },
      })
    ).toThrow(/does not match \.env\.test\.local/i);
  });

  it("refuses if SUPABASE_DB_URL project ref does not match NEXT_PUBLIC_SUPABASE_URL in .env.test.local", () => {
    const dir = makeTempRepo({
      ".env.test.local": [
        "NEXT_PUBLIC_SUPABASE_URL=https://testproj123.supabase.co",
        "SUPABASE_DB_URL=postgresql://postgres.devproj999:pass@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres",
      ].join("\n"),
    });
    expect(() => resolveSafeTestDbUrl({ repoDir: dir, processEnv: {} })).toThrow(
      /does not match NEXT_PUBLIC_SUPABASE_URL project/i
    );
  });

  it("refuses if .env.test.local matches .env.local (hms-dev)", () => {
    const dir = makeTempRepo({
      ".env.local": "NEXT_PUBLIC_SUPABASE_URL=https://devproj999.supabase.co\n",
      ".env.test.local": [
        "NEXT_PUBLIC_SUPABASE_URL=https://devproj999.supabase.co",
        "SUPABASE_DB_URL=postgresql://postgres.devproj999:pass@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres",
      ].join("\n"),
    });
    expect(() => resolveSafeTestDbUrl({ repoDir: dir, processEnv: {} })).toThrow(
      /Refusing to run against hms-dev/i
    );
  });

  it("allows running when SUPABASE_DB_URL comes from .env.test.local, matches NEXT_PUBLIC_SUPABASE_URL, and differs from .env.local", () => {
    const dbUrl =
      "postgresql://postgres.testproj123:pass@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres";
    const dir = makeTempRepo({
      ".env.local": "NEXT_PUBLIC_SUPABASE_URL=https://devproj999.supabase.co\n",
      ".env.test.local": [
        "NEXT_PUBLIC_SUPABASE_URL=https://testproj123.supabase.co",
        `SUPABASE_DB_URL=${dbUrl}`,
      ].join("\n"),
    });
    expect(
      resolveSafeTestDbUrl({
        repoDir: dir,
        processEnv: { SUPABASE_DB_URL: dbUrl },
      })
    ).toEqual({
      dbUrl,
      projectHost: "testproj123.supabase.co",
      projectRef: "testproj123",
    });
  });
});
