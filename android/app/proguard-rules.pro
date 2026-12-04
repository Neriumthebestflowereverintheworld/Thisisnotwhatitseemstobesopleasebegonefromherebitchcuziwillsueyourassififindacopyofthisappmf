# Keep the WebView JavaScript bridge: method names are looked up by the
# renderer and cannot be renamed.
-keepattributes JavascriptInterface,Annotation,Signature,InnerClasses,EnclosingMethod
-keepclassmembers class app.neritium.android.NeritiumBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class app.neritium.android.NeritiumBridge { *; }

# Android instantiates these from the manifest and Media3 resolves the
# session service by class name.
-keep class app.neritium.android.MainActivity { *; }
-keep class app.neritium.android.NeritiumApplication { *; }
-keep class app.neritium.android.PlaybackService { *; }

# Media3 uses reflection internally for session commands and players.
-keep class androidx.media3.** { *; }
-dontwarn androidx.media3.**

# Strip debug logging from release builds.
-assumenosideeffects class android.util.Log {
    public static *** d(...);
    public static *** v(...);
    public static *** i(...);
    public static *** w(...);
    public static *** e(...);
}

# Move renamed classes into one synthetic package so the remaining package
# structure does not describe the app.
-repackageclasses 'x'
-allowaccessmodification
