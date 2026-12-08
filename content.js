(() => {
  if (window.top !== window) return;
  if (window.__macLoaded) return;
  window.__macLoaded = true;

  const SESSION_KEY = "mac_session";
  const SETTINGS_KEY = "mac_settings";
  const DEFAULT_SETTINGS = {
    phrases: ["найти матч", "играть снова", "find match", "play again"],
    // если на странице виден любой из этих текстов — бот ничего не нажимает
    blockPhrases: ["отдых", "перерыв"],
    delay: 2000,
    maxMatches: 0 // 0 = без ограничения
  };

  let settings = { ...DEFAULT_SETTINGS };
  let sess = { running: false, paused: false, panel: false, matches: 0 };
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
    if (s) sess = { ...sess, ...s };
  } catch (e) {}

  const saveSess = () => {
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(sess)); } catch (e) {}
  };
  const saveSettings = () => {
    try { chrome.storage.local.set({ [SETTINGS_KEY]: settings }); } catch (e) {}
  };

  // ---------- журнал ----------
  const logs = [];
  let ui = null;
  const log = (msg) => {
    const t = new Date().toLocaleTimeString("ru-RU");
    logs.push(t + "  " + msg);
    if (logs.length > 150) logs.shift();
    if (ui) {
      ui.log.textContent = logs.slice(-40).join("\n");
      ui.log.scrollTop = ui.log.scrollHeight;
    }
    console.log("[Match Auto Clicker]", msg);
  };

  // ---------- поиск элементов ----------
  const CLICKABLE =
    "button, a, [role='button'], input[type='button'], input[type='submit'], [class*='btn' i], [class*='button' i]";

  const textOf = (el) =>
    ((el.innerText || el.value || el.getAttribute("aria-label") || "") + "").replace(/\s+/g, " ").trim();

  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
  };

  const isDisabled = (el) =>
    el.disabled ||
    el.getAttribute("aria-disabled") === "true" ||
    /(^|\s|-|_)disabled(\s|$|-|_)/i.test(el.className && el.className.toString());

  const visibleClickables = () => {
    const out = [];
    for (const el of document.querySelectorAll(CLICKABLE)) {
      if (el.closest("#mac-host")) continue;
      if (!isVisible(el)) continue;
      const text = textOf(el);
      if (!text || text.length > 60) continue;
      out.push({ el, text, disabled: isDisabled(el) });
    }
    return out;
  };

  const pickTarget = (items) => {
    const phrases = settings.phrases.map((p) => p.trim().toLowerCase()).filter(Boolean);
    for (const p of phrases) {
      const hit = items.find((i) => !i.disabled && i.text.toLowerCase().includes(p));
      if (hit) return hit;
    }
    return null;
  };

  // ---------- клик ----------
  const realClick = (el) => {
    const r = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2
    };
    for (const type of ["pointerover", "pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(type, opts));
    }
  };

  // ---------- основной цикл ----------
  let timer = null;
  let lastSig = "";
  let lastClickAt = 0;
  let failStreak = 0;
  let blocked = false;

  const findBlock = () => {
    const pageText = (document.body ? document.body.innerText : "").toLowerCase();
    return (
      settings.blockPhrases
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean)
        .find((p) => pageText.includes(p)) || null
    );
  };

  const setStage = (text) => {
    if (ui) ui.stage.textContent = text;
  };

  const tick = () => {
    if (!sess.running || sess.paused) return;

    const items = visibleClickables();
    const sig = items.map((i) => i.text + (i.disabled ? "(выкл)" : "")).join(" | ");
    if (sig !== lastSig) {
      lastSig = sig;
      log("Экран: " + (sig.slice(0, 220) || "кнопок нет"));
    }

    // отдых / таймер: ничего не нажимаем, пока на странице есть блокирующий текст
    const block = findBlock();
    if (block) {
      if (!blocked) {
        blocked = true;
        log("Отдых/таймер: на странице есть «" + block + "», кнопки не нажимаю");
      }
      setStage("Отдых/таймер: жду, не нажимаю");
      return;
    }
    if (blocked) {
      blocked = false;
      log("Блокирующий текст исчез, продолжаю");
    }

    const target = pickTarget(items);
    if (!target) {
      setStage("Ожидание: нужной кнопки нет (матч идёт или загрузка)");
      return;
    }
    setStage("Найдена кнопка «" + target.text + "»");

    if (Date.now() - lastClickAt < Math.max(settings.delay * 2, 3000)) return;

    if (settings.maxMatches > 0 && sess.matches >= settings.maxMatches) {
      log("Достигнут лимит матчей: " + settings.maxMatches);
      stop();
      return;
    }

    const el = target.el;
    const text = target.text;
    realClick(el);
    lastClickAt = Date.now();
    sess.matches++;
    saveSess();
    render();
    log("Клик: «" + text + "» (запуск №" + sess.matches + ")");

    // проверка, что клик сработал
    setTimeout(() => {
      if (!sess.running) return;
      const stillThere = document.contains(el) && isVisible(el) && textOf(el) === text && !isDisabled(el);
      if (stillThere) {
        failStreak++;
        log("⚠ Кнопка осталась на месте, клик мог не сработать (" + failStreak + "/5)");
        if (failStreak >= 5) {
          log("Остановка: 5 неудачных кликов подряд");
          stop();
        }
      } else {
        failStreak = 0;
      }
    }, 1500);
  };

  const schedule = () => {
    clearTimeout(timer);
    if (!sess.running) return;
    const d = Math.max(500, settings.delay) * (0.85 + Math.random() * 0.3);
    timer = setTimeout(() => {
      try { tick(); } catch (e) { log("Ошибка: " + e.message); }
      schedule();
    }, d);
  };

  const start = () => {
    sess.running = true;
    sess.paused = false;
    sess.matches = 0;
    failStreak = 0;
    lastClickAt = 0;
    lastSig = "";
    blocked = false;
    saveSess();
    log("Запуск");
    render();
    schedule();
  };

  const stop = () => {
    sess.running = false;
    sess.paused = false;
    saveSess();
    clearTimeout(timer);
    setStage("Остановлен");
    log("Остановлено");
    render();
  };

  const togglePause = () => {
    if (!sess.running) return;
    sess.paused = !sess.paused;
    saveSess();
    log(sess.paused ? "Пауза" : "Продолжение");
    render();
  };

  // ---------- панель ----------
  let host = null;

  const render = () => {
    if (!ui) return;
    ui.state.textContent = !sess.running ? "Остановлен" : sess.paused ? "Пауза" : "Работает";
    ui.state.style.color = !sess.running ? "#ef5350" : sess.paused ? "#ffb300" : "#66bb6a";
    ui.count.textContent = String(sess.matches);
    ui.start.disabled = sess.running;
    ui.pause.disabled = !sess.running;
    ui.pause.textContent = sess.paused ? "Продолжить" : "Пауза";
    ui.stop.disabled = !sess.running;
  };

  const buildPanel = () => {
    if (host) {
      host.style.display = "block";
      sess.panel = true;
      saveSess();
      return;
    }
    host = document.createElement("div");
    host.id = "mac-host";
    host.style.cssText = "all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483647;";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        .p { width: 300px; background: #1b1b1f; color: #eee; font: 12px system-ui, sans-serif;
             border-radius: 10px; padding: 10px; box-shadow: 0 4px 20px rgba(0,0,0,.5); }
        .row { display: flex; gap: 6px; margin-top: 6px; align-items: center; }
        .head { display: flex; justify-content: space-between; align-items: center; font-weight: 600; }
        button { flex: 1; padding: 6px; border: 0; border-radius: 6px; cursor: pointer; color: #fff; }
        button:disabled { opacity: .4; cursor: default; }
        #start { background: #2e7d32; } #pause { background: #f9a825; } #stop { background: #c62828; }
        #close { flex: none; width: 24px; padding: 2px; background: #444; }
        input, textarea { width: 100%; box-sizing: border-box; background: #2a2a30; color: #eee;
             border: 1px solid #444; border-radius: 4px; padding: 4px; font: inherit; }
        label { color: #aaa; font-size: 11px; display: block; margin-top: 6px; }
        pre { margin: 6px 0 0; height: 110px; overflow: auto; background: #111; padding: 6px;
              border-radius: 4px; white-space: pre-wrap; word-break: break-word; font-size: 11px; }
        .small { color: #888; font-size: 10px; margin-top: 4px; }
      </style>
      <div class="p">
        <div class="head"><span>Match Auto Clicker</span><button id="close">×</button></div>
        <div class="row"><span>Статус: <b id="state"></b></span><span style="margin-left:auto">Запусков: <b id="count">0</b></span></div>
        <div class="row" style="color:#aaa">Этап: <span id="stage" style="color:#eee">—</span></div>
        <div class="row"><button id="start">Старт</button><button id="pause">Пауза</button><button id="stop">Стоп</button></div>
        <label>Задержка между проверками, мс</label>
        <input id="delay" type="number" min="500" step="100">
        <label>Количество запусков (0 = без ограничения)</label>
        <input id="max" type="number" min="0" step="1">
        <label>Тексты кнопок (по одному на строку)</label>
        <textarea id="phrases" rows="3"></textarea>
        <label>Не нажимать, если на странице есть текст (отдых, таймер)</label>
        <textarea id="block" rows="2"></textarea>
        <pre id="log"></pre>
        <div class="small">Аварийная остановка: Alt+Shift+X</div>
      </div>`;
    document.documentElement.appendChild(host);

    ui = {
      state: root.getElementById("state"),
      count: root.getElementById("count"),
      stage: root.getElementById("stage"),
      start: root.getElementById("start"),
      pause: root.getElementById("pause"),
      stop: root.getElementById("stop"),
      delay: root.getElementById("delay"),
      max: root.getElementById("max"),
      phrases: root.getElementById("phrases"),
      block: root.getElementById("block"),
      log: root.getElementById("log")
    };
    ui.delay.value = settings.delay;
    ui.max.value = settings.maxMatches;
    ui.phrases.value = settings.phrases.join("\n");
    ui.block.value = settings.blockPhrases.join("\n");
    ui.log.textContent = logs.slice(-40).join("\n");

    const readSettings = () => {
      settings.delay = Math.max(500, parseInt(ui.delay.value, 10) || 2000);
      settings.maxMatches = Math.max(0, parseInt(ui.max.value, 10) || 0);
      const ph = ui.phrases.value.split("\n").map((s) => s.trim()).filter(Boolean);
      settings.phrases = ph.length ? ph : DEFAULT_SETTINGS.phrases;
      settings.blockPhrases = ui.block.value.split("\n").map((s) => s.trim()).filter(Boolean);
      saveSettings();
    };
    ui.block.addEventListener("change", readSettings);
    ui.delay.addEventListener("change", readSettings);
    ui.max.addEventListener("change", readSettings);
    ui.phrases.addEventListener("change", readSettings);

    ui.start.addEventListener("click", () => { readSettings(); start(); });
    ui.pause.addEventListener("click", togglePause);
    ui.stop.addEventListener("click", stop);
    root.getElementById("close").addEventListener("click", () => {
      host.style.display = "none";
      sess.panel = false;
      saveSess();
    });

    sess.panel = true;
    saveSess();
    render();
  };

  // аварийная остановка
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.altKey && e.shiftKey && e.code === "KeyX") {
        if (sess.running) stop();
      }
    },
    true
  );

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "showPanel") {
      buildPanel();
      sendResponse({ ok: true });
    }
    return true;
  });

  // ---------- инициализация ----------
  const init = () => {
    if (sess.panel) buildPanel();
    if (sess.running) {
      log("Возобновление после перезагрузки страницы");
      render();
      schedule();
    }
  };

  try {
    chrome.storage.local.get(SETTINGS_KEY, (r) => {
      if (r && r[SETTINGS_KEY]) settings = { ...DEFAULT_SETTINGS, ...r[SETTINGS_KEY] };
      init();
    });
  } catch (e) {
    init();
  }
})();
