(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});
  const STORAGE_KEY = "anime_companion_settings_v1";

  async function getSettings() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
      return AC.deepMerge(AC.DEFAULT_SETTINGS, {});
    }
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    return AC.deepMerge(AC.DEFAULT_SETTINGS, stored[STORAGE_KEY] || {});
  }

  async function saveSettings(partialOrFull) {
    const current = await getSettings();
    const merged = AC.deepMerge(current, partialOrFull);
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [STORAGE_KEY]: merged });
    }
    return merged;
  }

  function onSettingsChanged(callback) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.onChanged) {
      return () => {};
    }
    const listener = (changes, areaName) => {
      if (areaName === "local" && changes[STORAGE_KEY]) {
        const next = AC.deepMerge(AC.DEFAULT_SETTINGS, changes[STORAGE_KEY].newValue || {});
        callback(next);
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }

  AC.STORAGE_KEY = STORAGE_KEY;
  AC.getSettings = getSettings;
  AC.saveSettings = saveSettings;
  AC.onSettingsChanged = onSettingsChanged;
})(typeof globalThis !== "undefined" ? globalThis : this);
