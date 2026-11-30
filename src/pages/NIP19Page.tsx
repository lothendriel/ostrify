import { nip19 } from 'nostr-tools';
import { useParams } from 'react-router-dom';
import { ArtistPage } from './ArtistPage';
import FriendsPage from './FriendsPage';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import NotFound from './NotFound';
import MusicEventDetailPage from './MusicEventDetailPage';
import MusicNewsPostPage from './MusicNewsPostPage';

export function NIP19Page() {
  const { nip19: identifier } = useParams<{ nip19: string }>();
  const { user } = useCurrentUser();

  if (!identifier) {
    return <NotFound />;
  }

  let decoded;
  try {
    decoded = nip19.decode(identifier);
  } catch {
    return <NotFound />;
  }

  switch (decoded.type) {
    case 'npub':
      return user?.pubkey === decoded.data ? <ArtistPage pubkey={decoded.data} /> : <FriendsPage profilePubkey={decoded.data} />;

    case 'nprofile':
      return user?.pubkey === decoded.data.pubkey ? <ArtistPage pubkey={decoded.data.pubkey} /> : <FriendsPage profilePubkey={decoded.data.pubkey} />;

    case 'note':
      return <MusicNewsPostPage filter={{ ids: [decoded.data] }} />;

    case 'nevent':
      return <MusicNewsPostPage filter={{ ids: [decoded.data.id] }} />;

    case 'naddr':
      return [31922, 31923].includes(decoded.data.kind)
        ? <MusicEventDetailPage address={decoded.data} />
        : decoded.data.kind === 30023
          ? <MusicNewsPostPage filter={{ kinds: [30023], authors: [decoded.data.pubkey], '#d': [decoded.data.identifier] }} />
          : <div>Addressable event placeholder</div>;

    default:
      return <NotFound />;
  }
}
