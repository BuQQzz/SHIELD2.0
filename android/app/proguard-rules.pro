# kotlinx.serialization keeps its generated serializers through its own consumer rules.

# Google's code scanner (pairing QR) builds its parts by reflection through
# ML Kit's component registrars. Shrunk, GmsBarcodeScanning.getClient crashed
# on tap (the debug build was fine), so keep ML Kit and its registrars whole.
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_code_scanner.** { *; }
-keep class * implements com.google.firebase.components.ComponentRegistrar { *; }
