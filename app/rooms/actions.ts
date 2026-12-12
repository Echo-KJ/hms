"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { readActiveTenantCookies } from "@/lib/auth/cookies";
import { fetchResolvedTenantForUser } from "@/lib/auth/tenant-context";
import { mapRoomsDbError } from "@/lib/rooms/errors";
import { localDateTimeInZoneToUtcIso } from "@/lib/rooms/format";
import {
  canManageRoomBlocks,
  canManageRoomInventory,
  canTransitionRoomStatus,
} from "@/lib/rooms/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { toFieldErrors, type FieldErrors } from "@/lib/validation/auth";
import {
  bulkCreateRoomsSchema,
  createRoomBlockSchema,
  createRoomSchema,
  parseAmenitiesInput,
  releaseRoomBlockSchema,
  roomTypeEditSchema,
  roomTypeSchema,
  toggleActiveByIdSchema,
  transitionRoomStatusSchema,
  updateRoomSchema,
} from "@/lib/validation/rooms";
import { z } from "zod";

export interface RoomsActionState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: FieldErrors;
  conflict?: boolean;
  createdCount?: number;
}

export interface RoomStatusLogEntry {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  changedByLabel: string;
  note: string | null;
  createdAt: string;
}

export interface RoomHistoryActionResult {
  status: "error" | "success";
  message?: string;
  entries?: RoomStatusLogEntry[];
}

async function requireRoomsActor() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/auth/sign-in");
  }

  const { orgId, propertyId } = await readActiveTenantCookies();
  const tenant = await fetchResolvedTenantForUser(user.id, orgId, propertyId);

  if (!tenant) {
    redirect("/onboarding");
  }

  const { data: orgMemberships } = await supabase
    .from("staff_memberships")
    .select("property_id, role")
    .eq("org_id", tenant.activeOrg.id)
    .eq("user_id", user.id)
    .eq("is_active", true);

  const managedPropertyIds = (orgMemberships ?? [])
    .filter((m) => m.role === "property_manager" && Boolean(m.property_id))
    .map((m) => m.property_id as string);

  return { supabase, user, tenant, managedPropertyIds };
}

function actorCanManageActiveProperty(
  activeRole: string,
  managedPropertyIds: readonly string[],
  propertyId: string
): boolean {
  if (activeRole === "owner" || activeRole === "org_admin") {
    return true;
  }
  if (activeRole === "property_manager") {
    return managedPropertyIds.includes(propertyId);
  }
  return false;
}

function revalidateRoomRoutes() {
  revalidatePath("/rooms");
  revalidatePath("/rooms/types");
  revalidatePath("/dashboard");
}

