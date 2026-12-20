import { createContext, useContext } from "react";
import type { RoomMeshState } from "@/hooks/useRoomMesh";

/**
 * Provides the WebRTC mesh for the current room to all child hooks.
 * Components that need live state (playback, presence, reactions) read this
 * instead of prop-drilling the mesh through every layer.
 */
export const RoomMeshContext = createContext<RoomMeshState | undefined>(undefined);

/** Access the room's WebRTC mesh. Returns undefined outside a room or while connecting. */
export function useRoomMeshContext(): RoomMeshState | undefined {
  return useContext(RoomMeshContext);
}
