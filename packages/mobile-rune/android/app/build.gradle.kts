// The Android shell of Stella on Rune. The engine (`libstella_mobile_engine.so`, Rust) and the
// JS bundle (`app.js`, fonts, assets) come from scripts/build-android.sh, which writes them
// under packages/mobile-rune/build/android/ and then runs this build.
plugins {
  id("com.android.application")
}

val generated = rootProject.file("../build/android")

// Release identity and signing come from outside the repo (scripts/build-android.sh --release sets
// them): Gradle properties `-Pstella.…` or the matching `STELLA_…` environment variables.
fun setting(property: String, env: String): String? =
  (providers.gradleProperty(property).orNull ?: providers.environmentVariable(env).orNull)?.trim()?.ifEmpty { null }

/** Play's listing (the React Native app's): an update must keep its application ID and upload key. */
val storeApplicationId = "com.fromyou.stella"
/** Development builds install beside the store app. */
val devApplicationId = "com.stella.rune.dev"
/** The highest version code the listing has had (the React Native app's last Android build). */
val lastStoreVersionCode = 30
val releaseVersionCode = setting("stella.versionCode", "STELLA_VERSION_CODE")?.toIntOrNull()
val releaseVersionName = setting("stella.versionName", "STELLA_VERSION_NAME")
val uploadStoreFile = setting("stella.upload.storeFile", "STELLA_UPLOAD_STORE_FILE")
val uploadStorePassword = setting("stella.upload.storePassword", "STELLA_UPLOAD_STORE_PASSWORD")
val uploadKeyAlias = setting("stella.upload.keyAlias", "STELLA_UPLOAD_KEY_ALIAS")
val uploadKeyPassword = setting("stella.upload.keyPassword", "STELLA_UPLOAD_KEY_PASSWORD") ?: uploadStorePassword
val releaseProblems = buildList {
  if (uploadStoreFile == null || uploadStorePassword == null || uploadKeyAlias == null) add("no upload key: set STELLA_UPLOAD_STORE_FILE, STELLA_UPLOAD_STORE_PASSWORD and STELLA_UPLOAD_KEY_ALIAS (and STELLA_UPLOAD_KEY_PASSWORD when it differs)")
  else if (!File(uploadStoreFile).isFile) add("the upload keystore $uploadStoreFile isn't there")
  if (releaseVersionCode == null) add("no version code: set STELLA_VERSION_CODE")
  else if (releaseVersionCode <= lastStoreVersionCode || releaseVersionCode > 2_100_000_000) add("version code $releaseVersionCode must be above $lastStoreVersionCode (the listing's last) and at most 2100000000")
  if (releaseVersionName == null) add("no version name: set STELLA_VERSION_NAME")
}

android {
  namespace = "com.stella.rune"
  compileSdk = 37
  ndkVersion = "29.0.14206865"

  defaultConfig {
    applicationId = storeApplicationId
    minSdk = 30
    targetSdk = 36
    versionCode = releaseVersionCode ?: 1
    versionName = releaseVersionName ?: "0.1.0"
    ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
  }

  signingConfigs {
    if (releaseProblems.isEmpty()) {
      create("upload") {
        storeFile = File(uploadStoreFile!!)
        storePassword = uploadStorePassword
        keyAlias = uploadKeyAlias
        keyPassword = uploadKeyPassword
      }
    }
  }

  buildTypes {
    debug {
      isDebuggable = true
      buildConfigField("boolean", "STELLA_DEV", "true")
    }
    release {
      isMinifyEnabled = false
      // Never the debug key: Play refuses an update signed with anything but the upload key.
      signingConfig = signingConfigs.findByName("upload")
      buildConfigField("boolean", "STELLA_DEV", "false")
    }
  }

  buildFeatures { buildConfig = true }

  sourceSets {
    getByName("main") {
      jniLibs.srcDir(File(generated, "jniLibs"))
      assets.srcDir(File(generated, "assets"))
    }
  }

  packaging {
    jniLibs {
      useLegacyPackaging = false
      // Javet ships armeabi-v7a and x86 too; the app is 64-bit only.
      excludes += listOf("lib/armeabi-v7a/**", "lib/x86/**")
    }
  }

  androidResources {
    // app.js and fonts are read as files; keep them stored, not compressed, in the APK.
    noCompress += listOf("js", "ttf", "otf", "dat")
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
}

androidComponents {
  onVariants(selector().withBuildType("debug")) { it.applicationId.set(devApplicationId) }
}

// A release (APK or bundle) stops before anything is built when its identity or key is missing,
// rather than producing something Play would refuse.
val checkRelease = tasks.register("checkReleaseConfig") {
  val problems = releaseProblems
  doLast { if (problems.isNotEmpty()) throw GradleException("Release build not configured:\n  " + problems.joinToString("\n  ")) }
}
tasks.matching { it.name == "preReleaseBuild" }.configureEach { dependsOn(checkRelease) }

dependencies {
  // V8 (with Intl) for the JS thread: JIT, ES2024+, the engine Chrome runs.
  implementation("com.caoccao.javet:javet-v8-android-i18n:6.0.4")
  implementation("com.squareup.okhttp3:okhttp:5.5.1")
  // The photo picker and result contracts (ComponentActivity), Custom Tabs, FileProvider.
  implementation("androidx.activity:activity:1.13.0")
  implementation("androidx.browser:browser:1.10.0")
  implementation("androidx.core:core:1.19.1")
  // Scanning a computer's pairing QR code: Google's code scanner (Play services' own camera UI).
  implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
  // Play services brings Fragment 1.0.0, which predates result launchers and can deliver a picker's
  // result to the wrong request code; this lifts it to one that routes them.
  implementation("androidx.fragment:fragment:1.9.1")
}
