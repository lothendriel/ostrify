import type { CapacitorConfig } from '@capacitor/cli';

// The Android shell for Ostrify. It opens the live site and gives the page no
// device plugins: third-party plugins are not installed, and Capacitor's
// built-in HTTP and cookies plugins are disabled below. Capacitor's SystemBars
// plugin stays enabled because it supplies Android's safe-area inset handling
// for the edge-to-edge page. Only changes to this shell (name, icon, package
// id, Capacitor version) need a new APK; the site updates itself the next time
// the app opens.
//
// The site is https only. Links to any other host open in the system browser
// instead of inside the app, which keeps the shell on Ostrify.
const config: CapacitorConfig = {
  appId: 'us.studio314.ostrify',
  appName: 'Ostrify',
  server: {
    url: 'https://ostrify.studio314.us',
    cleartext: false,
  },
  android: {
    // The page is shown edge to edge under the status and navigation bars,
    // as the site's own layout expects (its theme colour fills them).
    allowMixedContent: false,
    backgroundColor: '#121212',
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    CapacitorCookies: { disabled: true },
    CapacitorHttp: { disabled: true },
    // Native inset handling keeps the page's bottom navigation above the
    // Android navigation bar and pads it under the status bar.
    SystemBars: { insetsHandling: 'native' },
  },
  backgroundColor: '#121212',
};

export default config;
