# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
# The system-bar bridge is reached only from JavaScript, so R8 sees no caller
# and is free to strip it from the release build — the one build the pipeline
# signs. The platform's own `proguard-android-optimize.txt` carries an
# equivalent rule for `@JavascriptInterface`, but relying on it means finding
# out from a signed APK if it ever changes.
-keepclassmembers class me.lmdr.guaita.MainActivity$SystemBars {
    @android.webkit.JavascriptInterface <methods>;
}
