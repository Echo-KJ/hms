import { describe, expect, it } from "vitest";
import {
  buildAuditKeysetOrFilter,
  extractVisibleActorIds,
  parseAuditCursor,
  redactAuditMetadata,
  zonedDateBoundaryToUtcIso,
} from "@/lib/audit/query";

const VALID_ID_1 = "00000000-0000-4000-8000-000000000099";
const VALID_ID_2 = "00000000-0000-4000-8000-000000000050";

describe("Audit cursor validation & keyset pagination", () => {
  it("preserves microsecond precision verbatim without round-tripping through JS Date", () => {
    const microTs = "2026-12-11T08:30:00.123456+00:00";
    const parsed = parseAuditCursor(microTs, VALID_ID_1);
    expect(parsed).toEqual({
      status: "valid",
      cursor: {
        createdAt: microTs,
        id: VALID_ID_1,
      },
    });
    if (parsed.status === "valid") {
      expect(parsed.cursor.createdAt).toBe("2026-12-11T08:30:00.123456+00:00");
      expect(buildAuditKeysetOrFilter(parsed.cursor)).toBe(
        `created_at.lt.2026-12-11T08:30:00.123456+00:00,and(created_at.eq.2026-12-11T08:30:00.123456+00:00,id.lt.${VALID_ID_1})`
      );
    }
  });

  it("rejects tampered cursors and handles ties on identical timestamps cleanly", () => {
    expect(parseAuditCursor(null, null)).toEqual({ status: "none" });
    expect(parseAuditCursor("2026-12-11T08:30:00Z", null)).toEqual({
      status: "invalid",
    });
    expect(parseAuditCursor(null, VALID_ID_1)).toEqual({ status: "invalid" });
    expect(parseAuditCursor("2026-12-11T08:30:00Z,id.gt.0", VALID_ID_1)).toEqual({
      status: "invalid",
    });
    expect(parseAuditCursor("2026-12-11 08:30:00Z", VALID_ID_1)).toEqual({
      status: "invalid",
    });
    expect(parseAuditCursor("not-a-timestamp", VALID_ID_1)).toEqual({
      status: "invalid",
    });
    expect(parseAuditCursor("2026-12-11T08:30:00Z", "not-a-uuid")).toEqual({
      status: "invalid",
    });
    expect(
      parseAuditCursor("2026-12-11T08:30:00Z", `${VALID_ID_1}),or(id.neq.null`)
    ).toEqual({ status: "invalid" });

    expect(() =>
      buildAuditKeysetOrFilter({ createdAt: "bad,expr", id: VALID_ID_1 })
    ).toThrow(/Invalid audit cursor/i);

    // Keyset tie-breaking on identical timestamps keeps created_at exact and orders by id < cursor.id
    const sharedTs = "2026-12-11T08:30:00.987654+00:00";
    const rows = [
      { created_at: sharedTs, id: VALID_ID_1 },
      { created_at: sharedTs, id: VALID_ID_2 },
    ];
    const cursorFromFirst = parseAuditCursor(rows[0].created_at, rows[0].id);
    expect(cursorFromFirst.status).toBe("valid");
    if (cursorFromFirst.status === "valid") {
      const expr = buildAuditKeysetOrFilter(cursorFromFirst.cursor);
      expect(expr).toContain(`and(created_at.eq.${sharedTs},id.lt.${VALID_ID_1})`);
      expect(VALID_ID_2 < VALID_ID_1).toBe(true);
    }
  });

  it("converts property-timezone calendar date ranges into UTC bounds", () => {
    expect(zonedDateBoundaryToUtcIso("2026-12-11", "start", "Asia/Kolkata")).toBe(
      "2026-12-10T18:30:00.000Z"
    );
    expect(zonedDateBoundaryToUtcIso("2026-12-11", "end", "Asia/Kolkata")).toBe(
      "2026-12-11T18:29:59.999Z"
    );
    expect(zonedDateBoundaryToUtcIso("2026-02-31", "start", "Asia/Kolkata")).toBeNull();
    expect(zonedDateBoundaryToUtcIso("bad-date", "start", "UTC")).toBeNull();
  });

  it("recursively redacts secret keys from audit metadata and extracts visible actors only", () => {
    const clean = redactAuditMetadata({
      after: {
        email: "staff@hotel.in",
        token_hash: "abc123",
        nested: [{ api_key: "secret-k" }, { raw_token: "raw" }],
      },
      before: {
        password: "pw",
        role: "front_desk",
      },
    });
    expect(clean).toEqual({
      after: {
        email: "staff@hotel.in",
        token_hash: "[REDACTED]",
        nested: [{ api_key: "[REDACTED]" }, { raw_token: "[REDACTED]" }],
      },
      before: {
        password: "[REDACTED]",
        role: "front_desk",
      },
    });

    expect(
      extractVisibleActorIds([
        { actor_user_id: VALID_ID_1 },
        { actor_user_id: null },
        { actor_user_id: VALID_ID_1 },
        { actor_user_id: VALID_ID_2 },
      ])
    ).toEqual([VALID_ID_1, VALID_ID_2]);
  });
});
