import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
    id("com.google.gms.google-services")
    id("com.google.firebase.crashlytics")
}

// Release signing comes from android/key.properties (never committed):
//   storeFile=/path/to/upload-keystore.jks
//   storePassword=…  keyAlias=upload  keyPassword=…
// CI writes it from secrets. Without it, release builds fall back to the
// debug key so `flutter run --release` still works on a laptop.
val keyProperties = Properties().apply {
    val f = rootProject.file("key.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

// Firebase settings come from app/google-services.json, one Firebase project per
// stage, never committed (CI writes it from the stage's FIREBASE_* variables), so
// development and production crash reports never mix. Without the file the build
// works, Firebase stays off, and nothing is uploaded.
val firebaseConfigured = file("google-services.json").exists()

googleServices {
    missingGoogleServicesStrategy =
        com.google.gms.googleservices.GoogleServicesPlugin.MissingGoogleServicesStrategy.IGNORE
}

android {
    namespace = "lk.payandsave.pay_and_save"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "lk.payandsave.pay_and_save"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (keyProperties.containsKey("storeFile")) {
            create("release") {
                storeFile = file(keyProperties.getProperty("storeFile"))
                storePassword = keyProperties.getProperty("storePassword")
                keyAlias = keyProperties.getProperty("keyAlias")
                keyPassword = keyProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
            isMinifyEnabled = true
            isShrinkResources = true
            configure<com.google.firebase.crashlytics.buildtools.gradle.CrashlyticsExtension> {
                // readable Java/Kotlin and native stacks; only when Firebase is configured
                // -PcrashlyticsUpload=false builds a configured app without uploading (local checks)
                val upload = firebaseConfigured && project.findProperty("crashlyticsUpload") != "false"
                mappingFileUploadEnabled = upload
                nativeSymbolUploadEnabled = upload
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    // Native (C/C++) crashes, e.g. in the Flutter engine or SQLite.
    implementation(platform("com.google.firebase:firebase-bom:35.1.0"))
    implementation("com.google.firebase:firebase-crashlytics-ndk")
}
