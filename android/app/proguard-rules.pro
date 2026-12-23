# Keep JNI entrypoints and callback interfaces invoked from libprisme_jni.so
-keep class dev.prisme.concord.ConcordNative { *; }
-keep interface dev.prisme.concord.ConcordNative$PlatformHostCallback { *; }
-keep interface dev.prisme.concord.ConcordNative$RpcMessageCallback { *; }
-keep class * implements dev.prisme.concord.ConcordNative$PlatformHostCallback { *; }
-keep class * implements dev.prisme.concord.ConcordNative$RpcMessageCallback { *; }

# Keep @JavascriptInterface methods exposed to WebView
-keepclassmembers class dev.prisme.concord.PrismeConcordBridge {
    @android.webkit.JavascriptInterface <methods>;
}
