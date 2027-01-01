// NOTE: This file should normally not be modified unless you are adding a new provider.
// To add new routes, edit the AppRouter.tsx file.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createHead, UnheadProvider } from '@unhead/react/client';
import { InferSeoMetaPlugin } from 'unhead/plugins';
import { Suspense, useEffect, type ReactNode } from 'react';
import { BrowserRouter, useLocation } from 'react-router-dom';
import NostrProvider from '@/components/NostrProvider';
import { NostrSync } from '@/components/NostrSync';
import { RelayAuthPrompt } from '@/components/RelayAuthPrompt';
import { Toaster } from "@/components/ui/toaster";
import { ZapCelebrationLayer } from "@/components/ZapCelebrationLayer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NostrLoginProvider, useNostrLogin } from '@nostrify/react/login';
import { accountStorageKey } from '@/lib/utils';
import { AppProvider } from '@/components/AppProvider';
import { NWCProvider } from '@/contexts/NWCContext';
import { AppConfig } from '@/contexts/AppContext';
import { APP_RELAYS } from '@/lib/appRelays';
import { ServiceWorkerUpdateNotice } from '@/components/ServiceWorkerUpdateNotice';
import { AudiobookSyncProvider } from '@/hooks/useAudiobookLibrarySync';
import { RadioFavoritesSyncProvider } from '@/hooks/useRadioFavoritesSync';
import { PartyRoomSyncProvider } from '@/hooks/usePartyRoomSync';
import { restorePublicPageCache, watchPublicPageCache } from '@/lib/publicPageCache';
import { shouldRetryQuery } from '@/lib/httpErrors';
import AppRouter from './AppRouter';

const head = createHead({
  plugins: [
    InferSeoMetaPlugin(),
  ],
});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 60000,
      gcTime: Infinity,
      retry: shouldRetryQuery,
    },
  },
});

const defaultConfig: AppConfig = {
  theme: "dark",
  relayMetadata: APP_RELAYS,
  appRelayMetadata: APP_RELAYS,
  userRelayMetadata: { relays: [], updatedAt: 0 },
  userRelayPubkey: '',
  includeUserRelays: false,
  excludedUserRelays: { pubkey: '', read: [], write: [] },
  blossomServerMetadata: {
    servers: [],
    updatedAt: 0,
  },
  useAppBlossomServers: true,
  likeReactionBackfill: false,
};

function PublicPageCacheSync({ children }: { children: ReactNode }) {
  useEffect(() => {
    let active = true;
    const stopWatching = watchPublicPageCache(queryClient);

    // Let routes and their live queries mount immediately. Cache restoration is
    // best-effort and skips queries that have already started or resolved.
    void restorePublicPageCache(queryClient, () => active).catch(() => undefined);

    return () => {
      active = false;
      stopWatching();
    };
  }, []);

  return children;
}

/** Embed routes are standalone players and must not mount the app's global sync UI. */
function isEmbedPath(pathname: string): boolean {
  return pathname === '/embed' || pathname.startsWith('/embed/');
}

/** App-wide providers and background syncs for normal site routes. */
function SiteProviders({ children }: { children: ReactNode }) {
  return (
    <>
      <NostrSync />
      <RelayAuthPrompt />
      <NWCProvider>
        <TooltipProvider>
          <Toaster />
          <ZapCelebrationLayer />
          <ServiceWorkerUpdateNotice />
          <AudiobookSyncProvider>
            <RadioFavoritesSyncProvider>
              <PartyRoomSyncProvider>
                <Suspense>
                  <PublicPageCacheSync>
                    {children}
                  </PublicPageCacheSync>
                </Suspense>
              </PartyRoomSyncProvider>
            </RadioFavoritesSyncProvider>
          </AudiobookSyncProvider>
        </TooltipProvider>
      </NWCProvider>
    </>
  );
}

function AccountApp() {
  const { logins } = useNostrLogin();
  const { pathname } = useLocation();
  const owner = logins[0]?.pubkey ?? 'anonymous';
  const storageKey = accountStorageKey(localStorage, 'nostr:app-config', owner);
  const router = <AppRouter />;
  return (
    <AppProvider key={owner} storageKey={storageKey} defaultConfig={defaultConfig}>
      <QueryClientProvider client={queryClient}>
        <NostrProvider>
          {isEmbedPath(pathname) ? router : <SiteProviders>{router}</SiteProviders>}
        </NostrProvider>
      </QueryClientProvider>
    </AppProvider>
  );
}

export function App() {
  return (
    <UnheadProvider head={head}>
      <NostrLoginProvider storageKey='nostr:login'>
        <BrowserRouter>
          <AccountApp />
        </BrowserRouter>
      </NostrLoginProvider>
    </UnheadProvider>
  );
}

export default App;
