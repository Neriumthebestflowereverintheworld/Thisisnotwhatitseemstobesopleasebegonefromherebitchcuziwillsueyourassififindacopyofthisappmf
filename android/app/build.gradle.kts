import groovy.json.JsonSlurper
import java.util.Properties
import java.io.FileInputStream

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val keystorePropertiesFile = rootProject.file("keystore.properties")
val keystoreProperties = Properties()
if (keystorePropertiesFile.exists()) {
    FileInputStream(keystorePropertiesFile).use { keystoreProperties.load(it) }
}

// The APK version follows package.json, or it drifts: the 0.9.1 build shipped
// as versionName 0.9.0 because this block was hand-edited and forgotten.
val appVersion = (JsonSlurper().parse(file("../../package.json")) as Map<*, *>)["version"] as String
val versionParts = appVersion.split(".").map { part -> part.takeWhile(Char::isDigit).toIntOrNull() ?: 0 }

android {
    namespace = "app.neritium.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.neritium.android"
        minSdk = 26
        targetSdk = 35
        versionCode = versionParts.getOrElse(0) { 0 } * 10000 +
            versionParts.getOrElse(1) { 0 } * 100 +
            versionParts.getOrElse(2) { 0 }
        versionName = appVersion
        resourceConfigurations += listOf("en", "es", "ru", "uk")
    }

    signingConfigs {
        if (keystorePropertiesFile.exists()) {
            create("release") {
                storeFile = rootProject.file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            // R8 renames the app and library classes and removes dead code.
            // Keep the JavaScript bridge and manifest components intact.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (keystorePropertiesFile.exists()) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = true
    }

    packaging {
        resources.excludes += setOf(
            "META-INF/AL2.0",
            "META-INF/LGPL2.1",
            "META-INF/DEPENDENCIES",
            "META-INF/LICENSE*",
            "META-INF/NOTICE*",
        )
    }
}

val webDistDir = rootProject.projectDir.resolve("../dist")
val syncWebAssets by tasks.registering(Sync::class) {
    from(webDistDir)
    into(layout.projectDirectory.dir("src/main/assets"))
    doFirst {
        if (!webDistDir.resolve("index.html").exists()) {
            throw GradleException(
                "Web bundle missing at ${webDistDir.path}. Run `pnpm build` in the repository root first.",
            )
        }
    }
}

tasks.matching { it.name == "preBuild" || (it.name.startsWith("merge") && it.name.endsWith("Assets")) }
    .configureEach { dependsOn(syncWebAssets) }

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.2")
    implementation("androidx.annotation:annotation:1.8.1")
    implementation("androidx.webkit:webkit:1.12.1")

    implementation("androidx.media3:media3-exoplayer:1.5.1")
    implementation("androidx.media3:media3-session:1.5.1")
    implementation("androidx.media3:media3-datasource-okhttp:1.5.1")
    implementation("androidx.media:media:1.7.0")

    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")

    testImplementation("junit:junit:4.13.2")
}
