# kotlinx.serialization keeps its generated serializers through its own consumer rules.

# Google's code scanner (pairing QR) builds its parts by reflection through
# ML Kit's component registrars. Shrunk, GmsBarcodeScanning.getClient crashed
# on tap (the debug build was fine), so keep ML Kit and its registrars whole.
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_code_scanner.** { *; }
-keep class * implements com.google.firebase.components.ComponentRegistrar { *; }

# LiteRT-LM (models on the phone) ships no rules of its own, and its native
# code calls back into its Kotlin classes by name (message callbacks,
# benchmark info). Renamed or stripped, replies never arrive.
-keep class com.google.ai.edge.litertlm.** { *; }
-keep class com.google.ai.edge.litert.** { *; }
# Its Play model delivery (AiPackModelProvider) is left out of the app: see build.gradle.kts
-dontwarn com.google.android.play.**
