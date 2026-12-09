(() => {
  const stateEvent = "mac-automation-visibility";
  const wakeEvent = "mac-animation-wakeup";
  const fallbackInterval = 100;
  const nativeHidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden").get.bind(document);
  const nativeFrame = window.requestAnimationFrame.bind(window);
  const cancelNativeFrame = window.cancelAnimationFrame.bind(window);
  const scheduleTimer = window.setTimeout.bind(window);
  const cancelTimer = window.clearTimeout.bind(window);
  let enabled = false;

  for (const property of ["hidden", "visibilityState", "webkitHidden", "webkitVisibilityState"]) {
    const getter = Object.getOwnPropertyDescriptor(Document.prototype, property)?.get;
    if (!getter) continue;
    Object.defineProperty(document, property, {
      configurable: true,
      get() {
        return enabled ? (property.endsWith("State") ? "visible" : false) : getter.call(document);
      }
    });
  }

  // Keep outstanding frame requests when switching between browser frames and the timer.
  const callbacks = new Map();
  let nextId = 0;
  let pending = null;
  const usingFallback = () => enabled && nativeHidden();

  const cancelPending = () => {
    if (!pending) return;
    if (pending.fallback) cancelTimer(pending.id);
    else cancelNativeFrame(pending.id);
    pending = null;
  };

  const runFrame = (timestamp) => {
    pending = null;
    for (const id of [...callbacks.keys()]) {
      if (!callbacks.has(id)) continue;
      const callback = callbacks.get(id);
      callbacks.delete(id);
      try {
        callback.call(window, timestamp);
      } catch (error) {
        window.reportError(error);
      }
    }
    scheduleFrame();
  };

  const scheduleFrame = () => {
    const fallback = usingFallback();
    if (pending && (pending.fallback !== fallback || !callbacks.size)) cancelPending();
    if (pending || !callbacks.size) return;
    const id = fallback
      ? scheduleTimer(() => runFrame(performance.now()), fallbackInterval)
      : nativeFrame(runFrame);
    pending = { id, fallback };
  };

  window.requestAnimationFrame = (callback) => {
    if (typeof callback !== "function") throw new TypeError("Animation frame callback must be a function");
    const id = ++nextId;
    callbacks.set(id, callback);
    scheduleFrame();
    return id;
  };

  window.cancelAnimationFrame = (id) => {
    callbacks.delete(Number(id));
    scheduleFrame();
  };

  const onVisibilityChange = (event) => {
    scheduleFrame();
    if (event.isTrusted && usingFallback()) event.stopImmediatePropagation();
  };
  window.addEventListener("visibilitychange", onVisibilityChange, true);
  window.addEventListener("webkitvisibilitychange", onVisibilityChange, true);

  window.addEventListener(stateEvent, (event) => {
    const next = event.detail === true;
    if (next === enabled) return;
    enabled = next;
    scheduleFrame();
    if (nativeHidden()) document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  });

  window.addEventListener(wakeEvent, () => {
    if (!usingFallback() || !callbacks.size) return;
    cancelPending();
    runFrame(performance.now());
  });
})();
