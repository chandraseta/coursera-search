// Clicking the toolbar icon opens the side panel; all course work happens inside the panel itself.

// Records written by the old page-scraping loader ("page:<url>") use an incompatible format.
const LEGACY_KEY_PREFIX = "page:";

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  const stored = await chrome.storage.local.get(null);
  const legacyKeys = [];
  for (const key of Object.keys(stored)) {
    if (key.startsWith(LEGACY_KEY_PREFIX)) legacyKeys.push(key);
  }
  if (legacyKeys.length > 0) await chrome.storage.local.remove(legacyKeys);
  console.info("Course Compass side panel ready", { removedLegacyRecords: legacyKeys.length });
});
