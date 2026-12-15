package io.github.mihulejiang.velotrace;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final URI APP_BASE = URI.create("http://127.0.0.1");
    private final Handler linkHandler = new Handler(Looper.getMainLooper());
    private boolean created;
    private String pendingPath;
    private long linkDeadline;
    private int linkGeneration;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SystemThemePlugin.class);
        registerPlugin(LocalStoragePlugin.class);
        registerPlugin(VideoExportPlugin.class);
        registerPlugin(IncomingFilePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        created = true;
        if (savedInstanceState == null) handleIntent(getIntent());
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
        linkGeneration++;
        linkHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    private void handleIntent(Intent intent) {
        IncomingFilePlugin.enqueueFromIntent(this, intent);
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        String path = appLinkPath(intent.getDataString());
        if (path == null) return;
        pendingPath = path;
        linkDeadline = SystemClock.elapsedRealtime() + 10_000;
        linkHandler.removeCallbacksAndMessages(null);
        drainAppLink(++linkGeneration);
    }

    private void drainAppLink(int generation) {
        if (generation != linkGeneration) return;
        if (SystemClock.elapsedRealtime() >= linkDeadline || bridge == null) {
            pendingPath = null;
            return;
        }
        String script = "((targetPath) => {"
            + "if (location.protocol === 'about:' || document.readyState === 'loading') return '0';"
            + "const root = document.getElementById('app');"
            + "const router = root && root.__vue_app__ && root.__vue_app__.config && "
            + "root.__vue_app__.config.globalProperties && root.__vue_app__.config.globalProperties.$router;"
            + "if (!router || typeof router.push !== 'function' || typeof router.isReady !== 'function') return '0';"
            + "router.isReady().then(() => router.push(targetPath)).catch(() => {});"
            + "return '1'; })(" + JSONObject.quote(pendingPath) + ")";
        bridge.getWebView().evaluateJavascript(script, result -> {
            if (generation != linkGeneration) return;
            if ("\"1\"".equals(result)) pendingPath = null;
            else linkHandler.postDelayed(() -> drainAppLink(generation), 50);
        });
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
