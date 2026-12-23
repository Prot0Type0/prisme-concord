import groovy.json.JsonSlurper
import java.io.File
import java.security.MessageDigest
import java.util.Locale

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.prisme.concord"
    compileSdk = 35
    ndkVersion = "28.2.13676358"

    defaultConfig {
        applicationId = "dev.prisme.concord"
        minSdk = 26
        targetSdk = 35
        versionCode = 12
        versionName = "0.3.0"

        val githubRepoProp = providers.gradleProperty("prismeGithubRepo")
            .orElse("Prot0Type0/prisme-concord")
            .get()
            .trim()
            .replace("\\", "")
            .replace("\"", "")
        val concordCommitProp = runCatching {
            val submoduleDir = rootProject.file("../third_party/concord")
            val dotGit = submoduleDir.resolve(".git")
            val gitDir = when {
                dotGit.isDirectory -> dotGit
                dotGit.isFile -> {
                    val pointer = dotGit.readText(Charsets.UTF_8).trim()
                    if (pointer.startsWith("gitdir:")) {
                        val target = pointer.removePrefix("gitdir:").trim()
                        val candidate = File(target)
                        if (candidate.isAbsolute) candidate else submoduleDir.resolve(target).canonicalFile
                    } else {
                        rootProject.file("../.git/modules/third_party/concord")
                    }
                }
                else -> rootProject.file("../.git/modules/third_party/concord")
            }
            val headFile = gitDir.resolve("HEAD")
            if (headFile.isFile) {
                val raw = headFile.readText(Charsets.UTF_8).trim()
                val resolved = if (raw.startsWith("ref:")) {
                    val refName = raw.removePrefix("ref:").trim()
                    val refFile = gitDir.resolve(refName)
                    if (refFile.isFile) {
                        refFile.readText(Charsets.UTF_8).trim()
                    } else {
                        val packedRefs = gitDir.resolve("packed-refs")
                        if (packedRefs.isFile) {
                            packedRefs.readLines(Charsets.UTF_8)
                                .firstOrNull { line ->
                                    val trimmed = line.trim()
                                    trimmed.isNotEmpty() && !trimmed.startsWith("#") && !trimmed.startsWith("^") &&
                                        trimmed.substringAfter(' ', "") == refName
                                }
                                ?.substringBefore(' ')
                                ?.trim()
                                .orEmpty()
                        } else {
                            ""
                        }
                    }
                } else {
                    raw
                }
                resolved.take(12)
            } else {
                ""
            }
        }.getOrDefault("")
            .filter { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }

        buildConfigField("String", "GITHUB_REPO", "\"$githubRepoProp\"")
        buildConfigField("String", "CONCORD_COMMIT", "\"$concordCommitProp\"")

        ndk {
            abiFilters += listOf("arm64-v8a")
        }

        externalNativeBuild {
            cmake {
                cFlags += listOf("-Wall", "-Wextra", "-Werror", "-std=c11")
                arguments += listOf("-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON")
            }
        }
    }

    val releaseKeystorePath = providers.gradleProperty("prismeKeystoreFile")
        .orElse(providers.environmentVariable("PRISME_KEYSTORE_FILE"))
        .orNull
        ?.trim()
        .orEmpty()
    val releaseKeystorePassword = providers.gradleProperty("prismeKeystorePassword")
        .orElse(providers.environmentVariable("PRISME_KEYSTORE_PASSWORD"))
        .orNull
        .orEmpty()
    val releaseKeyAlias = providers.gradleProperty("prismeKeyAlias")
        .orElse(providers.environmentVariable("PRISME_KEY_ALIAS"))
        .orNull
        ?.trim()
        .orEmpty()
    val releaseKeyPassword = providers.gradleProperty("prismeKeyPassword")
        .orElse(providers.environmentVariable("PRISME_KEY_PASSWORD"))
        .orNull
        .orEmpty()
    val hasReleaseSigning = releaseKeystorePath.isNotEmpty() &&
        File(releaseKeystorePath).isFile &&
        releaseKeystorePassword.isNotEmpty() &&
        releaseKeyAlias.isNotEmpty() &&
        releaseKeyPassword.isNotEmpty()

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = File(releaseKeystorePath)
                storePassword = releaseKeystorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
        freeCompilerArgs += listOf("-Werror")
    }

    buildFeatures {
        buildConfig = true
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.31.6"
        }
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }
}

