// Over-the-air update settings.
//
// These live here rather than in app.json because app.json is managed by the
// build tooling. Expo reads app.json first and hands it to this file as
// `config`, so everything in app.json still applies — this only adds the
// EAS Update fields on top.
//
// Why it matters that this is committed: the desktop at C:\ArriveAlive gets
// reset to whatever is in Git on every update. Anything configured only on
// that machine is silently erased, and the next APK would build with no
// update system inside it — which looks fine right up until an OTA push
// reaches nothing.
//
// An update only reaches tablets whose APK has the same `runtimeVersion`. It is
// made of two parts, e.g. "1.0.0-sdk58":
//
//   - `version` in app.json. Bumping it cuts every installed tablet off from
//     future updates until they get a new APK, so leave it alone.
//   - The Expo SDK. An APK contains one SDK's native code, and an update built
//     with another SDK crashes on it. With only the version in here, the first
//     publish after the upgrade from SDK 54 to 58 would have been accepted by
//     every tablet in the field, because both say 1.0.0.

//
// Test app: builds with APP_VARIANT=testing (the `testing` profile in
// eas.json) get their own name and Android package, so they install next to
// the real app on a test tablet instead of replacing it. They also read
// updates from the `testing` channel and talk to the test server, so nothing
// tried out there reaches a field tablet or the real survey data.

const PROJECT_ID = '88345668-4646-4476-a710-363f23c94eed';
const EXPO_SDK = require('expo/package.json').version.split('.')[0];
const IS_TESTING = process.env.APP_VARIANT === 'testing';

module.exports = ({ config }) => ({
  ...config,
  ...(IS_TESTING && {
    name: 'Arrive Alive TEST',
    scheme: 'arrivealive-test',
    android: {
      ...config.android,
      package: 'com.arrivealive.survey.test',
    },
  }),
  extra: {
    ...config.extra,
    eas: {
      ...config.extra?.eas,
      projectId: PROJECT_ID,
    },
  },
  updates: {
    ...config.updates,
    url: `https://u.expo.dev/${PROJECT_ID}`,
  },
  runtimeVersion: `${config.version}-sdk${EXPO_SDK}`,
});

// Added by the Vibecode Expo SDK 58 upgrade: keeps the SDK 58 config rules applied. Do not remove.
module.exports = require('./app.config.expo58.cjs')(module.exports);
