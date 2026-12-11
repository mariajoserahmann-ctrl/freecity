#!/usr/bin/env node
/**
 * Se ejecuta en CI (GitHub Actions) justo después de `npx cap add android`
 * y `npx cap sync android`. El proyecto android/ se genera desde cero en
 * cada build (no se guarda en el repo), así que aquí le inyectamos:
 *   1) el signingConfig de "release" (lee android/keystore.properties)
 *   2) un versionCode único basado en el número de ejecución del workflow
 *
 * No requiere red ni dependencias externas.
 */
const fs = require('fs');
const path = require('path');

const buildGradlePath = path.join(__dirname, '..', 'android', 'app', 'build.gradle');

if (!fs.existsSync(buildGradlePath)) {
  console.error(`No se encontró ${buildGradlePath}. ¿Se ejecutó "npx cap add android" antes?`);
  process.exit(1);
}

let content = fs.readFileSync(buildGradlePath, 'utf8');

// ── 1) Inyectar signingConfigs { release { ... } } justo tras "android {" ──
const signingBlock = `
    signingConfigs {
        release {
            def keystorePropertiesFile = rootProject.file("keystore.properties")
            def keystoreProperties = new Properties()
            if (keystorePropertiesFile.exists()) {
                keystoreProperties.load(new FileInputStream(keystorePropertiesFile))
                storeFile file(keystoreProperties['storeFile'])
                storePassword keystoreProperties['storePassword']
                keyAlias keystoreProperties['keyAlias']
                keyPassword keystoreProperties['keyPassword']
            }
        }
    }
`;

if (!content.includes('signingConfigs {')) {
  content = content.replace(/android\s*\{/, (m) => `${m}\n${signingBlock}`);
} else {
  console.log('signingConfigs ya presente, no se duplica.');
}

// ── 2) Asociar signingConfig a buildTypes.release ──
if (!content.includes('signingConfig signingConfigs.release')) {
  content = content.replace(
    /(buildTypes\s*\{\s*release\s*\{)/,
    `$1\n            signingConfig signingConfigs.release`
  );
}

// ── 3) versionCode / versionName únicos por build ──
const runNumber = process.env.GITHUB_RUN_NUMBER || '1';
content = content.replace(/versionCode\s+\d+/, `versionCode ${runNumber}`);
content = content.replace(/versionName\s+"[^"]*"/, `versionName "1.0.${runNumber}"`);

fs.writeFileSync(buildGradlePath, content);
console.log(`android/app/build.gradle parcheado (versionCode=${runNumber}, signingConfig=release).`);
