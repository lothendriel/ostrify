import { useEffect, useMemo, useRef } from "react";
import { useLocation } from "react-router-dom";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { usePlayer } from "@/hooks/usePlayer";
import { useUsageReporting } from "@/hooks/useUsageReporting";
import { detectUsagePlatform, usageSectionForPath } from "@/lib/usageProtocol";
import {
  USAGE_HIDDEN_PLAYING_INTERVAL_MS,
  USAGE_MIN_GAP_MS,
  USAGE_VISIBLE_INTERVAL_MS,
  forgetUsage,
  readPendingUsageForget,
  readUsageVisitorId,
  sendUsageCheckIn,
} from "@/lib/usageReporting";

/** What the app shell reports through Capacitor, if the page runs inside the Android app. */
function capacitorPlatform(): string | undefined {
  try {
    const platform = (window as Window & { Capacitor?: { getPlatform?: () => string } }).Capacitor?.getPlatform?.();
    return typeof platform === "string" ? platform : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sends anonymous usage check-ins while the app is open, unless this browser turned reporting off.
 *
 * A check-in goes out when the app opens, every four minutes while it is visible, and every eight
 * minutes while it is hidden with audio still playing. A hidden app that is not playing stops
 * reporting, so after ten minutes it no longer counts as online. Coming back, regaining a
 * connection, or a change of area, sign-in state or playback reports at once, but never more than
 * one extra check-in a minute. The last one is sent as the app closes.
 *
 * Only the current account's presence is read (signed in or not); no signer is used and no Nostr
 * key leaves the browser. Embeddable players on other sites render outside `MainApp` and never
 * mount this component.
 */
export function UsageReportingSync() {
  const { user } = useCurrentUser();
  const { current, isPlaying } = usePlayer();
  const { pathname } = useLocation();
  const { enabled } = useUsageReporting();

  const signedIn = !!user;
  const playing = !!current && isPlaying;
  const platform = useMemo(() => detectUsagePlatform(navigator.userAgent, capacitorPlatform()), []);
  const facts = useMemo(() => ({ platform, section: usageSectionForPath(pathname), signedIn, playing }), [platform, pathname, signedIn, playing]);
  // The timers read the latest facts when they fire, so a change does not restart them. The copy
  // is refreshed as each change commits, before the effect below reports that change.
  const factsRef = useRef(facts);
  useEffect(() => {
    factsRef.current = facts;
  }, [facts]);

  const reportNowRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!enabled) {
      // Reporting was turned off, and the request to forget this browser's earlier check-ins has
      // not got through yet. It is tried again here, after this tab has stopped reporting.
      if (readPendingUsageForget()) void forgetUsage();
      return;
    }
    const visitor = readUsageVisitorId();
    // Without a random ID that can be kept, nothing is reported.
    if (!visitor) return;

    const state = { lastSentAt: 0, timer: undefined as number | undefined };
    const isVisible = () => document.visibilityState === "visible";
    const send = async () => {
      if (state.lastSentAt !== 0 && Date.now() - state.lastSentAt < USAGE_MIN_GAP_MS) return;
      // Counted from the start of the request: a failed one is not retried until the next due time.
      state.lastSentAt = Date.now();
      await sendUsageCheckIn(visitor, factsRef.current);
    };
    const schedule = () => {
      if (state.timer !== undefined) window.clearTimeout(state.timer);
      const interval = isVisible() ? USAGE_VISIBLE_INTERVAL_MS : factsRef.current.playing ? USAGE_HIDDEN_PLAYING_INTERVAL_MS : 0;
      if (interval > 0) state.timer = window.setTimeout(() => void send().then(schedule), interval);
    };
    const onVisibilityChange = () => {
      if (isVisible()) void send();
      schedule();
    };
    const onOnline = () => {
      void send();
      schedule();
    };
    const onPageHide = () => {
      void send();
    };

    reportNowRef.current = () => {
      void send();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("pagehide", onPageHide);
    void send().then(schedule);

    return () => {
      reportNowRef.current = () => {};
      if (state.timer !== undefined) window.clearTimeout(state.timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [enabled]);

  // A change of area, sign-in state or playback is reported soon. The first run after mounting
  // finds the opening check-in already on its way and adds nothing.
  useEffect(() => {
    reportNowRef.current();
  }, [facts]);

  return null;
}
