import { redirect } from "next/navigation";
import { Suspense } from "react";
import { RestrictedNoticeCard } from "@/components/auth/restricted-notice-card";
import {
  RoomTypesManager,
  type RoomTypeView,
} from "@/components/rooms/room-types-manager";
import { getTenantContext } from "@/lib/auth/tenant-context";
import {
  canManageRoomInventory,
  canViewRoomTypesPage,
} from "@/lib/rooms/permissions";
import { STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface RawRoomTypeRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  base_occupancy: number;
  max_occupancy: number;
  max_adults: number;
  max_children: number;
  base_rate_paise: number;
  extra_adult_rate_paise: number;
  extra_child_rate_paise: number;
  amenities: unknown;
  is_active: boolean;
}

async function RoomTypesContent() {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in?next=%2Frooms%2Ftypes");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  const { tenant } = ctx;
  const { activeOrg, activeProperty, activeRole } = tenant;

  if (!canViewRoomTypesPage(activeRole)) {
    return (
      <RestrictedNoticeCard
        eyebrow={activeOrg.name}
        title="Access restricted"
        description={`Your current role (${STAFF_ROLE_LABELS[activeRole]}) does not have access to Room types & rates. Use the Room board to manage cleaning status.`}
      />
    );
  }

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

  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("room_types")
    .select(
      "id, code, name, description, base_occupancy, max_occupancy, max_adults, max_children, base_rate_paise, extra_adult_rate_paise, extra_child_rate_paise, amenities, is_active"
    )
    .eq("org_id", activeOrg.id)
    .eq("property_id", activeProperty.id)
    .order("is_active", { ascending: false })
    .order("code", { ascending: true });

  const roomTypes: RoomTypeView[] = (
    (data ?? []) as unknown as RawRoomTypeRow[]
  ).map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    baseOccupancy: row.base_occupancy,
    maxOccupancy: row.max_occupancy,
    maxAdults: row.max_adults,
    maxChildren: row.max_children,
    baseRatePaise: row.base_rate_paise,
    extraAdultRatePaise: row.extra_adult_rate_paise,
    extraChildRatePaise: row.extra_child_rate_paise,
    amenities: Array.isArray(row.amenities)
      ? row.amenities.filter((x): x is string => typeof x === "string")
      : [],
    isActive: row.is_active,
  }));

  return (
    <RoomTypesManager
      orgName={activeOrg.name}
      propertyName={activeProperty.name}
      propertyCode={activeProperty.code}
      currencyCode={activeProperty.currency_code}
      timezone={activeProperty.timezone}
      activeRole={activeRole}
      canManage={canManageRoomInventory(activeRole)}
      roomTypes={roomTypes}
    />
  );
}

export default function RoomTypesPage() {
  return (
    <main className="min-h-screen bg-slate-100">
      <Suspense
        fallback={
          <div className="mx-auto max-w-5xl px-4 py-10 text-sm text-slate-600">
            Loading room types...
          </div>
        }
      >
        <RoomTypesContent />
      </Suspense>
    </main>
  );
}
