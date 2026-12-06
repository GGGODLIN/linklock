const fs = require('node:fs')
const path = require('node:path')
const {
  withAppBuildGradle,
  withGradleProperties,
  withAndroidManifest,
  withDangerousMod,
} = require('expo/config-plugins')

const SIGNING_MARKER = '// LinkLock external release signing (keystore stays outside repo)'

function withLinkLockGradleProps(config) {
  return withGradleProperties(config, (mod) => {
    const jvmIdx = mod.modResults.findIndex((p) => p.type === 'property' && p.key === 'org.gradle.jvmargs')
    const jvmValue = '-Xmx4096m -XX:MaxMetaspaceSize=1024m'
    if (jvmIdx >= 0) {
      mod.modResults[jvmIdx].value = jvmValue
    } else {
      mod.modResults.push({ type: 'property', key: 'org.gradle.jvmargs', value: jvmValue })
    }
    return mod
  })
}

function withLinkLockReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    let contents = mod.modResults.contents
    if (contents.includes(SIGNING_MARKER)) {
      return mod
    }

    const signingLoaderBlock = `
${SIGNING_MARKER}
def linklockSigningProps = new Properties()
def linklockSigningPath = System.getenv("LINKLOCK_SIGNING_PROPS") ?: (System.getProperty("user.home") + "/.config/linklock/signing.properties")
def linklockSigningFile = file(linklockSigningPath)
if (linklockSigningFile.exists()) {
    linklockSigningFile.withInputStream { linklockSigningProps.load(it) }
}
def hasLinklockReleaseSigning =
    linklockSigningProps.getProperty("LINKLOCK_STORE_FILE") != null &&
    file(linklockSigningProps.getProperty("LINKLOCK_STORE_FILE")).exists() &&
    linklockSigningProps.getProperty("LINKLOCK_STORE_PASSWORD") != null &&
    linklockSigningProps.getProperty("LINKLOCK_KEY_ALIAS") != null &&
    linklockSigningProps.getProperty("LINKLOCK_KEY_PASSWORD") != null

gradle.taskGraph.whenReady { taskGraph ->
    def buildingRelease = taskGraph.allTasks.any { t ->
        t.name.toLowerCase().contains("release") && (t.name.startsWith("assemble") || t.name.startsWith("bundle") || t.name.startsWith("package"))
    }
    if (buildingRelease && !hasLinklockReleaseSigning) {
        throw new GradleException("LinkLock Release build refused: external release signing properties missing or invalid at " + linklockSigningPath + ". Never ship a debug-signed Release APK.")
    }
}
`

    contents = contents.replace('android {', `${signingLoaderBlock}\nandroid {`)

    const releaseConfigBlock = `
        release {
            if (hasLinklockReleaseSigning) {
                storeFile file(linklockSigningProps.getProperty("LINKLOCK_STORE_FILE"))
                storePassword linklockSigningProps.getProperty("LINKLOCK_STORE_PASSWORD")
                keyAlias linklockSigningProps.getProperty("LINKLOCK_KEY_ALIAS")
                keyPassword linklockSigningProps.getProperty("LINKLOCK_KEY_PASSWORD")
            }
        }`

    contents = contents.replace(
      /(signingConfigs\s*\{\s*debug\s*\{[\s\S]*?\}\s*)(\})/,
      `$1${releaseConfigBlock}\n    $2`,
    )

    contents = contents.replace(
      /signingConfig signingConfigs\.debug(\s*def enableShrinkResources)/,
      'signingConfig hasLinklockReleaseSigning ? signingConfigs.release : signingConfigs.debug$1',
    )

    // Fallback replacement if Expo template format differs slightly inside buildTypes.release
    if (!contents.includes('hasLinklockReleaseSigning ? signingConfigs.release')) {
      contents = contents.replace(
        /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/,
        '$1signingConfig hasLinklockReleaseSigning ? signingConfigs.release : signingConfigs.debug',
      )
    }

    mod.modResults.contents = contents
    return mod
  })
}

function withLinkLockMainActivityMode(config) {
  return withAndroidManifest(config, (mod) => {
    const app = mod.modResults.manifest.application?.[0]
    if (!app) return mod
    app.$['android:networkSecurityConfig'] = '@xml/network_security_config'
    const mainActivity = app.activity?.find((act) => act.$['android:name'] === '.MainActivity')
    if (mainActivity) {
      mainActivity.$['android:launchMode'] = 'singleTask'
    }
    return mod
  })
}

function withLinkLockNetworkSecurityConfig(config) {
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const xmlDir = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml')
      fs.mkdirSync(xmlDir, { recursive: true })
      const xmlPath = path.join(xmlDir, 'network_security_config.xml')
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">localhost</domain>
  </domain-config>
</network-security-config>
`
      fs.writeFileSync(xmlPath, xml, 'utf8')
      return mod
    },
  ])
}

module.exports = function withLinkLockAndroid(config) {
  config = withLinkLockGradleProps(config)
  config = withLinkLockReleaseSigning(config)
  config = withLinkLockMainActivityMode(config)
  config = withLinkLockNetworkSecurityConfig(config)
  return config
}