val wwwIndexFile = layout.projectDirectory.file("src/main/assets/www/index.html").asFile
val geodbDir = layout.projectDirectory.dir("src/main/assets/geodb").asFile
val geodbManifestFile = geodbDir.resolve("manifest.json")
val requiredGeodbFiles = listOf("geoip.metadb", "GeoSite.dat", "ASN.mmdb")
val minGeodbBytes = 1024L
val allowMissingGeodb = providers.gradleProperty("prismeAllowMissingGeodb")
    .map { it.equals("true", ignoreCase = true) }
    .orElse(false)

tasks.matching { it.name == "mergeDebugAssets" || it.name == "mergeReleaseAssets" }.configureEach {
    val requireGeodb = (name == "mergeReleaseAssets")
    val allowMissingProvider = allowMissingGeodb
    doFirst {
        if (!wwwIndexFile.isFile) {
            throw GradleException(
                "Missing ${wwwIndexFile.path}. Build the web UI first ('cd web && npm run build') " +
                    "and sync web/dist/* into android/app/src/main/assets/www/ before assembling the APK.",
            )
        }
        if (requireGeodb && !allowMissingProvider.get()) {
            if (!geodbManifestFile.isFile) {
                throw GradleException(
                    "Missing ${geodbManifestFile.path}. Run 'python3 scripts/fetch-geodb.py' before assembling a release APK " +
                        "(or pass -PprismeAllowMissingGeodb=true to explicitly opt out).",
                )
            }
            val parsedManifest = try {
                @Suppress("UNCHECKED_CAST")
                JsonSlurper().parseText(geodbManifestFile.readText(Charsets.UTF_8)) as? Map<String, Any?>
            } catch (e: Throwable) {
                throw GradleException(
                    "Malformed GeoDB manifest ${geodbManifestFile.path}: ${e.message}. Re-run 'python3 scripts/fetch-geodb.py'.",
                    e,
                )
            } ?: throw GradleException(
                "GeoDB manifest ${geodbManifestFile.path} must be a JSON object. Re-run 'python3 scripts/fetch-geodb.py'.",
            )

            @Suppress("UNCHECKED_CAST")
            val manifestFiles = parsedManifest["files"] as? Map<String, Any?>
                ?: throw GradleException(
                    "GeoDB manifest ${geodbManifestFile.path} is missing 'files' map. Re-run 'python3 scripts/fetch-geodb.py'.",
                )

            for (dbName in requiredGeodbFiles) {
                val dbFile = geodbDir.resolve(dbName)
                val actualSize = if (dbFile.isFile) dbFile.length() else 0L
                if (!dbFile.isFile || actualSize <= minGeodbBytes) {
                    throw GradleException(
                        "Missing or truncated GeoDB asset ${dbFile.path} (size=$actualSize B; expected > $minGeodbBytes B). " +
                            "Run 'python3 scripts/fetch-geodb.py' (without --skip-asn) before assembling a release APK " +
                            "(or pass -PprismeAllowMissingGeodb=true to explicitly opt out).",
                    )
                }
                @Suppress("UNCHECKED_CAST")
                val entry = manifestFiles[dbName] as? Map<String, Any?>
                    ?: throw GradleException(
                        "GeoDB manifest ${geodbManifestFile.path} is missing entry for '$dbName'. Re-run 'python3 scripts/fetch-geodb.py'.",
                    )
                val sha = (entry["sha256"] as? String)?.trim().orEmpty()
                if (sha.length != 64 || !sha.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) {
                    throw GradleException(
                        "GeoDB manifest ${geodbManifestFile.path} has invalid sha256 for '$dbName'. Re-run 'python3 scripts/fetch-geodb.py'.",
                    )
                }
                val recordedSize = (entry["size"] as? Number)?.toLong()
                if (recordedSize == null || recordedSize <= minGeodbBytes || recordedSize != actualSize) {
                    throw GradleException(
                        "GeoDB asset ${dbFile.path} size ($actualSize B) does not match manifest.json ($recordedSize B). " +
                            "Re-run 'python3 scripts/fetch-geodb.py'.",
                    )
                }
                val md = MessageDigest.getInstance("SHA-256")
                dbFile.inputStream().use { input ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        md.update(buf, 0, n)
                    }
                }
                val actualSha = md.digest().joinToString("") { b ->
                    String.format(Locale.US, "%02x", b.toInt() and 0xFF)
                }
                if (!actualSha.equals(sha, ignoreCase = true)) {
                    throw GradleException(
                        "GeoDB asset ${dbFile.path} SHA-256 ($actualSha) does not match manifest.json (${sha.lowercase(Locale.US)}). " +
                            "Re-run 'python3 scripts/fetch-geodb.py'.",
                    )
                }
            }
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
