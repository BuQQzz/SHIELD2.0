plugins {
    alias(libs.plugins.android.test)
}

// Startup and frame-timing benchmarks for :app, and the generator for its
// baseline profile. Runs against the stand-in desktop in bench-desktop.mts;
// see README.md.
android {
    namespace = "dev.shield.android.benchmark"
    compileSdk {
        version = release(37) {
            minorApiLevel = 2
        }
    }

    defaultConfig {
        minSdk {
            version = release(36)
        }
        targetSdk {
            version = release(37)
        }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // The emulator is good enough to collect the profile; its timings
        // aren't real, so measure on a phone
        testInstrumentationRunnerArguments["androidx.benchmark.suppressErrors"] = "EMULATOR"
    }

    buildTypes {
        // Matches the app's benchmark build type (release code, debug key)
        create("benchmark") {
            isDebuggable = true
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += "release"
        }
    }

    targetProjectPath = ":app"
    experimentalProperties["android.experimental.self-instrumenting"] = true
}

kotlin {
    jvmToolchain(21)
}

androidComponents {
    beforeVariants(selector().all()) { it.enable = it.buildType == "benchmark" }
}

dependencies {
    implementation(libs.benchmark.macro)
    implementation(libs.uiautomator)
    implementation(libs.androidx.test.junit)
}
