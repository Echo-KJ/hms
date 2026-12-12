import { redirect } from "next/navigation";
import { Suspense } from "react";
import { RestrictedNoticeCard } from "@/components/auth/restricted-notice-card";
import {
  RoomsBoard,
  type RoomBlockView,
  type RoomBoardItem,
  type RoomTypeOption,
} from "@/components/rooms/rooms-board";
import { getTenantContext } from "@/lib/auth/tenant-context";
import { utcIsoToLocalDateAndTime } from "@/lib/rooms/format";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { RoomStatus } from "@/lib/validation/rooms";

interface RawRoomTypeRow {
  id: string;
  code: string;
  name: string;
  base_rate_paise: number;
  is_active: boolean;
}

interface RawRoomRow {
  id: string;
  room_type_id: string;
  room_number: string;
  floor: string | null;
  wing: string | null;
  notes: string | null;
  status: string;
  is_active: boolean;
  room_types:
    | { code: string; name: string; base_rate_paise: number }
    | Array<{ code: string; name: string; base_rate_paise: number }>
    | null;
}

interface RawBlockRow {
  id: string;
  room_id: string;
  block_type: string | null;
  starts_at: string;
  ends_at: string;
  reason: string | null;
  status: string;
}

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

async function RoomsContent() {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in?next=%2Frooms");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  const { tenant } = ctx;
  const { activeOrg, activeProperty, activeRole } = tenant;

  if (!activeProperty) {
    return (
      <RestrictedNoticeCard
        eyebrow={activeOrg.name}
        title="Assigned property is inactive"
        description="No active property is available for your membership in this organization. Contact an organization owner or org admin."
        tone="amber"
      />
    );
  }

  const nowDate = new Date();
  const serverNowIso = nowDate.toISOString();
  const tomorrowIso = new Date(nowDate.getTime() + 24 * 3600_000).toISOString();

  const supabase = await createSupabaseServerClient();
  const [rtRes, roomsRes, blocksRes, settingsRes] = await Promise.all([
    supabase
      .from("room_types")
      .select("id, code, name, base_rate_paise, is_active")
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .order("code", { ascending: true }),
    supabase
      .from("rooms")
      .select(
        "id, room_type_id, room_number, floor, wing, notes, status, is_active, room_types ( code, name, base_rate_paise )"
      )
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .order("room_number", { ascending: true }),
    supabase
      .from("room_allocations")
      .select("id, room_id, block_type, starts_at, ends_at, reason, status")
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .eq("kind", "block")
      .eq("status", "active")
      .gte("ends_at", serverNowIso)
      .order("starts_at", { ascending: true }),
    supabase
      .from("hotel_settings")
      .select("check_in_time, check_out_time")
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .maybeSingle(),
  ]);

  const roomTypes: RoomTypeOption[] = (
    (rtRes.data ?? []) as unknown as RawRoomTypeRow[]
  ).map((rt) => ({
    id: rt.id,
    code: rt.code,
    name: rt.name,
    baseRatePaise: rt.base_rate_paise,
    isActive: rt.is_active,
  }));

  const rooms: RoomBoardItem[] = (
    (roomsRes.data ?? []) as unknown as RawRoomRow[]
  )
    .map((r) => {
      const rt = unwrapSingle(r.room_types);
      return {
        id: r.id,
        roomTypeId: r.room_type_id,
        roomTypeCode: rt?.code ?? "",
        roomTypeName: rt?.name ?? "Room Type",
        baseRatePaise: rt?.base_rate_paise ?? 0,
        roomNumber: r.room_number,
        floor: r.floor,
        wing: r.wing,
        notes: r.notes,
        status: r.status as RoomStatus,
        isActive: r.is_active,
      };
    })
    .sort((a, b) =>
      a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true })
    );

  const activeBlocks: RoomBlockView[] = (
    (blocksRes.data ?? []) as unknown as RawBlockRow[]
  )
    .filter(
      (b): b is RawBlockRow & { block_type: "out_of_service" | "out_of_order" } =>
        b.block_type === "out_of_service" || b.block_type === "out_of_order"
    )
    .map((b) => ({
      id: b.id,
      roomId: b.room_id,
      blockType: b.block_type,
      startsAt: b.starts_at,
      endsAt: b.ends_at,
      reason: b.reason ?? "",
      status: b.status,
    }));

  const startLocal = utcIsoToLocalDateAndTime(
    serverNowIso,
    activeProperty.timezone
  );
  const endLocal = utcIsoToLocalDateAndTime(
    tomorrowIso,
    activeProperty.timezone
  );

  const checkOutPrefill =
    typeof settingsRes.data?.check_out_time === "string"
      ? settingsRes.data.check_out_time.slice(0, 5)
      : endLocal.time || "11:00";

  return (
    <RoomsBoard
      orgName={activeOrg.name}
      propertyName={activeProperty.name}
      propertyCode={activeProperty.code}
      currencyCode={activeProperty.currency_code}
      timezone={activeProperty.timezone}
      activeRole={activeRole}
      serverNowIso={serverNowIso}
      defaultBlockWindow={{
        startsDate: startLocal.date,
        startsTime: startLocal.time || "12:00",
        endsDate: endLocal.date,
        endsTime: checkOutPrefill,
      }}
      roomTypes={roomTypes}
      rooms={rooms}
      activeBlocks={activeBlocks}
    />
  );
}

export default function RoomsPage() {
  return (
    <main className="min-h-screen bg-slate-100">
      <Suspense
        fallback={
          <div className="mx-auto max-w-6xl px-4 py-10 text-sm text-slate-600">
            Loading room board...
          </div>
        }
      >
        <RoomsContent />
      </Suspense>
    </main>
  );
}
