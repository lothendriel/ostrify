import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InviteMore } from "@/components/music/party-room/InviteMore";

vi.mock("@/hooks/useAuthor", () => ({
  useAuthor: (pubkey: string) => ({ data: { metadata: { name: `name-${pubkey.slice(0, 4)}` } } }),
}));

afterEach(cleanup);

const FRIEND = "b".repeat(64);
const NEW_FRIEND = "c".repeat(64);

describe("InviteMore", () => {
  it("keeps an existing member selectable and labels them as in the room", () => {
    const onInvite = vi.fn();
    render(
      <InviteMore
        candidates={[FRIEND, NEW_FRIEND]}
        members={[FRIEND]}
        undelivered={[]}
        disabled={false}
        inviting={false}
        loading={false}
        failed={false}
        onInvite={onInvite}
        onSendAgain={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);
    expect(screen.getByText("· in room")).toBeInTheDocument();
    fireEvent.click(checkboxes[0]);
    fireEvent.click(screen.getByRole("button", { name: "Invite 1" }));
    expect(onInvite).toHaveBeenCalledWith([FRIEND]);
  });
});
