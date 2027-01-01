/**
 * Keeps the saved AI keys out of Android's own backup, and changes nothing else about that backup.
 * `expo-secure-store` has an option for this, but its rules include only shared preferences, so the
 * phone would also stop backing up the app's database. These rules only exclude.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const EXCLUDE_KEYS = '<exclude domain="sharedpref" path="SecureStore"/>';

/** Android 11 and lower read the first file, Android 12 and higher the second. */
const RULES = [
  {
    attribute: 'android:fullBackupContent',
    name: 'finance_backup_rules',
    xml: `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
  ${EXCLUDE_KEYS}
</full-backup-content>
`,
  },
  {
    attribute: 'android:dataExtractionRules',
    name: 'finance_data_extraction_rules',
    xml: `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
    ${EXCLUDE_KEYS}
  </cloud-backup>
  <device-transfer>
    ${EXCLUDE_KEYS}
  </device-transfer>
</data-extraction-rules>
`,
  },
];

module.exports = function withKeyBackupRules(config) {
  const withFiles = withDangerousMod(config, [
    'android',
    async (mod) => {
      const folder = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      await fs.mkdir(folder, { recursive: true });
      await Promise.all(RULES.map(({ name, xml }) => fs.writeFile(path.join(folder, `${name}.xml`), xml)));
      return mod;
    },
  ]);
  return withAndroidManifest(withFiles, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    for (const { attribute, name } of RULES) application.$[attribute] = `@xml/${name}`;
    return mod;
  });
};
