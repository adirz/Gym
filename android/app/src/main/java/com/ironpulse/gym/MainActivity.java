package com.ironpulse.gym;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DatabaseFilePlugin.class);
        super.onCreate(savedInstanceState);

        // Back closes what is open in the app first (src/components/backButton.ts). When nothing is,
        // the app goes to the background instead of closing, so a running workout is still there.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript(
                    "Boolean(window.ironpulseBack && window.ironpulseBack())",
                    handled -> {
                        if (!"true".equals(handled)) moveTaskToBack(true);
                    }
                );
            }
        });
    }
}
