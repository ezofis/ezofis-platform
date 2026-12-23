package com.ezofis.mobile;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(EzofisSocialAuthPlugin.class);
        registerPlugin(EzofisFilesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
