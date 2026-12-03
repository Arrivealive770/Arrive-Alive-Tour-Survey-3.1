'use strict';
// Added by the Vibecode Expo SDK 58 upgrade. app.config passes its config through this file, which applies the
// SDK 58 config rules each time Expo loads it. Keep this file and the last line of app.config.
const console = { log() {} };
const notReady = (reason, message) => new Error(message);
function cleanExpoConfig(expo, defaults = true, provided = []) {
    let modified = false;
    const removals = [
        // Expo reads the SDK from here before the installed expo package: left at 54.0.0, `expo install --fix` puts
        // every Expo package back on its SDK 54 version under an expo 58 (seen on a top-100 app, 11-16).
        [expo, 'sdkVersion'],
        [expo, 'newArchEnabled'],
        [expo, 'notification'],
        [expo.android || {}, 'edgeToEdgeEnabled'],
    ];
    for (const [obj, key] of removals) {
        if (key in obj) {
            console.log(`[LOG] config plan: remove ${key}`);
            delete obj[key];
            modified = true;
        }
    }
    // RN 0.88 prebuilt iOS core rejects the quoted React imports many libs use ("RCTBridge.h"),
    // and skips our react-native patch. Build React Native from source on iOS, like the template.
    expo.plugins = expo.plugins || [];
    if (!Array.isArray(expo.plugins)) throw notReady('config', 'Expo plugins must be an array; no app files changed.');
    if (defaults && !provided.includes('expo-asset') && !expo.plugins.some((p) => p === 'expo-asset' || (Array.isArray(p) && p[0] === 'expo-asset'))) {
        expo.plugins.push('expo-asset');
        modified = true;
    }
    const i = expo.plugins.findIndex((p) => p === 'expo-build-properties' || (Array.isArray(p) && p[0] === 'expo-build-properties'));
    const entry = i === -1 ? ['expo-build-properties', {}] : Array.isArray(expo.plugins[i]) ? expo.plugins[i] : ['expo-build-properties', {}];
    entry[1] = entry[1] || {};
    entry[1].ios = entry[1].ios || {};
    if (((defaults && !provided.includes('expo-build-properties')) || i !== -1) && entry[1].ios.buildReactNativeFromSource !== true) {
        entry[1].ios.buildReactNativeFromSource = true;
        if (i === -1) expo.plugins.push(entry); else expo.plugins[i] = entry;
        console.log('[LOG] app.json: expo-build-properties ios.buildReactNativeFromSource = true');
        modified = true;
    }
    // SDK 58's expo-build-properties throws on ios.deploymentTarget below 16.4.
    const target = entry[1].ios.deploymentTarget;
    const [major, minor = 0] = String(target ?? '').split('.').map(Number);
    if (target != null && (major < 16 || (major === 16 && minor < 4))) {
        entry[1].ios.deploymentTarget = '16.4';
        console.log(`[LOG] app.json: expo-build-properties ios.deploymentTarget ${target} -> 16.4`);
        modified = true;
    }
    // expo-av is gone and prebuild fails on a plugin it cannot find. expo-audio's plugin adds the same
    // microphone permission, so it takes the expo-av entry's place (and its microphonePermission text).
    const isPlugin = (p, name) => p === name || (Array.isArray(p) && p[0] === name);
    const av = expo.plugins.findIndex((p) => isPlugin(p, 'expo-av'));
    if (av !== -1) {
        const opts = (Array.isArray(expo.plugins[av]) && expo.plugins[av][1]) || {};
        if (expo.plugins.some((p) => isPlugin(p, 'expo-audio'))) expo.plugins.splice(av, 1);
        else expo.plugins[av] = 'microphonePermission' in opts ? ['expo-audio', { microphonePermission: opts.microphonePermission }] : 'expo-audio';
        console.log('[LOG] config plan: expo-av plugin replaced by expo-audio');
        modified = true;
    }
    return modified;
}
function wrappedConfigProblem(expo) {
    const plugins = Array.isArray(expo.plugins) ? expo.plugins : [];
    const name = (p) => (Array.isArray(p) ? p[0] : p);
    // cleanExpoConfig edits the first entry, and Expo applies every one in order
    if (plugins.filter((p) => name(p) === 'expo-build-properties').length > 1) return 'expo-build-properties is listed more than once';
    let direct = [];
    try { const m = require('expo-build-properties'); direct = [m, m.default, m.withBuildProperties]; } catch {}
    if (plugins.some((p) => typeof name(p) === 'function' && direct.includes(name(p)))) return 'expo-build-properties is used as a function, so its options cannot be read';
    return null;
}
function applyConfigRules(config) {
    let reason = null;
    let functions = 0;
    try {
        if (!config || typeof config !== 'object') reason = 'the config is not an object';
        else if (typeof config.then === 'function') reason = 'the config is async';
        else if ('default' in config) reason = 'the config sits inside a { default } object, which Expo unwraps after this';
        else {
            const expo = config.expo || config;
            reason = wrappedConfigProblem(expo);
            if (!reason) cleanExpoConfig(expo);
            functions = (expo.plugins || []).filter((p) => typeof (Array.isArray(p) ? p[0] : p) === 'function').length;
        }
    } catch (error) {
        reason = error.message;
    }
    // Set only by the upgrade's own checks (loadWrappedConfig).
    if (process.env.VIBECODE_EXPO58_CHECK) require('fs').writeFileSync(process.env.VIBECODE_EXPO58_CHECK, JSON.stringify({ reason, functions }));
    return config;
}
module.exports = (user) => (typeof user === 'function' ? (...args) => applyConfigRules(user(...args)) : applyConfigRules(user));
