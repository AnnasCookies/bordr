import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// `bun run apk` passes a folder outside the repository that holds a keystore it
// generated on this machine. Without it (Android Studio, a bare `./gradlew`)
// the release build is signed with the SDK's debug key, so it still installs.
val signingDir = providers.gradleProperty("bordr.signingDir").orNull

android {
    namespace = "dev.bordr.app"
    compileSdk = 36
    // Named so the build uses the tools the pinned image ships instead of
    // trying to download whichever version the plugin prefers.
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "dev.bordr.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }

    // The Android plugin only creates unit-test tasks for one build type. Naming
    // the release type means the tests run against the code that ships, and
    // `bun run apk` compiles one variant instead of two.
    testBuildType = "release"

    signingConfigs {
        if (signingDir != null) {
            create("local") {
                val properties = Properties()
                file("$signingDir/signing.properties").inputStream().use(properties::load)
                storeFile = file("$signingDir/${properties.getProperty("storeFile")}")
                storePassword = properties.getProperty("storePassword")
                keyAlias = properties.getProperty("keyAlias")
                keyPassword = properties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            // Left unshrunk: the APK is sideloaded, not size-budgeted, and an
            // unshrunk build cannot lose a class a widget needs at runtime.
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("local") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                // The widget images are drawn by Robolectric's real renderer,
                // so rounded corners and clipping match a device.
                it.systemProperty("robolectric.pixelCopyRenderMode", "hardware")
                it.systemProperty("roborazzi.test.record", "true")
                it.maxHeapSize = "1536m"
            }
        }
    }

    lint {
        checkReleaseBuilds = false
    }
}

dependencies {
    implementation(libs.glance.appwidget)
    implementation(libs.work.runtime)
    implementation(libs.serialization.json)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.androidx.test.core)
}
