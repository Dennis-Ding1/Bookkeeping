package com.coupleledger.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkUpdaterPlugin.class); // 应用内更新
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
