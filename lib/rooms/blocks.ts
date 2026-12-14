import type { RoomBlockView } from "@/components/rooms/rooms-board";

export interface RawAllocationForBlocks {
  id: string;
  room_id: string;
  kind?: string | null;
  block_type: string | null;
  starts_at: string;
  ends_at: string;
  reason: string | null;
  status: string;
}

/**
 * Extracts only active maintenance/service block allocations (`kind === "block"`).
 * Reservation stays (`kind === "stay"`) must NEVER surface as Out of service / Out of order blocks on /rooms.
 */
export function extractActiveRoomBlocks(
  rows: readonly RawAllocationForBlocks[]
): RoomBlockView[] {
  return rows
    .filter(
      (
        b
      ): b is RawAllocationForBlocks & {
        block_type: "out_of_service" | "out_of_order";
      } =>
        b.kind === "block" &&
        b.status === "active" &&
        (b.block_type === "out_of_service" || b.block_type === "out_of_order")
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
}
