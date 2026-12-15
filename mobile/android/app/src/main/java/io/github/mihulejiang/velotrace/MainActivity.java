package io.github.mihulejiang.velotrace;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Locale;
import java.util.UUID;

public class MainActivity extends BridgeActivity {
    private static final URI APP_BASE = URI.create("http://127.0.0.1");
    private static final String PENDING_APP_LINK = "velotrace_pending_app_link";
    private static final String PENDING_FILE_BATCH_IDS = "velotrace_pending_file_batch_ids";
    private static final String INSTALL_LINK_LISTENER = """
        (() => {
            if (window.__veloTraceLinkListener) return true;
            window.__veloTraceLinkListener = async ({ data: targetPath, ports, source }) => {
                const port = ports[0];
                if (source != null || !port || typeof targetPath !== 'string' || !targetPath.startsWith('/')) return;
                window.__veloTraceCancelLink?.();
                const result = await new Promise(resolve => {
                    const observer = new MutationObserver(navigate);
                    function disconnect() {
                        observer.disconnect();
                        document.removeEventListener('DOMContentLoaded', navigate);
                        window.removeEventListener('load', navigate);
                    }
                    function cancel() {
                        disconnect();
                        resolve('failed');
                    }
                    async function navigate() {
                        const router = document.getElementById('app')?.__vue_app__?.config?.globalProperties?.$router;
                        if (!router) return;
                        disconnect();
                        try {
                            await router.isReady();
                            if (window.__veloTraceCancelLink !== cancel) return;
                            // A resolved navigation includes a leave guard declining the link.
                            await router.push(targetPath);
                            resolve('delivered');
                        } catch {
                            resolve('failed');
                        } finally {
                            if (window.__veloTraceCancelLink === cancel) delete window.__veloTraceCancelLink;
                        }
                    }
                    window.__veloTraceCancelLink = cancel;
                    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
                    document.addEventListener('DOMContentLoaded', navigate);
                    window.addEventListener('load', navigate);
                    navigate();
                });
                port.postMessage(result);
                port.close();
            };
            window.addEventListener('message', window.__veloTraceLinkListener);
            return true;
        })()
        """;
    private boolean created;
    private boolean pageLoaded;
    private String pendingPath;
    private WebMessagePort linkPort;
    private int linkGeneration;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SystemThemePlugin.class);
        registerPlugin(LocalStoragePlugin.class);
        registerPlugin(VideoExportPlugin.class);
        registerPlugin(IncomingFilePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (getBridge() != null) {
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public void onPageStarted(WebView webView) {
                    pageLoaded = false;
                    invalidateDelivery();
                }

                @Override
                public void onPageLoaded(WebView webView) {
                    pageLoaded = true;
                    deliverPendingLink(webView);
                }

                @Override
                public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                    pageLoaded = false;
                    invalidateDelivery();
                    // BridgeActivity disposes of the unusable WebView on detach. Keep the process alive for cleanup.
                    if (!isFinishing() && !isDestroyed()) recreate();
                    return true;
                }
            });
        }
        created = true;
        if (savedInstanceState == null) {
            handleIntent(getIntent());
        } else {
            pendingPath = normalizeRestoredAppPath(savedInstanceState.getString(PENDING_APP_LINK));
            ArrayList<String> ids = savedInstanceState.getStringArrayList(PENDING_FILE_BATCH_IDS);
            if (ids != null) {
                for (String id : ids) IncomingFilePlugin.resumeIfProcessRecreated(this, getIntent(), id);
            }
        }
    }

    @Override
    public void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (pendingPath != null) outState.putString(PENDING_APP_LINK, pendingPath);
        ArrayList<String> ids = IncomingFilePlugin.saveBatchIds(this);
        if (!ids.isEmpty()) outState.putStringArrayList(PENDING_FILE_BATCH_IDS, ids);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // BridgeActivity.load() also calls onNewIntent(getIntent()) inside super.onCreate().
        if (!created) return;
        setIntent(intent);
        handleIntent(intent);
    }

    @Override
    public void onDestroy() {
        created = false;
        pendingPath = null;
        invalidateDelivery();
        super.onDestroy();
    }

    private void invalidateDelivery() {
        linkGeneration++;
        if (linkPort != null) {
            linkPort.close();
            linkPort = null;
        }
    }

    // Preserve all 128 bits in 22 characters so 32 IDs fit under 2 KiB even in a UTF-16 Parcel.
    static String newFileBatchId() {
        UUID id = UUID.randomUUID();
        byte[] bytes = ByteBuffer.allocate(16)
            .putLong(id.getMostSignificantBits()).putLong(id.getLeastSignificantBits()).array();
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private void handleIntent(Intent intent) {
        IncomingFilePlugin.enqueueFromIntent(this, intent, newFileBatchId());
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        String path = appLinkPath(intent.getDataString());
        if (path == null) return;
        invalidateDelivery();
        pendingPath = path;
        if (pageLoaded) deliverPendingLink(bridge.getWebView());
    }

    private void deliverPendingLink(WebView webView) {
        if (pendingPath == null || linkPort != null) return;
        int generation = ++linkGeneration;
        webView.evaluateJavascript(INSTALL_LINK_LISTENER, result -> {
            if (generation != linkGeneration) return;
            if (!"true".equals(result)) {
                Log.w("VeloTrace", "Could not install app link listener");
                return;
            }
            WebMessagePort[] channel = webView.createWebMessageChannel();
            linkPort = channel[0];
            linkPort.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                @Override
                public void onMessage(WebMessagePort port, WebMessage message) {
                    if (generation != linkGeneration) return;
                    invalidateDelivery();
                    if ("delivered".equals(message.getData())) pendingPath = null;
                    else Log.w("VeloTrace", "App link navigation failed");
                }
            });
            webView.postWebMessage(
                new WebMessage(pendingPath, new WebMessagePort[] { channel[1] }), Uri.parse(bridge.getLocalUrl())
            );
        });
    }

    static String normalizeRestoredAppPath(String saved) {
        if (saved == null) return null;
        try {
            return normalizeAppPath(saved);
        } catch (IllegalArgumentException | CharacterCodingException invalidPath) {
            return null;
        }
    }

    static String appLinkPath(String link) {
        if (link == null) return null;
        try {
            URI url = URI.create(link);
            if (!"velotrace".equalsIgnoreCase(url.getScheme()) || !"open".equalsIgnoreCase(url.getRawAuthority())) {
                return null;
            }
            String query = url.getRawQuery();
            if (query == null) return null;
            for (String parameter : query.replace('+', ' ').split("&")) {
                String[] pair = parameter.split("=", 2);
                if ("path".equals(percentDecode(pair[0]))) {
                    return pair.length == 2 ? normalizeAppPath(percentDecode(pair[1])) : null;
                }
            }
        } catch (IllegalArgumentException | CharacterCodingException invalidLink) {
            return null;
        }
        return null;
    }

    // URLDecoder replaces malformed UTF-8 and treats '+' as a space even in a pathname.
    private static String percentDecode(String text) throws CharacterCodingException {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        int count = 0;
        for (int i = 0; i < bytes.length; i++) {
            if (bytes[i] != '%') {
                bytes[count++] = bytes[i];
                continue;
            }
            if (i + 2 >= bytes.length) throw new IllegalArgumentException("Incomplete escape");
            int high = Character.digit(bytes[++i], 16);
            int low = Character.digit(bytes[++i], 16);
            if (high < 0 || low < 0) throw new IllegalArgumentException("Invalid escape");
            bytes[count++] = (byte) (high * 16 + low);
        }
        return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes, 0, count)).toString();
    }

    private static boolean isAppPath(String value) {
        return value.startsWith("/") && !value.startsWith("//") && !value.contains("\\")
            && value.chars().noneMatch(c -> c < 32 || c == 127);
    }

    private static boolean isApi(String pathname) {
        String lower = pathname.toLowerCase(Locale.ROOT);
        return lower.equals("/api") || lower.startsWith("/api/");
    }

    private static URI resolveAppPath(String path, boolean decoded) {
        String pathname = path.split("[?#]", 2)[0];
        // Browser URLs treat %2e as a dot segment. URI.normalize() misses it and collapses empty segments.
        if (pathname.replaceAll("%2[eE]", ".").contains("..")) throw new IllegalArgumentException("Invalid app path");
        String clean = pathname.replaceAll("(?<=/)(?:\\.|%2[eE])(?:/|$)", "") + path.substring(pathname.length());
        if (!isAppPath(clean)) throw new IllegalArgumentException("Invalid app path");
        if (decoded) clean = clean.replace("%", "%25");
        URI url = APP_BASE.resolve(clean.replace(" ", "%20").replace("\"", "%22"));
        if (!APP_BASE.getScheme().equals(url.getScheme()) || !APP_BASE.getRawAuthority().equals(url.getRawAuthority())) {
            throw new IllegalArgumentException("Invalid app origin");
        }
        return url;
    }

    private static String normalizeAppPath(String path) throws CharacterCodingException {
        URI normalized = resolveAppPath(path, false);
        String decoded = percentDecode(normalized.getRawPath());
        if (decoded.contains("..")) return null;
        URI renormalized = resolveAppPath(decoded, true);
        if (isApi(normalized.getRawPath()) || isApi(decoded) || isApi(renormalized.getRawPath())) return null;
        return normalized.toASCIIString().substring(APP_BASE.toString().length());
    }
}
