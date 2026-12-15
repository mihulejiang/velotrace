package io.github.mihulejiang.velotrace;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SystemThemePlugin.class);
        registerPlugin(LocalStoragePlugin.class);
        registerPlugin(VideoExportPlugin.class);
        registerPlugin(IncomingFilePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        IncomingFilePlugin.enqueueFromIntent(this, getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        IncomingFilePlugin.enqueueFromIntent(this, intent);
    }
}
