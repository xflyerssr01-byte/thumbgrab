package com.thumbgrab.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CommentHarvesterPlugin.class);
        registerPlugin(AudioTranscribePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
