import { useContext, useEffect } from "react";
import { RoomMeshRegistrationContext } from "@/contexts/roomMeshState";
import type { ListeningRoom } from "@/hooks/useListeningRooms";
import type { MeshRoomOwner } from "@/lib/roomRtc";

/**
 * Register a room for the shared mesh while the caller is mounted.
 * `owner` is "page" for the room page, "host" for the host's sharing session, "member" for a followed room.
 */
export function useRegisterRoomMesh(owner: MeshRoomOwner, room: ListeningRoom | undefined, enabled = true): void {
  const register = useContext(RoomMeshRegistrationContext);
  const roomId = room?.id ?? "";
  const roomHost = room?.host ?? "";
  const roomKey = room?.key ?? "";
  const closed = room?.closed ?? false;
  const membersKey = room?.details.members.join(",") ?? "";

  useEffect(() => {
    if (!register) return;
    register(owner, enabled && room ? room : undefined);
    return () => register(owner, undefined);
    // `room` is recreated on every poll; re-register only when something the mesh uses changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [register, owner, enabled, roomId, roomHost, roomKey, closed, membersKey]);
}
