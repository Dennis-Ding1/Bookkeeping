package com.coupleledger.app;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;

/** 桌面小组件 4x1：个人账本的两个数 + 两个按钮 */
public class MineWidgetSmall extends AppWidgetProvider {

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        mgr.updateAppWidget(ids, LedgerWidgets.mineViews(ctx, true));
    }
}