export async function createRoomTypeAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  if (
    !canManageRoomInventory(tenant.activeRole) ||
    !actorCanManageActiveProperty(
      tenant.activeRole,
      managedPropertyIds,
      activeProperty.id
    )
  ) {
    return {
      status: "error",
      message: "You do not have permission to create room types.",
    };
  }

  const parsed = roomTypeSchema.safeParse({
    code: formData.get("code"),
    name: formData.get("name"),
    description: formData.get("description"),
    baseOccupancy: formData.get("baseOccupancy"),
    maxOccupancy: formData.get("maxOccupancy"),
    maxAdults: formData.get("maxAdults"),
    maxChildren: formData.get("maxChildren"),
    baseRatePaise: formData.get("baseRateRupees"),
    extraAdultRatePaise: formData.get("extraAdultRateRupees") || "0",
    extraChildRatePaise: formData.get("extraChildRateRupees") || "0",
    amenities: parseAmenitiesInput(formData.get("amenities")),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted room type fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const v = parsed.data;
  const { error } = await supabase.from("room_types").insert({
    org_id: tenant.activeOrg.id,
    property_id: activeProperty.id,
    code: v.code,
    name: v.name,
    description: v.description,
    base_occupancy: v.baseOccupancy,
    max_occupancy: v.maxOccupancy,
    max_adults: v.maxAdults,
    max_children: v.maxChildren,
    base_rate_paise: v.baseRatePaise,
    extra_adult_rate_paise: v.extraAdultRatePaise,
    extra_child_rate_paise: v.extraChildRatePaise,
    amenities: v.amenities,
  });

  if (error) {
    return {
      status: "error",
      message: mapRoomsDbError(error, "Could not create room type."),
    };
  }

  revalidateRoomRoutes();
  return {
    status: "success",
    message: `Room type ${v.code} (${v.name}) created.`,
  };
}

export async function updateRoomTypeAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  if (
    !canManageRoomInventory(tenant.activeRole) ||
    !actorCanManageActiveProperty(
      tenant.activeRole,
      managedPropertyIds,
      activeProperty.id
    )
  ) {
    return {
      status: "error",
      message: "You do not have permission to edit room types.",
    };
  }

  const parsed = roomTypeEditSchema.safeParse({
    roomTypeId: formData.get("roomTypeId"),
    name: formData.get("name"),
    description: formData.get("description"),
    baseOccupancy: formData.get("baseOccupancy"),
    maxOccupancy: formData.get("maxOccupancy"),
    maxAdults: formData.get("maxAdults"),
    maxChildren: formData.get("maxChildren"),
    baseRatePaise: formData.get("baseRateRupees"),
    extraAdultRatePaise: formData.get("extraAdultRateRupees") || "0",
    extraChildRatePaise: formData.get("extraChildRateRupees") || "0",
    amenities: parseAmenitiesInput(formData.get("amenities")),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted room type fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const v = parsed.data;
  const { data: updated, error } = await supabase
    .from("room_types")
    .update({
      name: v.name,
      description: v.description,
      base_occupancy: v.baseOccupancy,
      max_occupancy: v.maxOccupancy,
      max_adults: v.maxAdults,
      max_children: v.maxChildren,
      base_rate_paise: v.baseRatePaise,
      extra_adult_rate_paise: v.extraAdultRatePaise,
      extra_child_rate_paise: v.extraChildRatePaise,
      amenities: v.amenities,
    })
    .eq("id", v.roomTypeId)
    .eq("org_id", tenant.activeOrg.id)
    .eq("property_id", activeProperty.id)
    .select("id");

  if (error) {
    return {
      status: "error",
      message: mapRoomsDbError(error, "Could not update room type."),
    };
  }

  if (!updated || updated.length === 0) {
    return {
      status: "error",
      message: "Room type not found for this property. Please reload.",
    };
  }

  revalidateRoomRoutes();
  return {
    status: "success",
    message: `Room type ${v.name} updated.`,
  };
}

export async function toggleRoomTypeActiveAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  if (
    !canManageRoomInventory(tenant.activeRole) ||
    !actorCanManageActiveProperty(
      tenant.activeRole,
      managedPropertyIds,
      activeProperty.id
    )
  ) {
    return {
      status: "error",
      message: "You do not have permission to activate or deactivate room types.",
    };
  }

  const parsed = toggleActiveByIdSchema.safeParse({
    id: formData.get("roomTypeId"),
    nextIsActive: formData.get("nextIsActive"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Invalid room type request.",
    };
  }

  const { data: updated, error } = await supabase
    .from("room_types")
    .update({ is_active: parsed.data.nextIsActive })
    .eq("id", parsed.data.id)
    .eq("org_id", tenant.activeOrg.id)
    .eq("property_id", activeProperty.id)
    .select("id");

  if (error) {
    return {
      status: "error",
      message: mapRoomsDbError(error, "Could not update room type status."),
    };
  }

  if (!updated || updated.length === 0) {
    return {
      status: "error",
      message: "Room type not found for this property.",
    };
  }

  revalidateRoomRoutes();
  return {
    status: "success",
    message: parsed.data.nextIsActive
      ? "Room type reactivated."
      : "Room type deactivated.",
  };
}

export async function createRoomAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  if (
    !canManageRoomInventory(tenant.activeRole) ||
    !actorCanManageActiveProperty(
      tenant.activeRole,
      managedPropertyIds,
      activeProperty.id
    )
  ) {
    return {
      status: "error",
      message: "You do not have permission to add rooms.",
    };
  }

  const parsed = createRoomSchema.safeParse({
    roomTypeId: formData.get("roomTypeId"),
    roomNumber: formData.get("roomNumber"),
    floor: formData.get("floor"),
    wing: formData.get("wing"),
    notes: formData.get("notes"),
    initialStatus: formData.get("initialStatus") || "dirty",
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted room fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const v = parsed.data;
  const { error } = await supabase.from("rooms").insert({
    org_id: tenant.activeOrg.id,
    property_id: activeProperty.id,
    room_type_id: v.roomTypeId,
    room_number: v.roomNumber,
    floor: v.floor,
    wing: v.wing,
    notes: v.notes,
    status: v.initialStatus,
  });

  if (error) {
    return {
      status: "error",
      message: mapRoomsDbError(error, "Could not create room."),
    };
  }

  revalidateRoomRoutes();
  return {
    status: "success",
    message: `Room ${v.roomNumber} created (${v.initialStatus}).`,
  };
}

export async function bulkCreateRoomsAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  if (
    !canManageRoomInventory(tenant.activeRole) ||
    !actorCanManageActiveProperty(
      tenant.activeRole,
      managedPropertyIds,
      activeProperty.id
    )
  ) {
    return {
      status: "error",
      message: "You do not have permission to bulk create rooms.",
    };
  }

  const parsed = bulkCreateRoomsSchema.safeParse({
    roomTypeId: formData.get("roomTypeId"),
    floor: formData.get("floor"),
    prefix: formData.get("prefix"),
    startNumber: formData.get("startNumber"),
    endNumber: formData.get("endNumber"),
    padWidth: formData.get("padWidth") || "0",
    wing: formData.get("wing"),
    initialStatus: formData.get("initialStatus") || "dirty",
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted bulk creation fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const v = parsed.data;
  const { data, error } = await supabase.rpc("bulk_create_rooms", {
    _property_id: activeProperty.id,
    _room_type_id: v.roomTypeId,
    _floor: v.floor,
    _prefix: v.prefix,
    _start_number: v.startNumber,
    _end_number: v.endNumber,
    _pad_width: v.padWidth,
    _wing: v.wing,
    _initial_status: v.initialStatus,
  });

  if (error) {
    return {
      status: "error",
      message: mapRoomsDbError(error, "Could not bulk create rooms."),
    };
  }

  const count = Array.isArray(data) ? data.length : 0;
  revalidateRoomRoutes();
  return {
    status: "success",
    createdCount: count,
    message: `Created ${count} rooms starting as ${v.initialStatus}.`,
  };
}

export async function updateRoomAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  if (
    !canManageRoomInventory(tenant.activeRole) ||
    !actorCanManageActiveProperty(
      tenant.activeRole,
      managedPropertyIds,
      activeProperty.id
    )
  ) {
    return {
      status: "error",
      message: "You do not have permission to edit room details.",
    };
  }

  const parsed = updateRoomSchema.safeParse({
    roomId: formData.get("roomId"),
    roomTypeId: formData.get("roomTypeId"),
    roomNumber: formData.get("roomNumber"),
    floor: formData.get("floor"),
    wing: formData.get("wing"),
    notes: formData.get("notes"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted room fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const v = parsed.data;
  const { data: updated, error } = await supabase
    .from("rooms")
    .update({
      room_type_id: v.roomTypeId,
      room_number: v.roomNumber,
      floor: v.floor,
      wing: v.wing,
      notes: v.notes,
    })
    .eq("id", v.roomId)
    .eq("org_id", tenant.activeOrg.id)
    .eq("property_id", activeProperty.id)
    .select("id");

  if (error) {
    return {
      status: "error",
      message: mapRoomsDbError(error, "Could not update room details."),
    };
  }

  if (!updated || updated.length === 0) {
    return {
      status: "error",
      message: "Room not found for this property. Please reload.",
    };
  }

  revalidateRoomRoutes();
  return {
    status: "success",
    message: `Room ${v.roomNumber} updated.`,
  };
}

export async function toggleRoomActiveAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  if (
    !canManageRoomInventory(tenant.activeRole) ||
    !actorCanManageActiveProperty(
      tenant.activeRole,
      managedPropertyIds,
      activeProperty.id
    )
  ) {
    return {
      status: "error",
      message: "You do not have permission to retire or reactivate rooms.",
    };
  }

  const parsed = toggleActiveByIdSchema.safeParse({
    id: formData.get("roomId"),
    nextIsActive: formData.get("nextIsActive"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Invalid room status request.",
    };
  }

  const { data: updated, error } = await supabase
    .from("rooms")
    .update({ is_active: parsed.data.nextIsActive })
    .eq("id", parsed.data.id)
    .eq("org_id", tenant.activeOrg.id)
    .eq("property_id", activeProperty.id)
    .select("id");

  if (error) {
    return {
      status: "error",
      message: mapRoomsDbError(error, "Could not change room active state."),
    };
  }

  if (!updated || updated.length === 0) {
    return {
      status: "error",
      message: "Room not found for this property.",
    };
  }

  revalidateRoomRoutes();
  return {
    status: "success",
    message: parsed.data.nextIsActive
      ? "Room reactivated."
      : "Room retired. Its room number remains reserved.",
  };
}

export async function transitionRoomStatusAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  const parsed = transitionRoomStatusSchema.safeParse({
    roomId: formData.get("roomId"),
    expectedStatus: formData.get("expectedStatus"),
    toStatus: formData.get("toStatus"),
    note: formData.get("note"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please provide a valid status change and optional note (max 300 chars).",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const v = parsed.data;
  if (!canTransitionRoomStatus(tenant.activeRole, v.expectedStatus, v.toStatus)) {
    return {
      status: "error",
      message: "Your role is not allowed to make that room status change.",
    };
  }

  const { error } = await supabase.rpc("transition_room_status", {
    _room_id: v.roomId,
    _expected_status: v.expectedStatus,
    _to_status: v.toStatus,
    _note: v.note,
  });

  if (error) {
    const mapped = mapRoomsDbError(error, "Could not change room status.");
    const isConflict =
      /someone already changed this room/i.test(mapped);
    return {
      status: "error",
      message: mapped,
      conflict: isConflict,
    };
  }

  revalidateRoomRoutes();
  return {
    status: "success",
    message: `Room moved to ${v.toStatus}.`,
  };
}

export async function createRoomBlockAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  if (
    !canManageRoomBlocks(tenant.activeRole) ||
    !actorCanManageActiveProperty(
      tenant.activeRole,
      managedPropertyIds,
      activeProperty.id
    )
  ) {
    return {
      status: "error",
      message: "Only an owner, org_admin, or property_manager can create room blocks.",
    };
  }

  const startsDate = String(formData.get("startsDate") ?? "");
  const startsTime = String(formData.get("startsTime") ?? "");
  const endsDate = String(formData.get("endsDate") ?? "");
  const endsTime = String(formData.get("endsTime") ?? "");

  const startsAtIso = localDateTimeInZoneToUtcIso(
    startsDate,
    startsTime,
    activeProperty.timezone
  );
  const endsAtIso = localDateTimeInZoneToUtcIso(
    endsDate,
    endsTime,
    activeProperty.timezone
  );

  if (!startsAtIso || !endsAtIso) {
    return {
      status: "error",
      message: `Please enter valid start and end dates/times (in ${activeProperty.timezone}).`,
    };
  }

  const parsed = createRoomBlockSchema.safeParse({
    roomId: formData.get("roomId"),
    blockType: formData.get("blockType"),
    startsAt: startsAtIso,
    endsAt: endsAtIso,
    reason: formData.get("reason"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted maintenance block fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const v = parsed.data;
  const { error } = await supabase.from("room_allocations").insert({
    org_id: tenant.activeOrg.id,
    property_id: activeProperty.id,
    room_id: v.roomId,
    kind: "block",
    block_type: v.blockType,
    starts_at: v.startsAt,
    ends_at: v.endsAt,
    reason: v.reason,
    status: "active",
  });

  if (error) {
    return {
      status: "error",
      message: mapRoomsDbError(error, "Could not create room block."),
    };
  }

  revalidateRoomRoutes();
  return {
    status: "success",
    message:
      v.blockType === "out_of_order"
        ? "Room marked Out of order for the selected window."
        : "Room marked Out of service for the selected window.",
  };
}

export async function releaseRoomBlockAction(
  _prevState: RoomsActionState,
  formData: FormData
): Promise<RoomsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property is selected or your assigned property is deactivated.",
    };
  }

  if (
    !canManageRoomBlocks(tenant.activeRole) ||
    !actorCanManageActiveProperty(
      tenant.activeRole,
      managedPropertyIds,
      activeProperty.id
    )
  ) {
    return {
      status: "error",
      message: "Only an owner, org_admin, or property_manager can release room blocks.",
    };
  }

  const parsed = releaseRoomBlockSchema.safeParse({
    allocationId: formData.get("allocationId"),
    releaseNote: formData.get("releaseNote"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please provide a valid release note (max 300 chars).",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const v = parsed.data;
  const { data: updated, error } = await supabase
    .from("room_allocations")
    .update({
      status: "released",
      release_note: v.releaseNote,
    })
    .eq("id", v.allocationId)
    .eq("org_id", tenant.activeOrg.id)
    .eq("property_id", activeProperty.id)
    .eq("status", "active")
    .select("id");

  if (error) {
    return {
      status: "error",
      message: mapRoomsDbError(error, "Could not release room block."),
    };
  }

  if (!updated || updated.length === 0) {
    return {
      status: "error",
      message: "Block was already released or not found. Please reload.",
    };
  }

  revalidateRoomRoutes();
  return {
    status: "success",
    message: "Maintenance block released.",
  };
}

export async function fetchRoomStatusHistoryAction(
  roomId: string
): Promise<RoomHistoryActionResult> {
  const { supabase, tenant } = await requireRoomsActor();
  const activeProperty = tenant.activeProperty;

  if (!activeProperty) {
    return {
      status: "error",
      message: "No active property selected.",
    };
  }

  const parsedId = z.uuid().safeParse(roomId);
  if (!parsedId.success) {
    return { status: "error", message: "Invalid room identifier." };
  }

  const { data, error } = await supabase
    .from("room_status_logs")
    .select(
      "id, from_status, to_status, note, created_at, profiles!room_status_logs_changed_by_fkey ( full_name, email )"
    )
    .eq("org_id", tenant.activeOrg.id)
    .eq("property_id", activeProperty.id)
    .eq("room_id", parsedId.data)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(50);

  if (error) {
    return {
      status: "error",
      message: "Could not load room status history.",
    };
  }

  interface RawLogRow {
    id: string;
    from_status: string | null;
    to_status: string;
    note: string | null;
    created_at: string;
    profiles:
      | { full_name: string | null; email: string }
      | Array<{ full_name: string | null; email: string }>
      | null;
  }

  const entries: RoomStatusLogEntry[] = (
    (data ?? []) as unknown as RawLogRow[]
  ).map((row) => {
    const profile = Array.isArray(row.profiles)
      ? row.profiles[0] ?? null
      : row.profiles;
    const changedByLabel =
      profile?.full_name?.trim() || profile?.email || "Staff";
    return {
      id: row.id,
      fromStatus: row.from_status,
      toStatus: row.to_status,
      changedByLabel,
      note: row.note,
      createdAt: row.created_at,
    };
  });

  return { status: "success", entries };
}
