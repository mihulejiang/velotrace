package io.github.mihulejiang.velotrace;

import android.content.res.Configuration;
import android.graphics.Color;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Keeps the Android window background behind padded system bars aligned with
 * the in-app light/dark theme on WebView versions (< 140) that do not pass
 * safe-area insets directly to CSS.
 */
@CapacitorPlugin(name = "SystemTheme")
public class SystemThemePlugin extends Plugin {

    private static final int DARK_BACKGROUND = 0xFF111311;
    private static final int LIGHT_BACKGROUND = 0xFFF3F2ED;

    private Integer currentBackground = null;

    @PluginMethod
    public void setBackground(final PluginCall call) {
        boolean dark = call.getBoolean("dark", true);
        int color = parseColor(call.getString("color"), dark ? DARK_BACKGROUND : LIGHT_BACKGROUND);
        currentBackground = color;
        applyBackground(color);
        call.resolve();
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        if (currentBackground != null) {
            applyBackground(currentBackground);
        }
    }

    private void applyBackground(int color) {
        getBridge().executeOnMainThread(() -> {
            getActivity().getWindow().getDecorView().setBackgroundColor(color);
            if (getBridge().getWebView() != null) {
                getBridge().getWebView().setBackgroundColor(color);
            }
        });
    }

    private static int parseColor(String value, int fallback) {
        if (value == null || value.isEmpty()) {
            return fallback;
        }
        try {
            return Color.parseColor(value);
        } catch (IllegalArgumentException ignored) {
            return fallback;
        }
    }
}
