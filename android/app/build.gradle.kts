import java.util.Properties

plugins {
    id("com.android.application")
    // android.builtInKotlin=false in gradle.properties opts out of AGP 9's
    // built-in Kotlin (see that file for why) — this plugin is required
    // again under that opt-out, same as pre-AGP-9.
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
    id("com.google.gms.google-services")
}

// Load keystore properties from local file (not committed to git)
val keystorePropertiesFile = rootProject.file("keystore.properties")
val keystoreProperties = Properties()
if (keystorePropertiesFile.exists()) {
    keystoreProperties.load(keystorePropertiesFile.inputStream())
}

// Install lifecycle endpoint and per-app ingest key (see defaultConfig). The key never goes in the repo.
val lifecycleBaseUrl = (project.findProperty("lifecycleBaseUrl") as String?)
    ?: "https://shufmkocfnjnlwshqrue.supabase.co/functions/v1/lifecycle"
val lifecycleAppKey = ((project.findProperty("lifecycleAppKey") ?: project.findProperty("readaloudLifecycleKey")) as String?).orEmpty()
if (lifecycleAppKey.isBlank() &&
    gradle.startParameter.taskNames.any { it.contains("ReaderRelease", ignoreCase = true) || it.endsWith("Release") && !it.contains("Voice", ignoreCase = true) }
) {
    throw GradleException(
        "Reader release builds ship the install lifecycle ON and need its ingest key: add readaloudLifecycleKey to " +
            "~/.gradle/gradle.properties (Keychain item LIFECYCLE_KEY_READALOUD) or pass -PlifecycleAppKey."
    )
}

