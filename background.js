const GAME_URL = "https://manager.csst.at/*";
const CHECK_ALARM = "mac-check-game-tabs";
const sessionKey = (id) => "mac_tab_" + id;
const pendingWrites = new Map();

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
      !Number.isInteger(sender.tab?.id) || !sender.url?.startsWith("https://manager.csst.at/")) return;
  if (message?.type !== "loadSession" && message?.type !== "saveSession") return;

  const key = sessionKey(sender.tab.id);
  const previous = pendingWrites.get(key) || Promise.resolve();
  let operation;
  if (message.type === "saveSession") {
    const state = message.state;
    if (!state || typeof state !== "object" || Array.isArray(state)) return;
    operation = previous.catch(() => {}).then(() => chrome.storage.session.set({ [key]: state }));
    pendingWrites.set(key, operation);
    const clear = () => {
      if (pendingWrites.get(key) === operation) pendingWrites.delete(key);
    };
    operation.then(clear, clear);
  } else {
    operation = previous.catch(() => {}).then(async () => {
      const result = await chrome.storage.session.get(key);
      return result[key];
    });
  }
  operation.then((state) => respond({ ok: true, state }), () => respond({ ok: false }));
  return true;
});

chrome.tabs.onRemoved.addListener(async (id) => {
  const key = sessionKey(id);
  try {
    await pendingWrites.get(key)?.catch(() => {});
    await chrome.storage.session.remove(key);
  } catch (error) {
    console.warn("Could not remove closed tab session", error);
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== CHECK_ALARM) return;
  const tabs = await chrome.tabs.query({ url: GAME_URL, discarded: false });
  await Promise.allSettled(tabs.map(({ id }) =>
    chrome.tabs.sendMessage(id, { type: "checkGame" }, { frameId: 0 })
  ));
});

// Chrome can clear alarms between browser sessions.
async function ensureCheckAlarm() {
  if (!await chrome.alarms.get(CHECK_ALARM)) {
    await chrome.alarms.create(CHECK_ALARM, { periodInMinutes: 0.5 });
  }
}

chrome.runtime.onStartup.addListener(ensureCheckAlarm);
chrome.runtime.onInstalled.addListener(ensureCheckAlarm);
ensureCheckAlarm();
