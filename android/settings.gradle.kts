// Maven Central 429-throttles GitHub's shared runner egress IPs; Google's
// official mirror answers first, mavenCentral() stays as fallback. A settings
// file needs pluginManagement first, and it cannot see top-level vals.
pluginManagement {
    val centralMirror = "https://maven-central.storage-download.googleapis.com/maven2/"
    repositories {
        google()
        maven(centralMirror)
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        val centralMirror = "https://maven-central.storage-download.googleapis.com/maven2/"
        google()
        maven(centralMirror)
        mavenCentral()
    }
}

plugins {
    id("com.android.application") version "8.7.3" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}

rootProject.name = "NeritiumAndroid"
include(":app")
