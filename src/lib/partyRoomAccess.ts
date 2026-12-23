import { isModeratorHubUser } from "@/lib/moderatorHub";

/** Party Rooms are gated to the existing allowlisted accounts while they are under construction. */
export function isPartyRoomsAllowedUser(pubkey: string | undefined): boolean {
  return isModeratorHubUser(pubkey);
}
