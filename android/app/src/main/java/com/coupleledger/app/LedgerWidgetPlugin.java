package com.coupleledger.app;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** App 每次改了账，把本月的汇总交给桌面小组件 */
@CapacitorPlugin(name = "LedgerWidget")
public class LedgerWidgetPlugin extends Plugin {

    @PluginMethod
    public void update(PluginCall call) {
        LedgerWidgets.save(getContext(), call.getData().toString());
        call.resolve();
    }
}
