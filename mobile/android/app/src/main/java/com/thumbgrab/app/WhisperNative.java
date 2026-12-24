package com.thumbgrab.app;

import android.os.Build;
import android.util.Log;

import java.io.BufferedReader;
import java.io.FileReader;

/**
 * JNI bridge to whisper.cpp (C++), adapted from the upstream
 * examples/whisper.android LibWhisper loader logic: pick the optimized
 * native library variant for the CPU, fall back to the default build.
 */
public class WhisperNative {

    private static final String TAG = "ThumbGrabWhisper";
    private static boolean loaded = false;

    public static synchronized void loadLibrary() {
        if (loaded) return;
        String abi = Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "";
        boolean loadVfpv4 = false;
        boolean loadV8fp16 = false;
        if ("armeabi-v7a".equals(abi)) {
            String cpuInfo = cpuInfo();
            if (cpuInfo != null && cpuInfo.contains("vfpv4")) loadVfpv4 = true;
        } else if ("arm64-v8a".equals(abi)) {
            String cpuInfo = cpuInfo();
            if (cpuInfo != null && cpuInfo.contains("fphp")) loadV8fp16 = true;
        }
        try {
            if (loadVfpv4) {
                System.loadLibrary("whisper_vfpv4");
            } else if (loadV8fp16) {
                System.loadLibrary("whisper_v8fp16_va");
            } else {
                System.loadLibrary("whisper");
            }
        } catch (Throwable t) {
            // Last resort: try the plain library name.
            System.loadLibrary("whisper");
        }
        loaded = true;
        Log.i(TAG, "Loaded whisper native library (abi=" + abi + ")");
    }

    private static String cpuInfo() {
        try (BufferedReader reader = new BufferedReader(new FileReader("/proc/cpuinfo"))) {
            StringBuilder sb = new StringBuilder();
            String line;
            int lines = 0;
            while ((line = reader.readLine()) != null && lines < 200) {
                sb.append(line).append('\n');
                lines++;
            }
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }

    public static native long initContext(String modelPath);
    public static native void freeContext(long contextPtr);
    public static native int fullTranscribe(long contextPtr, int numThreads, float[] audioData, String language);
    public static native int getTextSegmentCount(long contextPtr);
    public static native String getTextSegment(long contextPtr, int index);
    public static native long getTextSegmentT0(long contextPtr, int index);
    public static native long getTextSegmentT1(long contextPtr, int index);
}
