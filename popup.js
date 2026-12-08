document.getElementById("show").addEventListener("click", async () => {
  const msg = document.getElementById("msg");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.tabs.sendMessage(tab.id, { type: "showPanel" }, () => {
    if (chrome.runtime.lastError) {
      msg.textContent = "Обновите страницу (F5) и нажмите снова";
    } else {
      window.close();
    }
  });
});
