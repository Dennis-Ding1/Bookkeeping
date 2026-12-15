package com.coupleledger.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkUpdaterPlugin.class); // 应用内更新
        registerPlugin(LedgerWidgetPlugin.class); // 桌面小组件
        registerPlugin(SecureStorePlugin.class); // 云端备份的 token 和密钥
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
