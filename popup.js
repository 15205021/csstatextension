document.getElementById("show").addEventListener("click", async () => {
  const msg = document.getElementById("msg");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    msg.textContent = "Откройте вкладку CS Manager";
    return;
  }
  chrome.tabs.sendMessage(tab.id, { type: "showPanel" }, (response) => {
    if (chrome.runtime.lastError || !response?.ok) {
      msg.textContent = "Откройте или обновите вкладку manager.csst.at";
    } else {
      window.close();
    }
  });
});
