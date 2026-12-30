package us.studio314.ostrify;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

/**
 * The Ostrify shell: the live site in a window of the app's own. The page gets
 * no access to the device (no third-party plugins are installed; only
 * Capacitor's built-in SystemBars plugin runs, for Android safe-area insets),
 * so the shell only has to behave like a browser in the places the site is not
 * one: the back button.
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Back goes back in the site's history, as it does in a browser, instead
        // of leaving the app on the first press; it leaves only when there is
        // nowhere left to go back to.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    finish();
                }
            }
        });
    }
}