android {
    namespace = "com.listenai"
    compileSdk = 36

    testOptions {
        unitTests {
            // RealtimeTTSServiceTest exercises org.json.JSONObject (request/response bodies) on
            // the plain-JVM unit test classpath, where the Android SDK's org.json is a stub that
            // throws "not mocked" by default. Return safe defaults instead so JSONObject actually
            // works in unit tests, matching the real behavior since none of these codepaths rely
            // on org.json's platform-specific quirks.
            isReturnDefaultValues = true
        }
    }

    defaultConfig {
        applicationId = "com.listenai"
        minSdk = 26
        targetSdk = 36
        versionCode = 129
        versionName = "2.15.16"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        // Default speech source. true = the ReadAloud API (Piper on CPU) is tried first; false = the on-device model /
        // the phone's engine first. A remote value from GET /api/config (tts.apiEnabled) overrides this at run time,
        // so the default can be flipped without a release. `-PttsApiDefault=false` builds an on-device-first variant.
        val ttsApiDefault = (project.findProperty("ttsApiDefault") as String?) ?: "true"
        buildConfigField("boolean", "TTS_API_DEFAULT", ttsApiDefault)
        // Same, for the ReadAloud system TTS engine (speech for other apps). OFF by default: text other apps ask the
        // engine to speak (including what screen readers read aloud) must not leave the phone until there is an
        // explicit in-app opt-in. See docs/tts-sources.md. `-PttsEngineApiDefault=true` is for local benchmarks only.
        buildConfigField("boolean", "TTS_ENGINE_API_DEFAULT", (project.findProperty("ttsEngineApiDefault") as String?) ?: "false")
        // Install lifecycle (daily heartbeat) and feedback prompts. Runs only when ALL of these hold: the switch (local
        // override, else the remote `lifecycle.enabled` from GET /api/config, else LIFECYCLE_DEFAULT), a base URL and key,
        // and the user's analytics opt-in. Owner 2026-12-18: ON in release builds (see buildTypes below); debug builds stay
        // OFF unless built with `-PlifecycleDefault=true`, and then report their version as "<version>-debug".
        // The endpoint is public. The per-app key is a write-only ingest key kept out of the repo:
        // `readaloudLifecycleKey` in ~/.gradle/gradle.properties (or `-PlifecycleAppKey`). A release build without it fails.
        buildConfigField("String", "LIFECYCLE_BASE_URL", "\"$lifecycleBaseUrl\"")
        buildConfigField("String", "LIFECYCLE_APP_KEY", "\"$lifecycleAppKey\"")
        vectorDrawables {
            useSupportLibrary = true
        }

        ndk {
            // The prebuilt libespeak-ng.so (voice flavor only) is arm64-v8a only. Limit
            // our native build to the same ABI.
            abiFilters += listOf("arm64-v8a")
        }

        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_shared")
            }
        }
    }

    // 2026-06-23: two product flavors out of the same codebase.
    //   reader — the full ReadAloud AI ebook reader (default; ships as
    //            com.listenai, current Play listing).
    //   voice  — a standalone TTS engine app (com.listenai.voice). Same
    //            APK content (the reader code is dead code from this
    //            flavor's perspective) but launches into the system TTS
    //            voice picker instead of the reader.
    //
    // This is the cheap path to a separate Play listing for the BVI
    // audience. Real source-set stripping comes later as Option B/C.
    flavorDimensions += "product"
    productFlavors {
        create("reader") {
            dimension = "product"
            // Inherits the default applicationId "com.listenai".
        }
        create("voice") {
            dimension = "product"
            applicationIdSuffix = ".voice"
            versionNameSuffix = "-voice"
            manifestPlaceholders["appNameOverride"] = "ReadAloud Voice"
            // eSpeak NG is GPL-3.0. It, its JNI bridge and the system TTS engine are built into this
            // flavor only; the reader flavor ships none of it. See android/GPL.md.
            externalNativeBuild {
                cmake {
                    arguments += listOf("-DESPEAK_BUILD=ON")
                }
            }
        }
    }

    externalNativeBuild {
        cmake {
            path = file("src/voice/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    signingConfigs {
        create("release") {
            if (keystorePropertiesFile.exists()) {
                storeFile = file(keystoreProperties["storeFile"] as String)
                storePassword = keystoreProperties["storePassword"] as String
                keyAlias = keystoreProperties["keyAlias"] as String
                keyPassword = keystoreProperties["keyPassword"] as String
            }
        }
    }

    buildTypes {
        release {
            // R8: shrink, optimize and obfuscate (Play flags unobfuscated DEX). mapping.txt rides in the AAB.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("release")
            buildConfigField("boolean", "LIFECYCLE_DEFAULT", (project.findProperty("lifecycleDefault") as String?) ?: "true")
            buildConfigField("String", "LIFECYCLE_VERSION", "\"${defaultConfig.versionName}\"")
        }
        debug {
            isMinifyEnabled = false
            buildConfigField("boolean", "LIFECYCLE_DEFAULT", (project.findProperty("lifecycleDefault") as String?) ?: "false")
            buildConfigField("String", "LIFECYCLE_VERSION", "\"${defaultConfig.versionName}-debug\"")
            // `-PsideBySide` installs the debug build next to the production app (com.listenai.debug / com.listenai.voice.debug)
            // instead of over it. Voice-flavor builds only: the reader flavor's google-services.json has no client for it.
            if (project.hasProperty("sideBySide")) applicationIdSuffix = ".debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
        // 16 KB page-size support — required by Google Play for new uploads.
        // We don't ship any of our own NDK libs but we want to keep
        // legacy packaging off so AGP doesn't fall back to the 4 KB path
        // for any AAR-bundled .so we pull in.
        jniLibs {
            useLegacyPackaging = false
        }
    }

    // Keep every language in the bundle so the in-app language picker (and the Android 13+ per-app language setting) can
    // switch to a language other than the phone's languages without falling back to English. With language splits on,
    // Play delivers only the phone's languages.
    bundle {
        language {
            enableSplit = false
        }
    }
}

// Replaces the deprecated android { kotlinOptions { jvmTarget = "17" } }
// block — that API is a hard compile error under AGP 9's Kotlin DSL script
// compilation, not just a warning.
kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    // ONNX Runtime for on-device Kokoro TTS inference (Android v2 path).
    // Use `onnxruntime-android` ≥ 1.22.0 — earlier 1.20.x and 1.21.x ship
    // `libonnxruntime.so` 16 KB-aligned but the JNI bridge
    // `libonnxruntime4j_jni.so` is still 4 KB-aligned, which trips the
    // Android PageSizeMismatchDialog on 16 KB-page devices (Pixel 9 family)
    // and blocks Play Store uploads. 1.22.0 is the first release that
    // ships *both* .so files 16 KB-aligned.
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.22.0")

    // WorkManager — used to run the ~80 MB Kokoro model download as a
    // foreground-promoted background task so it survives app
    // backgrounding, process death, network changes, and screen-off.
    implementation("androidx.work:work-runtime-ktx:2.9.1")

    // Core Android
    implementation("androidx.core:core-ktx:1.12.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.7.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.7.0")
    implementation("androidx.activity:activity-compose:1.8.2")

    // Compose BOM
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.animation:animation")
    // Home-screen widget
    implementation("androidx.glance:glance-appwidget:1.0.0")

    // Navigation
    implementation("androidx.navigation:navigation-compose:2.7.6")

    // Dependency Injection - Koin
    implementation("io.insert-koin:koin-android:3.5.3")
    implementation("io.insert-koin:koin-androidx-compose:3.5.3")

    // Networking - Retrofit & OkHttp
    implementation("com.squareup.retrofit2:retrofit:2.9.0")
    implementation("com.squareup.retrofit2:converter-gson:2.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.squareup.okhttp3:logging-interceptor:4.12.0")

    // Media3 - ExoPlayer
    implementation("androidx.media3:media3-exoplayer:1.2.1")
    implementation("androidx.media3:media3-session:1.2.1")
    implementation("androidx.media3:media3-ui:1.2.1")

    // Room Database
    implementation("androidx.room:room-runtime:2.8.4")
    implementation("androidx.room:room-ktx:2.8.4")
    ksp("androidx.room:room-compiler:2.8.4")

    // DataStore Preferences
    implementation("androidx.datastore:datastore-preferences:1.0.0")

    // PDF parsing
    implementation("com.tom-roush:pdfbox-android:2.0.27.0")

    // EPUB parsing
    implementation("com.positiondev.epublib:epublib-core:3.1") {
        exclude(group = "xmlpull")
        // kxml2 bundles its own org.xmlpull.v1 classes, which clash with the framework's
        // (R8: "Library class XmlResourceParser implements program class XmlPullParser").
        // epublib only needs the org.xmlpull API, which Android provides.
        exclude(group = "net.sf.kxml")
        exclude(group = "org.slf4j")
    }
    implementation("org.slf4j:slf4j-android:1.7.25")

    // HTML parsing
    implementation("org.jsoup:jsoup:1.17.2")

    // Image loading
    implementation("io.coil-kt:coil-compose:2.5.0")

    // Coroutines
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")

    // Google Sign-In / Auth
    implementation("com.google.android.gms:play-services-auth:21.0.0")

    // ML Kit Text Recognition — used by the Read Text screen for on-device OCR. All five script models are the
    // Play-services-hosted variants: the model is downloaded by Play Services the first time a script is used and
    // shared across apps, so the APK grows by about 260 KB per script and architecture (the bundled variants would
    // add about 4 MB each; "Text recognition v2", developers.google.com/ml-kit/vision/text-recognition/v2/android).
    // These are the only scripts ML Kit offers: Latin (also Czech, Hungarian, Romanian, Turkish, Vietnamese,
    // Indonesian, Malay, Filipino, ...), Chinese, Japanese, Korean and Devanagari (Hindi). There is no Cyrillic, Greek,
    // Arabic or Thai model. No install-time download entry in the manifest: the models are fetched on first use.
    implementation("com.google.android.gms:play-services-mlkit-text-recognition:19.0.2")
    implementation("com.google.android.gms:play-services-mlkit-text-recognition-chinese:16.0.2")
    implementation("com.google.android.gms:play-services-mlkit-text-recognition-japanese:16.0.2")
    implementation("com.google.android.gms:play-services-mlkit-text-recognition-korean:16.0.2")
    implementation("com.google.android.gms:play-services-mlkit-text-recognition-devanagari:16.0.2")
    // On-device language id for imported content (bundled model, ~1 MB, no network).
    implementation("com.google.mlkit:language-id:17.0.6")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")

    // Google Play In-App Review
    implementation("com.google.android.play:review:2.0.1")
    implementation("com.google.android.play:review-ktx:2.0.1")

    // RevenueCat (In-App Purchases & Subscriptions)
    implementation("com.revenuecat.purchases:purchases:9.22.2")
    implementation("com.revenuecat.purchases:purchases-ui:9.22.2")

    // PaywallKit
    implementation(project(":paywallkit"))
    implementation(project(":crosspromokit"))

    // RatingKit
    implementation(project(":ratingkit"))
    implementation(project(":whatsnew")) // changelog card + update prompt (RatingKit-Android repo)
    implementation(project(":enjoy")) // "Enjoying ReadAloud AI?" feedback question (RatingKit-Android repo)

    // UserSignalKit (feedback prompts at risk moments; reader flavor only in practice, see ListenAIApplication)
    implementation(project(":usersignal"))

    // Chrome Custom Tabs for OAuth
    implementation("androidx.browser:browser:1.8.0")

    // Security (for encrypted preferences)
    implementation("androidx.security:security-crypto:1.1.0-alpha06")

    // Testing
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.7.3")
    // Real org.json for plain-JVM unit tests (the Android SDK's copy is a "not mocked" stub, which
    // isReturnDefaultValues turns into silent nulls). Used by the voice cloning client tests.
    testImplementation("org.json:json:20231013")
    // Pinned to 5.0.0-alpha.14 (not the app's own 4.12.0 okhttp dep) because some other
    // dependency in this project forces okhttp up to 5.0.0-alpha.14 project-wide; mockwebserver
    // 4.12.0 links against okhttp3.internal.Util, which that version doesn't have, and fails at
    // test runtime with NoClassDefFoundError. Keep this in sync with whatever okhttp resolves to
    // (see `./gradlew :app:dependencies` for the winning version) if that ever changes.
    testImplementation("com.squareup.okhttp3:mockwebserver:5.0.0-alpha.14")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    // 3.5.1 reflects into InputManager.getInstance(), which newer Android versions
    // removed — every instrumented test failed at Espresso's idle-wait step before
    // running a single assertion. Bumped so instrumented tests can run at all here.
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
    androidTestImplementation(platform("androidx.compose:compose-bom:2024.12.01"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")

    // Debug
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")

    // Firebase Analytics. Collection is OFF until the user opts in (see AnalyticsConsent and the
    // firebase_analytics_collection_enabled meta-data in AndroidManifest.xml).
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-analytics")
}


// The voice flavor (com.listenai.voice) doesn't have a Firebase
// client entry in google-services.json — and the standalone TTS
// engine doesn't need Firebase Analytics anyway. Skip the
// process*GoogleServices task for any voice* variant so the build
// doesn't fail at config time.
afterEvaluate {
    tasks.matching {
        it.name.startsWith("processVoice") &&
            it.name.endsWith("GoogleServices")
    }.configureEach { enabled = false }
}
