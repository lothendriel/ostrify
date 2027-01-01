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
  type UsageFacts,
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
 * minutes while it is hidden with audio still playing, counted from the moment playback starts.
 * The desktop app keeps playing after its window is closed to the tray or shown as a mini-player,
 * and that counts as playing too. A hidden app that is not playing stops reporting, so after ten
 * minutes it no longer counts as online. Coming back, regaining a connection, or a change of area,
 * sign-in state or playback reports at once when the last report is a minute old, and otherwise at
 * the first moment it is, so no more than one report goes out a minute. The last one is sent as
 * the app closes.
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

    // `interval` is the rhythm the timer belongs to, and 0 when none should run. `retry` is a
    // one-off wait for the minute rule to allow a report that was due now. `sent` holds the facts
    // of the last report that went out.
    const state = {
      lastSentAt: 0,
      sent: undefined as UsageFacts | undefined,
      interval: 0,
      timer: undefined as number | undefined,
      retry: undefined as number | undefined,
    };
    const isVisible = () => document.visibilityState === "visible";
    const clear = (kind: "timer" | "retry") => {
      const id = state[kind];
      if (id !== undefined) window.clearTimeout(id);
      state[kind] = undefined;
    };
    /** Reports unless the last one went out less than a minute ago. Says whether this one did. */
    const send = async (): Promise<boolean> => {
      if (state.lastSentAt !== 0 && Date.now() - state.lastSentAt < USAGE_MIN_GAP_MS) return false;
      // Counted from the start of the request: a failed one is not retried until the next due time.
      state.lastSentAt = Date.now();
      state.sent = factsRef.current;
      clear("retry");
      await sendUsageCheckIn(visitor, factsRef.current);
      return true;
    };
    /** Four minutes while visible, eight while hidden with audio playing, and none while hidden and silent. */
    const dueInterval = () =>
      isVisible() ? USAGE_VISIBLE_INTERVAL_MS : factsRef.current.playing ? USAGE_HIDDEN_PLAYING_INTERVAL_MS : 0;
    /**
     * Brings the timer in line with the page, so that playback which starts or stops while the
     * page is hidden, as from the desktop app's mini-player, starts or ends the hidden rhythm. A
     * timer already running for the right rhythm is left alone, so that a change of area or
     * account does not put the next report back.
     */
    const schedule = () => {
      const interval = dueInterval();
      if (state.timer !== undefined && state.interval === interval) return;
      clear("timer");
      state.interval = interval;
      if (interval > 0) state.timer = window.setTimeout(() => void onTimer(), interval);
    };
    const onTimer = async () => {
      state.timer = undefined;
      if (await send()) {
        schedule();
        return;
      }
      // An extra report went out just before this one was due. It goes out as soon as the minute
      // rule allows, and a full interval follows it.
      sendWhenAllowed();
    };
    /** Reports as soon as the minute rule allows it, unless such a wait is already set. */
    const sendWhenAllowed = () => {
      if (state.retry !== undefined) return;
      const wait = Math.max(0, state.lastSentAt + USAGE_MIN_GAP_MS - Date.now());
      state.retry = window.setTimeout(() => {
        state.retry = undefined;
        void send().then(schedule);
      }, wait);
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
      schedule();
      // The first run after mounting finds the opening check-in already on its way, and a change
      // that a report has already carried adds nothing.
      if (factsRef.current === state.sent) return;
      void send().then((wentOut) => {
        if (!wentOut) sendWhenAllowed();
      });
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("pagehide", onPageHide);
    void send().then(schedule);

    return () => {
      reportNowRef.current = () => {};
      clear("timer");
      clear("retry");
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [enabled]);

  // A change of area, sign-in state or playback is reported at once or as soon as the minute rule
  // allows, and one that starts or stops playback also brings the hidden rhythm in or out.
  useEffect(() => {
    reportNowRef.current();
  }, [facts]);

  return null;
}
