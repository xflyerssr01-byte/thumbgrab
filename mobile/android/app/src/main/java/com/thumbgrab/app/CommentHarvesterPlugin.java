package com.thumbgrab.app;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Comment harvester ported from the CommunityPicker app's approach:
 * loads the video/community-post page in a hidden WebView, injects
 * assets/extractor.js, and repeatedly calls window.__cp.step(...) while
 * the extractor intercepts the page's own comment JSON responses and
 * scrolls the page to load more comments.
 */
@CapacitorPlugin(name = "CommentHarvester")
public class CommentHarvesterPlugin extends Plugin {

    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView webView;
    private PluginCall pendingCall;
    private Runnable pollRunnable;
    private String extractorJs;
    private String postId;
    private boolean wantNewest = true;
    private int maxItems = 5000;
    private long deadlineMs = 0;
    private int idlePolls = 0;
    private int blockedPolls = 0;
    private String lastStepError = "";
    private final JSONArray collected = new JSONArray();
    private final Set<String> seenKeys = new HashSet<>();

    @PluginMethod
    public void harvest(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("Missing url");
            return;
        }
        postId = call.getString("postId", "");
        Boolean wn = call.getBoolean("wantNewest");
        wantNewest = wn == null || wn;
        Integer max = call.getInt("maxItems");
        maxItems = max == null ? 5000 : max;
        Integer timeoutSec = call.getInt("timeoutSec");
        long timeoutMs = (timeoutSec == null ? 120 : timeoutSec) * 1000L;

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity");
            return;
        }
        if (pendingCall != null) {
            call.reject("Harvest already in progress");
            return;
        }
        pendingCall = call;
        while (collected.length() > 0) collected.remove(0);
        seenKeys.clear();
        idlePolls = 0;
        blockedPolls = 0;
        lastStepError = "";
        deadlineMs = System.currentTimeMillis() + timeoutMs;

        activity.runOnUiThread(() -> startHarvest(activity, url));
    }

    private void startHarvest(Activity activity, String url) {
        try {
            if (extractorJs == null) {
                InputStream is = activity.getAssets().open("extractor.js");
                extractorJs = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))
                        .lines().collect(Collectors.joining("\n"));
                is.close();
            }
        } catch (Exception e) {
            finishWithError("Could not load extractor: " + e.getMessage());
            return;
        }

        webView = new WebView(activity);
        webView.getSettings().setJavaScriptEnabled(true);
        webView.getSettings().setDomStorageEnabled(true);
        webView.getSettings().setJavaScriptCanOpenWindowsAutomatically(true);
        // Desktop UA: YouTube serves the full comments experience (and the
        // extractor handles both desktop and mobile element names).
        webView.getSettings().setUserAgentString(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                        + "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36");
        // Attach the WebView full-screen but nearly transparent. A detached
        // WebView never triggers visibility-based lazy loading, so comments
        // (and the extractor's scrolling) would never fire.
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setAlpha(0.02f);
        webView.setVisibility(View.VISIBLE);
        ((ViewGroup) activity.getWindow().getDecorView()).addView(webView);
        webView.bringToFront();
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String finishedUrl) {
                view.evaluateJavascript(extractorJs, null);
                schedulePoll(600);
            }
        });
        webView.loadUrl(url);
    }

    private void schedulePoll(long delayMs) {
        if (pollRunnable != null) handler.removeCallbacks(pollRunnable);
        pollRunnable = this::poll;
        handler.postDelayed(pollRunnable, delayMs);
    }

    private void poll() {
        if (webView == null || pendingCall == null) return;
        String js = "window.__cp ? JSON.stringify(window.__cp.step("
                + JSONObject.quote(postId == null ? "" : postId)
                + ", " + wantNewest + ")) : ''";
        webView.evaluateJavascript(js, value -> {
            try {
                handlePollResult(value);
            } catch (Exception e) {
                if (System.currentTimeMillis() > deadlineMs) {
                    finishOk();
                } else {
                    schedulePoll(700);
                }
            }
        });
    }

    private void handlePollResult(String value) throws Exception {
        if (value == null || value.equals("null") || value.equals("\"\"")) {
            if (System.currentTimeMillis() > deadlineMs) finishOk();
            else schedulePoll(700);
            return;
        }
        // evaluateJavascript returns a JSON-encoded string; unwrap it.
        Object unwrapped = new JSONTokener(value).nextValue();
        JSONObject result = new JSONObject(String.valueOf(unwrapped));

        JSONArray items = result.optJSONArray("items");
        int added = 0;
        if (items != null) {
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                String key = item.optString("id") + "|" + item.optString("name") + "|" + item.optString("text");
                if (seenKeys.add(key)) {
                    collected.put(item);
                    added++;
                }
            }
        }

        boolean pending = result.optBoolean("pending", false);
        boolean blocked = result.optBoolean("blocked", false);
        boolean needsUser = result.optBoolean("needsUser", false);
        if (blocked || needsUser) {
            blockedPolls++;
            String currentUrl = webView != null ? webView.getUrl() : "";
            lastStepError = (blocked ? "blocked" : "needsUser") + " at " + currentUrl;
        } else blockedPolls = 0;

        boolean outOfTime = System.currentTimeMillis() > deadlineMs;
        boolean enough = collected.length() >= maxItems;
        if (!pending && added == 0) idlePolls++;
        else idlePolls = 0;

        if (enough || outOfTime || idlePolls >= 4 || blockedPolls >= 6) {
            finishOk();
            return;
        }
        schedulePoll(700);
    }

    private void finishOk() {
        PluginCall call = pendingCall;
        cleanup();
        if (call == null) return;
        JSArray arr = new JSArray();
        for (int i = 0; i < collected.length(); i++) {
            JSONObject o = collected.optJSONObject(i);
            if (o != null) {
                try {
                    arr.put(new JSObject(o.toString()));
                } catch (Exception ignored) {
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("items", arr);
        ret.put("count", arr.length());
        if (lastStepError != null && !lastStepError.isEmpty()) ret.put("error", lastStepError);
        call.resolve(ret);
    }

    private void finishWithError(String message) {
        PluginCall call = pendingCall;
        cleanup();
        if (call != null) call.reject(message);
    }

    private void cleanup() {
        pendingCall = null;
        if (pollRunnable != null) {
            handler.removeCallbacks(pollRunnable);
            pollRunnable = null;
        }
        if (webView != null) {
            try {
                webView.stopLoading();
                ViewGroup parent = (ViewGroup) webView.getParent();
                if (parent != null) parent.removeView(webView);
                webView.loadUrl("about:blank");
                webView.destroy();
            } catch (Exception ignored) {
            }
            webView = null;
        }
    }
}
