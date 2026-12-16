import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "dev.shield.android"
    // Newest final SDK (API 37.2, which the Android 18 beta builds on). The
    // Android 18 beta SDK (preview "DEV") would lock the APK to devices that
    // report that codename; switch once the Pixel's codename is checked.
    compileSdk {
        version = release(37) {
            minorApiLevel = 2
        }
    }

    defaultConfig {
        applicationId = "dev.shield.android"
        minSdk {
            version = release(36)
        }
        targetSdk {
            version = release(37)
        }
        versionCode = 4
        versionName = "0.5.2"
    }

    // The release key lives outside the repo: SHIELD_KEYSTORE_PROPERTIES, or
    // ~/.shield-android/keystore.properties (storeFile, storePassword,
    // keyAlias, keyPassword). Without it, release builds use the debug key.
    val keystoreProps = (System.getenv("SHIELD_KEYSTORE_PROPERTIES")?.let(::File)
        ?: File(System.getProperty("user.home"), ".shield-android/keystore.properties"))
        .takeIf { it.isFile }
        ?.let { f -> Properties().apply { f.inputStream().use(::load) } }
    signingConfigs {
        if (keystoreProps != null) {
            create("release") {
                storeFile = File(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
            // Phones on Android 16 are 64-bit ARM. The phone-model runtime's
            // native code is ~20 MB for each kind, so only that one.
            ndk { abiFilters += "arm64-v8a" }
        }
        debug {
            // And the emulator's, for testing
            ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
        }
        // Release code for the :benchmark module: shrunk and optimised like
        // release, but debug-signed and profileable. Its own app id, so it
        // installs beside the real app and never touches its pairing.
        create("benchmark") {
            initWith(getByName("release"))
            applicationIdSuffix = ".bench"
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += "release"
            isProfileable = true
            proguardFiles("benchmark-rules.pro")
            ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
        }
    }

    buildFeatures {
        compose = true
    }

    testOptions {
        unitTests.all {
            // The shared protocol samples, also checked by the desktop tests
            it.systemProperty("shield.protocolDir", rootProject.projectDir.parentFile.resolve("protocol").absolutePath)
        }
    }
}

kotlin {
    jvmToolchain(21)
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.compose.ui.tooling.preview)
    debugImplementation(libs.compose.ui.tooling)

    implementation(libs.core.ktx)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.lifecycle.viewmodel.navigation3)
    implementation(libs.navigation3.runtime)
    implementation(libs.navigation3.ui)
    implementation(libs.coroutines.android)
    implementation(libs.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.datastore.preferences)
    implementation(libs.code.scanner)
    implementation(libs.zxing.core)
    implementation(libs.graphics.shapes)
    implementation(libs.markdown.m3)
    implementation(libs.markdown.code)
    // Models on the phone, for people without a PC. Not its Play model
    // delivery (models come from Hugging Face): that pulls in WorkManager,
    // which starts itself at launch and, shrunk, crashed it.
    implementation(libs.litertlm.android) {
        exclude(group = "com.google.android.play", module = "ai-delivery")
    }
    // Installs the baseline profile (src/main/baseline-prof.txt) on sideloaded APKs too
    implementation(libs.profileinstaller)

    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)
}
