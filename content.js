(() => {
  if (window.top !== window) return;
  if (window.__macLoaded) return;
  window.__macLoaded = true;

  const SETTINGS_KEY = "mac_settings";
  const DEFAULT_SETTINGS = {
    mode: "premier",
    contracts: true,
    phrases: ["найти матч", "играть снова", "find match", "play again"],
    // если на странице виден любой из этих текстов — бот ничего не нажимает
    blockPhrases: ["отдых", "перерыв"],
    delay: 2000,
    maxMatches: 0 // 0 = без ограничения
  };

  let settings = { ...DEFAULT_SETTINGS };
  const sess = { running: false, paused: false, panel: false, matches: 0 };
  const saveSess = async () => {
    try {
      const result = await chrome.runtime.sendMessage({ type: "saveSession", state: sess });
      return result?.ok === true;
    } catch {
      return false;
    }
  };
  const saveSettings = () => {
    try { chrome.storage.local.set({ [SETTINGS_KEY]: settings }); } catch (e) {}
  };
  const syncVisibility = () => {
    window.dispatchEvent(new CustomEvent("mac-automation-visibility", { detail: sess.running && !sess.paused }));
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
  };

  // ---------- поиск элементов ----------
  const CLICKABLE =
    "button, a, [role='button'], input[type='button'], input[type='submit'], [class*='btn' i], [class*='button' i]";

  const textOf = (el) =>
    ((el.innerText || el.value || el.getAttribute("aria-label") || "") + "").replace(/\s+/g, " ").trim();

  const label = (text) => text.toLowerCase().replace(/^[▶►▸▷]\s*/u, "").replace(/ё/g, "е");
  const isSiteRush = (text) => /site[\s-]+rush|сайт[\s-]+раш/i.test(text);

  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (el.closest("[hidden], [inert], [aria-hidden='true']")) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
  };

  const isDisabled = (el) =>
    el.disabled ||
    el.matches(":disabled") ||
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
      const hit = items.find((i) => !i.disabled && !isSiteRush(i.text) && i.text.toLowerCase().includes(p));
      if (hit) return hit;
    }
    return null;
  };

  // ---------- обычные матчи ----------
  const TOURNAMENTS = [
    /шоу-?матч сообщества|community showmatch/i,
    /онлайн[-– ]кубок|online cup/i,
    /lan[-– ]инвитационал|lan invitational/i,
    /мейджор|\bmajor\b/i
  ];
  const HIGH_RATING_STAGE = 2;
  const HIGH_RATING_THRESHOLD = 90;
  const readTeamRating = (text) => {
    const rating = text.match(/(?<![\d.,])(\d{1,3})\s*(?:рейтинг\s+команды|team\s+(?:rating|ovr))(?![\p{L}\d])/iu)
      || text.match(/(?:рейтинг\s+команды|team\s+(?:rating|ovr))\s*[:：]?\s*(\d{1,3})(?![\d%])/iu);
    return rating ? Number(rating[1]) : undefined;
  };
  const highRatingAllowed = () => sess.teamRating > HIGH_RATING_THRESHOLD;
  const ENTER = /^(участвовать|enter|enter tournament|join tournament)$/;
  const SCRIM = /^(сыграть скрим|play scrim)$/;
  const REPLAY = /^(играть снова|play again)$/;
  const LIVE_MATCH = /^(сдать (?:этот )?матч|forfeit (?:this )?match|surrender(?: this match)?)\s*\??$/;
  const ROUND = /^(сыграть|play)\s*:\s*\S|^(сыграть матч|начать матч|play match|start match)$/;
  const FORFEIT = /^(сдать турнир|forfeit tournament)$/;
  const CONFIRM_ENTRY = /^(участвовать|подтвердить участие|enter|enter tournament|join tournament|confirm entry)$/;
  const BACK_TO_BRACKET = /^(назад к сетке|вернуться к сетке|back to (?:the )?bracket|return to (?:the )?bracket)$/;
  const BACK_TO_LOBBY = /^(назад в лобби|вернуться в лобби|back to (?:the )?lobby|return to (?:the )?lobby)$/;
  const BACK_TO_PLAY = /^(к турнирам|назад к турнирам|вернуться к турнирам|back to tournaments|return to tournaments|back to play|return to play)$/;
  const TOURNAMENT_ENDED = /вылет\s+на\s+(?:стадии|этапе)|eliminated\s+(?:in|at)(?:\s|:)/i;
  const EXIT_RETRY_DELAY = 6000;
  const RESULT_ACTION = /^(продолжить|далее|закрыть|готово|назад|назад в меню|в меню|continue|next|close|done|back|back to menu)$/;
  const RESULT_TEXT = /(?:^|\n)\s*(?:победа|поражение|ничья|результат(?:ы)? матча|матч заверш[её]н|турнир заверш[её]н|victory|defeat|draw|match result(?:s)?|match complete|tournament complete)(?:\s|[!:.]|$)/i;
  const VICTORY_TEXT = /(?:^|\n)\s*(?:победа|victory|you won)(?:[ \t!:.]*)(?=\n|$)/i;
  const RESULT_HEADING = /^(победа|поражение|ничья|victory|defeat|draw|you won|you lost)[!.]?$/i;
  const OUTCOME_SCORE = /(?:^|\s)(победа|поражение|ничья|victory|defeat|draw|you won|you lost)[!.]?\s+\d+\s*:\s*\d+/i;
  const DECLINE_PROMO = /^(?:нет\s*[,，]?\s*спасибо|no\s*[,]?\s*thanks|no\s*[,]?\s*thank you)[.!]?$/;
  const PROMO_TEXT = /спецпредложени|предложени|акци[яию]|скидк|купить|покупк|стартов\S*\s+набор|special offer|discount|purchase|\bbundle\b|\bbuy\b/i;
  const KNOWN_MODAL = "dialog[open], [role='dialog'], [role='alertdialog']";
  const LONG_WAIT_NOTICE = 60000;
  const PLAY_TAB = /^(играть|play)(?:\s+live)?$/;
  const TEAM_TAB = /^(моя команда|my team)(?:\s+\d+)?$/;
  const CONTRACTS_TAB = /^(контракты|contracts)$/;
  const PREMIER_TAB = /^premier$/;
  const OTHER_MENU_TAB = /^(магазин|shop|предметы|items|стрим|stream|куры|chickens|турниры|tournaments|наборы|packs|рейтинги|rankings|leaderboards)(?:\s+live)?$/;

  const actionLabel = (text) => label(text).replace(/[\u200b-\u200f\u2060\ufeff]/g, "")
    .replace(/^[←‹«❮]\s*|\s*[←‹«❮]$/gu, "").trim();

  const findTournamentExit = (context) => {
    // The elimination footer can render its return control without button semantics.
    const elements = [...context.querySelectorAll("*")];
    const marker = elements.find((el) => {
      const text = el.textContent?.trim() || "";
      return text.length <= 120 && TOURNAMENT_ENDED.test(text) && isVisible(el);
    });
    for (let section = marker?.parentElement; section && section !== context; section = section.parentElement) {
      const candidate = [...section.querySelectorAll("*")].find((el) =>
        BACK_TO_PLAY.test(actionLabel(textOf(el))) &&
        !el.closest("[disabled], [aria-disabled='true'], [inert]") && isVisible(el));
      if (candidate) {
        const control = candidate.closest("button, a, [role='button'], [tabindex]") || candidate;
        const el = section.contains(control) ? control : candidate;
        return { el, name: "назад к турнирам" };
      }
    }
    return undefined;
  };

  const matchOutcome = (section) => {
    const text = section.innerText || "";
    const score = text.match(OUTCOME_SCORE);
    if (score) return { victory: /^(победа|victory|you won)$/i.test(score[1]) };
    if (RESULT_TEXT.test(text)) return { victory: VICTORY_TEXT.test(text) };
    const heading = [...(section.querySelectorAll?.("*") || [])].find((el) =>
      RESULT_HEADING.test(textOf(el)) && isVisible(el));
    return heading ? { victory: /^(победа|victory|you won)/i.test(textOf(heading)) } : null;
  };

  const findMatchExit = (page, modal) => {
    let closest;
    for (const control of page) {
      if (control.disabled || (!BACK_TO_BRACKET.test(control.name) && !BACK_TO_LOBBY.test(control.name))) continue;
      for (let panel = control.el.parentElement, depth = 0; panel && panel !== document.body; panel = panel.parentElement, depth++) {
        if (closest && depth >= closest.depth) break;
        const outcome = matchOutcome(panel);
        const canReplay = BACK_TO_LOBBY.test(control.name) &&
          page.some(({ el, name }) => REPLAY.test(name) && panel.contains(el));
        if (outcome || canReplay || panel === modal) {
          closest = { control, victory: Boolean(outcome?.victory), depth };
          break;
        }
      }
    }
    return closest;
  };

  const findPromoDecline = (page, context) => {
    const inOffer = (el) => {
      for (let panel = el.parentElement; panel && panel !== document.body; panel = panel.parentElement) {
        const text = panel.innerText || "";
        if (text.length > 2500) break;
        if (PROMO_TEXT.test(text)) return true;
        if (panel === context) break;
      }
      return false;
    };
    const button = page.find(({ el, name, disabled }) => !disabled && DECLINE_PROMO.test(name) && inOffer(el));
    if (button) return button.el;
    if (!/(?:нет\s*[,，]?\s*спасибо|no\s*[,]?\s*thank)/i.test(context.innerText || "")) return undefined;
    return [...(context.querySelectorAll?.("*") || [])].find((el) =>
      DECLINE_PROMO.test(actionLabel(textOf(el))) && isVisible(el) &&
      !el.closest("[disabled], [aria-disabled='true'], [inert]") && inOffer(el));
  };

  const ordinaryScreen = (items = []) => {
    const controls = [...document.querySelectorAll("button, a, [role='button'], [role='tab'], input[type='button'], input[type='submit']")]
      .filter((el) => !el.closest("#mac-host") && isVisible(el))
      .map((el) => ({ el, name: actionLabel(textOf(el)), disabled: isDisabled(el) }));
    const semanticControls = new Set(controls.map(({ el }) => el));
    for (const { el, text, disabled } of items) {
      if (semanticControls.has(el)) continue;
      const name = actionLabel(text);
      if ([LIVE_MATCH, BACK_TO_BRACKET, BACK_TO_LOBBY, REPLAY, DECLINE_PROMO].some((pattern) => pattern.test(name))) {
        controls.push({ el, name, disabled });
      }
    }
    const modal = [...document.querySelectorAll(KNOWN_MODAL)].filter(isVisible).at(-1);
    const page = modal ? controls.filter(({ el }) => modal.contains(el)) : controls;
    const find = (pattern) => page.find(({ name, disabled }) => !disabled && pattern.test(name) && !isSiteRush(name));
    const menu = controls.filter(({ el, name }) => {
      if (![PLAY_TAB, TEAM_TAB, CONTRACTS_TAB, PREMIER_TAB, OTHER_MENU_TAB].some((tab) => tab.test(name))) return false;
      if (el.closest("a[href], nav, [role='navigation'], [role='tablist'], [role='tab']")) return true;
      for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const has = (tab) => controls.some((item) => tab.test(item.name) && parent.contains(item.el));
        if (has(PLAY_TAB) && has(TEAM_TAB) && has(CONTRACTS_TAB) && has(PREMIER_TAB)) return true;
      }
      return false;
    });
    const findTab = (pattern) => !modal && menu.find(({ name, disabled }) => !disabled && pattern.test(name));
    const currentTab = menu.find(({ el }) => el.matches(
      "[aria-selected='true'], [aria-pressed='true'], [aria-current='page'], [aria-current='true'], [data-state='active'], .active, .is-active"
    ));
    const entries = controls.filter(({ name }) => ENTER.test(name));
    const cards = [];
    for (const entry of entries) {
      // Поднимаемся от кнопки до её карточки, но не пересекаем другие заявки.
      for (let card = entry.el.parentElement; card && card !== document.body; card = card.parentElement) {
        if (entries.some((other) => other !== entry && card.contains(other.el))) break;
        const cardText = card.innerText || "";
        if (isSiteRush(cardText)) break;
        const stages = TOURNAMENTS.filter((title) => title.test(cardText));
        if (stages.length === 1) {
          cards.push({ ...entry, stage: TOURNAMENTS.indexOf(stages[0]), card });
          break;
        }
        if (stages.length > 1) break;
      }
    }
    cards.sort((a, b) => a.stage - b.stage);

    const hasTournament = controls.some(({ name }) => FORFEIT.test(name));
    const liveMatch = controls.some(({ name }) => LIVE_MATCH.test(name));
    const round = hasTournament ? find(ROUND) : undefined;
    const scrim = find(SCRIM);
    const dashboard = cards.length > 0 || controls.some(({ name }) => SCRIM.test(name));
    const context = modal || document.body;
    const nearbyResult = findMatchExit(page, modal);
    const result = Boolean(nearbyResult) || RESULT_TEXT.test(context?.innerText || "");
    const victory = nearbyResult?.victory ?? VICTORY_TEXT.test(context?.innerText || "");
    const tournamentEnded = TOURNAMENT_ENDED.test(context?.innerText || "");
    const matchExit = nearbyResult?.control || (result || (!liveMatch && !dashboard && !round) ?
      find(BACK_TO_BRACKET) || find(BACK_TO_LOBBY) : undefined);
    const tournamentExit = !liveMatch && (tournamentEnded || !round) &&
      (find(BACK_TO_PLAY) || (tournamentEnded ? findTournamentExit(context) : undefined));
    return { modal, find, findTab, menu, currentTab, page, cards, hasTournament, liveMatch, round, scrim, dashboard, result, victory,
      resultExit: matchExit || tournamentExit, tournamentExit, tournamentEnded, promoDecline: findPromoDecline(page, context) };
  };

  const ordinaryTarget = (screen) => {
    const active = sess.ordinaryActivity;
    const action = (control, kind, activity, detail = "") => control && ({
      el: control.el,
      kind,
      activity,
      key: [kind, activity, control.name, detail].join("|")
    });

    if (screen.resultExit) {
      const activity = BACK_TO_BRACKET.test(screen.resultExit.name) ? "tournament" : null;
      return action(screen.resultExit, screen.resultExit === screen.tournamentExit ? "tournamentExit" : "continue", activity);
    }
    if (screen.tournamentEnded) return null;
    if (screen.round && !(screen.modal && screen.result)) {
      if (requiresHigherRating(screen)) return null;
      return action(screen.round, "match", "tournament");
    }
    if (active || screen.hasTournament) {
      const back = screen.find(BACK_TO_PLAY);
      if (back) return action(back, "continue", null);
    }
    if (screen.result && (active || screen.hasTournament)) {
      const result = screen.find(RESULT_ACTION);
      if (result) return action(result, "continue", active || "tournament");
    }
    const entryStage = sess.ordinaryPending?.entryStage;
    if (screen.modal && TOURNAMENTS[entryStage]?.test(screen.modal.innerText || "")) {
      return action(screen.find(CONFIRM_ENTRY), "confirm", "tournament");
    }
    if (screen.modal || screen.hasTournament || screen.result) return null;
    if (screen.dashboard) {
      const available = screen.cards.filter(({ disabled, stage }) =>
        !disabled && (stage < HIGH_RATING_STAGE || highRatingAllowed()));
      const card = available.find(({ stage }) => stage >= (sess.nextStage || 0)) || available[0];
      if (card) return { ...action(card, "enter", "tournament", String(card.stage)), entryStage: card.stage };
      return action(screen.scrim, "match", "scrim", scrimsToday(document.body.innerText));
    }
    return null;
  };

  const requiresHigherRating = (screen) => {
    if (!screen.round || highRatingAllowed()) return false;
    if (sess.ordinaryStage !== undefined) return sess.ordinaryStage >= HIGH_RATING_STAGE;
    // A bracket can already be open when automation starts.
    for (let panel = screen.round.el.parentElement; panel && panel !== document.body; panel = panel.parentElement) {
      const text = panel.innerText || "";
      const stages = TOURNAMENTS.filter((title) => title.test(text));
      if (stages.length === 1) return TOURNAMENTS.indexOf(stages[0]) >= HIGH_RATING_STAGE;
      if (stages.length > 1) break;
    }
    return false;
  };

  const waitingForScrim = (pending, now) =>
    pending?.key.startsWith("match|scrim|") && now - pending.time < LONG_WAIT_NOTICE;

  const tickOrdinary = (screen) => {
    const pending = sess.ordinaryPending;
    const now = Date.now();
    if (!screen.resultExit && !screen.tournamentEnded && (screen.liveMatch || waitingForScrim(pending, now))) {
      if (screen.liveMatch && pending?.key.startsWith("match|scrim|") && !pending.leftScreen) {
        pending.leftScreen = true;
        saveSess();
      }
      setStage("Матч идёт. Жду результата");
      return;
    }
    const target = ordinaryTarget(screen);

    if (pending && !pending.leftScreen && !target && !screen.dashboard) {
      pending.leftScreen = true;
      saveSess();
    }
    const exiting = target && (target.kind === "tournamentExit" || (target.kind === "continue" && screen.resultExit));
    const retryingExit = exiting && target.key === pending?.key &&
      now - pending.time >= Math.max(EXIT_RETRY_DELAY, settings.delay);
    const waitingForClick = pending && !pending.leftScreen && !retryingExit && (
      target?.key === pending.key ||
      (pending.awaitingEntry && (target?.kind === "enter" || target?.kind === "match") &&
        screen.dashboard && !screen.hasTournament && !screen.modal)
    );
    if (!target || waitingForClick) {
      if (pending && !pending.waitNotified && now - pending.time >= LONG_WAIT_NOTICE) {
        pending.waitNotified = true;
        saveSess();
        log("После «" + pending.text + "» следующий экран ещё не появился. Продолжаю проверять");
      }
      if (screen.tournamentEnded) {
        setStage(target ? "Жду возврата к турнирам" : "Вылет: ищу «Назад к турнирам»");
        return;
      }
      if (requiresHigherRating(screen)) {
        setStage("Для этого этапа нужен OVR выше 90");
        return;
      }
      if (screen.dashboard && !target && !screen.modal && !screen.hasTournament && !screen.result) {
        if (!highRatingAllowed() && screen.cards.some(({ stage, disabled }) => stage >= HIGH_RATING_STAGE && !disabled)) {
          setStage("Для LAN и Мейджора нужен OVR выше 90");
          return;
        }
        if (!settings.contracts) stop();
        setStage("Доступных этапов и скримов нет");
        return;
      }
      setStage(screen.modal ? "Ожидание действия в игровом окне" :
        screen.dashboard && !target ? "Нет доступных этапов и скримов" :
        "Ожидание следующего шага в разделе «Играть»");
      return;
    }
    if (pending && now - pending.time < Math.max(settings.delay, 1500)) return;
    if ((target.kind === "match" || target.kind === "enter") &&
        settings.maxMatches > 0 && sess.matches >= settings.maxMatches) {
      log("Достигнут лимит матчей: " + settings.maxMatches);
      stop();
      return;
    }

    const text = textOf(target.el);
    sess.ordinaryPending = {
      key: target.key,
      time: now,
      text,
      entryStage: target.entryStage,
      awaitingEntry: target.kind === "enter" || target.kind === "confirm"
    };
    sess.ordinaryActivity = target.activity;
    if (target.kind === "enter") {
      sess.ordinaryStage = target.entryStage;
      sess.nextStage = (target.entryStage + 1) % TOURNAMENTS.length;
    } else if (target.activity !== "tournament") {
      delete sess.ordinaryStage;
    }
    if (target.kind === "match") sess.matches++;
    if (target.kind === "continue" && screen.victory && pending?.key.startsWith("match|") && sess.contractRun?.verified) {
      sess.contractRun.wins = (sess.contractRun.wins || 0) + 1;
    }
    saveSess();
    setStage(text);
    if (exiting && !retryingExit && typeof target.el.click === "function") target.el.click();
    else realClick(target.el);
    render();
    log("Клик: «" + text + "»" + (target.kind === "match" ? " (запуск №" + sess.matches + ")" : ""));
  };

  // ---------- контракты ----------
  const CONTRACT_INTERVAL = 15 * 60 * 1000;
  const CONTRACT_STEP_TIMEOUT = 20000;
  const CONTRACT_BOARD = /доска контрактов|contract board/i;
  const TAKE_ORDER = /^(?:взять|принять) (?:заказ|контракт)$|^(?:take|accept) (?:the )?(?:order|contract)$/;
  const ACTIVE_ORDER = /(?:^|\n)[ \t]*(?:активный (?:заказ|контракт)|(?:заказ|контракт) в работе|active (?:order|contract)|(?:order|contract) in progress)[ \t]*(?=[:：\n]|$)/i;
  const ABANDON_ORDER = /^(бросить(?: (?:заказ|контракт))?|abandon(?: (?:order|contract))?)$/;
  const ABANDON_CONFIRM = /бросить (?:заказ|контракт)|abandon (?:order|contract)/i;
  const PROGRESS = /(?:прогресс|progress)[ \t:：]*(?:\n[ \t]*)?(\d+)\s*(?:\/|из|of)\s*(\d+)|\b(\d+)\s*(?:\/|из|of)\s*(\d+)\b/i;
  const STALLED_WINS = 2;
  const SKIP_STALLED_FOR = 24 * 60 * 60 * 1000;
  const ORDER_MARKER = /(?:^|\n)\s*(?:заказ|order)\s*#?\s*\d+/i;
  const ORDER_TASK = /(?:^|\n)[ \t]*(?:задача|objective|task)(?=[\s:：]|$)[ \t]*[:：]?/i;
  const MATCH_WINS_TASK = /выигранн\p{L}*\s+матч|(?<!\p{L})побед(?:а|ы|у|ой|ами)?(?!\p{L})|(?:выиграй(?:те)?|победи(?:те)?)\s|\b(?:match wins?|(?:win|won)\s+(?:\d+\s+)?(?:\w+\s+)?matches|won\s+games)\b/iu;
  const WIN_DESCRIPTION = /(?:^|\n)[ \t]*(?:выиграй(?:те)?|победи(?:те)?|win)\s/i;
  const TASK_COUNT = /^\d+(?:\s*\/\s*\d+)?$/;
  const EXCLUDED_ORDER = /coop keeper|feed\b[^.!?\n]*\bchickens?|(?:по|на)?корм\S*[^.!?\n]*кур|case opener|open(?:s|ing|ed)?\b[^.!?\n]*\b(?:cases?|crates?)|откры\S*[^.!?\n]*(?:кейс|ящик)|(?:кейсы|ящики)\s+откры/i;
  const STARRED_DUPLICATE_ORDER = /(?:слей|слить|слияни\S*|объедин\S*)[^.!?]*дубликат[^.!?]*зв[её]зд|\b(?:merge|fuse)\b[^.!?]*\bduplicates?\b[^.!?]*\bstar(?:red|s)?\b/i;
  const ROSTER_RULES = [
    ["MAIN", /(?:полностью\s+озв[её]зж[её]нн\S*\s+стартов\S*\s+пят[её]рк|fully\s+starred\s+starting\s+five)/i],
    ["AWP", /снайперская пят[её]рка|(?:все|только|пятью?|пят[её]рк\S*|5)\s+снайпер|(?:all|five|5)[ -]snipers?|sniper stack|all[- ]awp/i],
    ["RU", /(?:одн\S*|един\S*)\s+стран|(?:same|one|single)\s+(?:country|nation|nationality)|один флаг|one flag/i],
    ["SPIRIT", /(?:одн\S*|един\S*)\s+организац|(?:same|one|single)\s+(?:org\b|organization|organisation)|стак организации|org stack/i]
  ];
  const SAVE_ROSTER = /^(?:\+\s*)?(?:сохранить состав|save (?:roster|lineup|preset))$/;

  const rosterFor = (text) => ROSTER_RULES.find(([, rule]) => rule.test(text))?.[0];
  const scrimsToday = (text) => text.match(/\b\d+\s*\/\s*200\b/)?.[0] || "";

  const readOrders = (screen) => {
    const buttons = screen.page.filter(({ name }) => TAKE_ORDER.test(name));
    return buttons.flatMap((button) => {
      if (button.disabled) return [];
      for (let card = button.el.parentElement; card && card !== document.body; card = card.parentElement) {
        if (buttons.some((other) => other !== button && card.contains(other.el))) break;
        const text = (card.innerText || "").replace(/\r/g, "");
        const taskHeader = text.match(ORDER_TASK);
        const number = text.match(ORDER_MARKER);
        if (!number || !taskHeader) continue;
        const description = text.slice(0, taskHeader.index);
        const taskBody = text.slice(taskHeader.index + taskHeader[0].length).trimStart();
        const [line = "", nextLine = ""] = taskBody.split("\n", 2).map((value) => value.trim());
        const splitTask = (TASK_COUNT.test(line) && MATCH_WINS_TASK.test(nextLine)) ||
          (MATCH_WINS_TASK.test(line) && TASK_COUNT.test(nextLine) && !/\d/.test(line));
        const task = splitTask ? line + " " + nextLine : line;
        if (!MATCH_WINS_TASK.test(task) && !(TASK_COUNT.test(task) && WIN_DESCRIPTION.test(description))) break;
        const requirement = description + " " + task;
        if (EXCLUDED_ORDER.test(requirement) || STARRED_DUPLICATE_ORDER.test(requirement)) break;

        const reward = taskBody.split("\n").slice(splitTask ? 2 : 1).join("\n");
        const coinMatch = reward.match(/(?:🪙\s*(\d[\d\s.,\u00a0]*)|(\d[\d \t.,\u00a0]*)\s*(?:монет\S*|coins?\b)|(?:монет\S*|coins?\b)\s*[:+]?\s*(\d[\d \t.,\u00a0]*))/iu);
        const coinBadge = /(?:^|\n)\s*(?:монеты|coins)\s*(?=\n|$)/i.test(requirement);
        const coinAmount = coinMatch?.slice(1).find(Boolean) ||
          (coinBadge ? reward.match(/(?:^|\n)[ \t]*\+?(\d[\d \t.,\u00a0]*)[ \t]*(?=\n|$)/)?.[1] : "");
        const coins = Number((coinAmount || "").replace(/\D/g, ""));
        const tasks = Number(task.match(/\b\d+\s*\/\s*(\d+)\b/)?.[1] || task.match(/\d+/)?.[0]) || Infinity;
        const roster = rosterFor(requirement);
        return [{ button, coins, tasks, roster, number: number[0].trim(), key: label(requirement.replace(/\s+/g, " ").trim()) }];
      }
      return [];
    }).sort((a, b) => b.coins - a.coins || a.tasks - b.tasks || Number(Boolean(a.roster)) - Number(Boolean(b.roster)));
  };

  const readActiveOrder = (screen, text) => {
    if (screen.modal) return null;
    const abandon = screen.page.find(({ name }) => ABANDON_ORDER.test(name));
    if (!abandon) return ACTIVE_ORDER.test(text) ? {} : null;
    let roster;
    for (let card = abandon.el.parentElement; card && card !== document.body; card = card.parentElement) {
      if (screen.page.some(({ el, name }) => TAKE_ORDER.test(name) && card.contains(el))) break;
      const cardText = card.innerText || "";
      roster ||= rosterFor(cardText);
      const match = cardText.match(PROGRESS);
      if (!match) continue;
      const done = Number(match[1] ?? match[3]);
      const total = Number(match[2] ?? match[4]);
      if (total > 0 && done <= total) return { abandon, roster, done, total };
    }
    return { abandon, roster };
  };

  const ROSTER_PRESET = /^(main|awp|ru|spirit)(?:\s*[×✕✖x])?$/;
  const SAVED_ROSTER_LABEL = /^([\p{L}\d_-]{1,24})\s*[×✕✖]$/u;
  const PRESET_SELECTED = "[aria-selected='true'], [aria-pressed='true'], [aria-current='true'], [data-active='true'], [data-selected='true'], [data-state='active'], [data-state='on'], .active, .is-active, .selected";
  const rosterControls = (screen) => screen.page.filter(({ name }) =>
    ROSTER_PRESET.test(name) || SAVED_ROSTER_LABEL.test(name));
  const sameRoster = (control, roster) => control?.name.match(ROSTER_PRESET)?.[1].toUpperCase() === roster;
  const selectedRoster = (presets) => {
    const marked = presets.filter(({ el }) => el.matches(PRESET_SELECTED));
    if (marked.length === 1) return marked[0];
    if (marked.length || presets.length < 2) return null;
    // The active saved lineup is outlined in blue in the team toolbar.
    const outlined = presets.filter(({ el }) => {
      const color = getComputedStyle(el).borderTopColor?.match(/\d+/g)?.map(Number);
      return color && (color[3] === undefined || color[3] > 0) &&
        color[2] - color[0] >= 60 && color[2] - color[1] >= 20;
    });
    return outlined.length === 1 ? outlined[0] : null;
  };

  const rememberRating = (rating) => {
    sess.teamRating = rating;
    sess.nextRatingCheckAt = Date.now() + CONTRACT_INTERVAL;
    saveSess();
  };

  const contractClick = (control, phase, detail = {}) => {
    sess.contractStep = { phase, since: Date.now(), ...detail };
    saveSess();
    realClick(control.el);
  };

  const tickContracts = (screen) => {
    if (sess.mode !== "ordinary") return false;
    const step = sess.contractStep;
    const now = Date.now();
    const text = document.body?.innerText || "";
    const board = CONTRACT_BOARD.test(text);
    const pending = sess.ordinaryPending;
    const ordinaryReady = screen.dashboard && !pending?.awaitingEntry && !waitingForScrim(pending, now);
    const ready = !screen.modal && !screen.hasTournament && !screen.liveMatch && !screen.resultExit && ordinaryReady;

    if (!step) {
      if (!ready) return false;
      const contracts = settings.contracts && (sess.nextContractAt || 0) <= now && screen.findTab(CONTRACTS_TAB);
      if (contracts) {
        sess.nextContractAt = now + CONTRACT_INTERVAL;
        contractClick(contracts, "board");
        setStage("Проверяю контракты");
        return true;
      }
      if ((sess.nextRatingCheckAt || 0) <= now &&
          screen.cards.some(({ stage, disabled }) => stage >= HIGH_RATING_STAGE && !disabled)) {
        const team = screen.findTab(TEAM_TAB);
        if (team) {
          sess.nextRatingCheckAt = now + CONTRACT_INTERVAL;
          contractClick(team, "inspectRating");
          setStage("Проверяю OVR команды");
          return true;
        }
      }
      return false;
    } else if (now - step.since < 1500) {
      return true;
    }

    const finish = () => {
      sess.contractStep = null;
      saveSess();
    };
    const goBack = () => {
      const tab = screen.findTab(PLAY_TAB);
      if (tab) {
        contractClick(tab, "return");
        setStage("Возвращаюсь к матчам");
      } else {
        finish();
      }
      return true;
    };
    const timedOut = step && now - step.since >= CONTRACT_STEP_TIMEOUT;
    const openTeam = (roster, followUp) => {
      const team = screen.findTab(TEAM_TAB);
      if (!team) {
        log("Вкладка «Моя команда» не найдена");
        return goBack();
      }
      contractClick(team, "team", { roster, followUp });
      setStage("Проверяю состав " + roster);
      return true;
    };
    const openBoard = (phase) => {
      const tab = screen.findTab(CONTRACTS_TAB);
      if (!tab) return goBack();
      contractClick(tab, phase);
      return true;
    };
    const restoreMain = () => {
      sess.contractRun.restore = true;
      sess.contractRun.verified = false;
      saveSess();
      return openTeam("MAIN", "offers");
    };

    if (step?.phase === "return") {
      if (!board && !screen.find(SAVE_ROSTER)) {
        finish();
        return false;
      }
      if (timedOut) finish();
      return true;
    }

    if (step?.phase === "inspectRating" || step?.phase === "inspectRoster") {
      const rating = !board && !screen.modal ? readTeamRating(text) : undefined;
      if (rating !== undefined) {
        rememberRating(rating);
        log("OVR команды: " + rating);
        return goBack();
      }
      if (timedOut) {
        rememberRating(undefined);
        log("OVR команды не найден");
        return goBack();
      }
      return true;
    }

    if (step?.phase === "team" || step?.phase === "verifyRoster") {
      const presets = board || screen.modal ? [] : rosterControls(screen);
      const selected = selectedRoster(presets);
      if (sameRoster(selected, step.roster)) {
        const rating = readTeamRating(text);
        if (rating !== undefined) rememberRating(rating);
        log("Подтверждён состав " + step.roster);
        if (step.followUp === "offers") {
          sess.contractRun = null;
          return openBoard("board");
        }
        if (sess.contractRun) sess.contractRun.verified = true;
        if (step.followUp === "abandon") return openBoard("abandonCheck");
        return goBack();
      }
      const preset = presets.find((control) => !control.disabled && sameRoster(control, step.roster));
      if (step.phase === "team" && preset) {
        delete sess.teamRating;
        delete sess.nextRatingCheckAt;
        if (sess.contractRun) {
          sess.contractRun.verified = false;
          sess.contractRun.wins = 0;
        }
        contractClick(preset, "verifyRoster", {
          roster: step.roster,
          followUp: step.followUp === "abandon" ? "play" : step.followUp
        });
        log("Выбираю состав " + step.roster);
      } else if (timedOut) {
        if (sess.contractRun) {
          sess.contractRun.verified = false;
          sess.contractRun.wins = 0;
        }
        log("Не удалось подтвердить состав " + step.roster);
        return goBack();
      }
      return true;
    }

    if (step?.phase === "abandon" && screen.modal && !timedOut) {
      const confirm = ABANDON_CONFIRM.test(screen.modal.innerText || "") && screen.find(ABANDON_ORDER);
      if (confirm) contractClick(confirm, "abandonConfirmed");
      return true;
    }

    if (!board) {
      if (timedOut) {
        log("Доска контрактов не появилась");
        return goBack();
      }
      return Boolean(step);
    }

    const orders = readOrders(screen);
    const active = readActiveOrder(screen, text);
    const closed = text.match(/(?:закрытые заказы|closed orders|completed orders)\s*[:：]?\s*(\d[\d \u00a0\u202f]*)/i)?.[1]
      .replace(/\D/g, "");
    const run = sess.contractRun;
    const offerButtons = screen.page.filter(({ name }) => TAKE_ORDER.test(name));
    const boardHasOffers = !screen.modal && offerButtons.some(({ disabled }) => !disabled);
    const closedMore = closed !== undefined && run?.closed !== undefined && Number(closed) > Number(run.closed);

    if (step?.phase === "accepted") {
      if (screen.modal || (!active && orders.some((order) => order.key === step.key || order.number === step.number))) {
        if (!timedOut) return true;
        log("Доска не подтвердила принятие контракта");
        return goBack();
      }
      sess.contractRun = { key: step.key, roster: step.roster, closed: step.closed ?? closed, done: active?.done, total: active?.total, wins: 0 };
      if (step.roster) return openTeam(step.roster, "play");
      return goBack();
    }

    if (!settings.contracts) return goBack();

    if (step?.phase === "abandonCheck") {
      if (active?.abandon && !active.abandon.disabled && run?.verified &&
          active.done === run.done && active.total === run.total && (!active.roster || active.roster === run.roster)) {
        contractClick(active.abandon, "abandon");
        log("Бросаю контракт: прогресс " + run.done + "/" + run.total + " после " + run.wins + " побед составом " + run.roster);
        return true;
      }
      return goBack();
    }
    if (step?.phase === "abandon" || step?.phase === "abandonConfirmed") {
      if (!active && !screen.modal && (boardHasOffers || closed !== undefined) && run) {
        if (run.key) {
          sess.skippedOrders = Object.fromEntries(Object.entries(sess.skippedOrders || {}).filter(([, until]) => until > now));
          sess.skippedOrders[run.key] = now + SKIP_STALLED_FOR;
        }
        return restoreMain();
      }
      if (!timedOut) return true;
      log("Доска не подтвердила отмену контракта");
      return goBack();
    }

    if (run?.restore || (run && !active && !screen.modal && (boardHasOffers || closedMore))) {
      return restoreMain();
    }
    if (active) {
      const current = run || (sess.contractRun = { roster: active.roster, closed, wins: 0 });
      current.closed ??= closed;
      if (active.roster && active.roster !== current.roster) {
        current.roster = active.roster;
        current.verified = false;
        current.wins = 0;
      }
      if (active.done !== undefined) {
        if (active.done !== current.done || active.total !== current.total) current.wins = 0;
        current.done = active.done;
        current.total = active.total;
        log("Прогресс контракта " + active.done + "/" + active.total);
      }
      if (current.roster) {
        const stalled = active.abandon && !active.abandon.disabled && active.done !== undefined &&
          active.done < active.total && current.wins >= STALLED_WINS && current.verified;
        return openTeam(current.roster, stalled ? "abandon" : "play");
      }
      log("На доске уже есть активный контракт");
      return goBack();
    }

    const next = orders.find((order) => (sess.skippedOrders?.[order.key] || 0) <= now);
    if (!screen.modal && next) {
      const { button, number, roster, coins, key } = next;
      contractClick(button, "accepted", { number, roster, key, closed });
      log("Беру контракт " + number + (coins ? " · " + coins + " монет" : ""));
      return true;
    }
    if (!offerButtons.length && !timedOut) {
      setStage("Жду загрузки предложений");
      return true;
    }
    log(boardHasOffers ? "Нет доступных контрактов на победы в матчах" : "Нет доступных кнопок принятия контракта");
    return goBack();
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
  let initialized = false;
  let lastSig = "";
  let lastClickAt = 0;
  let failStreak = 0;
  let lastRouteAt = -Infinity;
  let openedPremier = false;
  let manualTab = "";
  let lastPromo = null;
  let lastPromoAt = 0;
  const TIMER_REFRESH_DELAY = 5 * 60 * 1000;
  const COOLDOWN_TEXT = /(?<![а-яёa-z])(?:таймер|cooldown)(?![а-яёa-z])|следующий матч через|next match in/i;

  const findBlock = () => {
    const pageText = (document.body ? document.body.innerText : "").toLowerCase();
    return (
      settings.blockPhrases
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean)
        .find((p) => pageText.includes(p)) || pageText.match(COOLDOWN_TEXT)?.[0] || null
    );
  };

  const setStage = (text) => {
    if (ui) ui.stage.textContent = text;
  };

  const waitForCooldown = (block) => {
    const now = Date.now();
    if (!block) {
      if (sess.refreshAt) {
        delete sess.refreshAt;
        if (sess.ordinaryPending) sess.ordinaryPending.time = now;
        saveSess();
        log("Таймер исчез, продолжаю");
      }
      return false;
    }

    if (!sess.refreshAt) {
      sess.refreshAt = now + TIMER_REFRESH_DELAY;
      saveSess();
      log("Обнаружен таймер «" + block + "». Обновлю страницу через 5 минут");
    }
    const seconds = Math.max(0, Math.ceil((sess.refreshAt - now) / 1000));
    setStage("Отдых/таймер: обновление через " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0"));
    if (now >= sess.refreshAt) {
      sess.refreshAt = now + TIMER_REFRESH_DELAY;
      if (sess.ordinaryPending) sess.ordinaryPending.time = now;
      saveSess().then((saved) => {
        if (!sess.running || sess.paused) return;
        if (saved) {
          log("Обновляю страницу по таймеру");
          window.location.reload();
        } else {
          log("Автообновление отложено: состояние вкладки не сохранилось");
        }
      });
    }
    return true;
  };

  const routeToMode = (screen, premierTarget) => {
    const ordinary = sess.mode === "ordinary";
    const pattern = ordinary ? PLAY_TAB : PREMIER_TAB;
    const tab = screen.findTab(pattern);
    if (!tab) return false;

    const activeName = screen.currentTab?.name || manualTab;
    const onOrdinaryScreen = screen.dashboard || screen.hasTournament || Boolean(screen.resultExit);
    const onOtherTab = (activeName && !pattern.test(activeName)) || (!ordinary && onOrdinaryScreen);
    if (!onOtherTab) {
      if (screen.currentTab || (ordinary && (onOrdinaryScreen || sess.ordinaryActivity))) return false;
      if (!ordinary && (premierTarget || openedPremier)) return false;
    }
    if (Date.now() - lastRouteAt >= Math.max(settings.delay, 3000)) {
      lastRouteAt = Date.now();
      manualTab = "";
      if (!ordinary) openedPremier = true;
      realClick(tab.el);
      log(ordinary ? "Открываю «Играть»" : "Открываю Premier");
    }
    setStage(ordinary ? "Открываю «Играть»" : "Открываю Premier");
    return true;
  };

  const tick = () => {
    if (!sess.running || sess.paused) return;

    const items = visibleClickables();
    const sig = items.map((i) => i.text + (i.disabled ? "(выкл)" : "")).join(" | ");
    if (sig !== lastSig) {
      lastSig = sig;
      log("Экран: " + (sig.slice(0, 220) || "кнопок нет"));
    }

    const screen = ordinaryScreen(items);
    if (screen.promoDecline) {
      setStage("Закрываю предложение");
      const now = Date.now();
      if (screen.promoDecline !== lastPromo || now - lastPromoAt >= EXIT_RETRY_DELAY) {
        const control = screen.promoDecline;
        if (control !== lastPromo && typeof control.click === "function") control.click();
        else realClick(control);
        lastPromo = control;
        lastPromoAt = now;
        log("Закрываю предложение: «" + textOf(control) + "»");
      }
      return;
    }
    lastPromo = null;
    if (sess.mode === "ordinary" && !screen.modal && sess.contractStep?.phase !== "verifyRoster") {
      const rating = readTeamRating(document.body?.innerText || "");
      if (rating !== undefined && (rating !== sess.teamRating || (sess.nextRatingCheckAt || 0) <= Date.now())) {
        rememberRating(rating);
      }
    }
    if (sess.mode === "ordinary" && (screen.resultExit || screen.tournamentEnded || screen.liveMatch)) {
      if (!screen.liveMatch || screen.resultExit) waitForCooldown(null);
      tickOrdinary(screen);
      return;
    }
    const target = sess.mode === "ordinary" ? null : pickTarget(items);
    if (tickContracts(screen)) return;
    if (routeToMode(screen, target)) return;
    if (waitForCooldown(findBlock())) return;
    if (sess.mode === "ordinary") {
      tickOrdinary(screen);
      return;
    }

    if (screen.dashboard || screen.hasTournament || screen.resultExit) {
      setStage("Ожидание экрана Premier");
      return;
    }

    if (!target) {
      setStage("Ожидание: нужной кнопки нет (матч идёт или загрузка)");
      return;
    }
    openedPremier = true;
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

  const poll = () => {
    if (!initialized || !sess.running || sess.paused) return;
    try { tick(); } catch (e) { log("Ошибка: " + e.message); }
    schedule();
  };

  const schedule = () => {
    clearTimeout(timer);
    if (!sess.running || sess.paused) return;
    let d = Math.max(500, settings.delay) * (0.85 + Math.random() * 0.3);
    if (sess.refreshAt && !sess.paused) d = Math.min(d, Math.max(0, sess.refreshAt - Date.now()));
    timer = setTimeout(poll, d);
  };

  const start = () => {
    sess.running = true;
    sess.paused = false;
    sess.mode = settings.mode;
    sess.matches = 0;
    sess.ordinaryActivity = null;
    sess.ordinaryPending = null;
    delete sess.ordinaryStage;
    delete sess.teamRating;
    delete sess.nextRatingCheckAt;
    sess.nextStage = 0;
    if (sess.mode !== "ordinary") delete sess.contractStep;
    lastRouteAt = -Infinity;
    openedPremier = false;
    failStreak = 0;
    lastClickAt = 0;
    lastSig = "";
    delete sess.refreshAt;
    saveSess();
    syncVisibility();
    log(sess.mode === "ordinary" ? "Запуск: обычные игры" : "Запуск: Premier");
    render();
    schedule();
  };

  const stop = () => {
    sess.running = false;
    sess.paused = false;
    delete sess.refreshAt;
    saveSess();
    syncVisibility();
    clearTimeout(timer);
    setStage("Остановлен");
    log("Остановлено");
    render();
  };

  const togglePause = () => {
    if (!sess.running) return;
    sess.paused = !sess.paused;
    delete sess.refreshAt;
    if (!sess.paused && sess.ordinaryPending) sess.ordinaryPending.time = Date.now();
    saveSess();
    syncVisibility();
    log(sess.paused ? "Пауза" : "Продолжение");
    render();
    schedule();
  };

  // ---------- панель ----------
  let host = null;

  const render = () => {
    if (!ui) return;
    ui.state.textContent = !sess.running ? "Остановлен" : sess.paused ? "Пауза" : "Работает";
    ui.state.style.color = !sess.running ? "#ef5350" : sess.paused ? "#ffb300" : "#66bb6a";
    ui.count.textContent = String(sess.matches);
    ui.mode.disabled = sess.running;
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
    const root = host.attachShadow({ mode: "closed" });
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
        input, textarea, select { width: 100%; box-sizing: border-box; background: #2a2a30; color: #eee;
             border: 1px solid #444; border-radius: 4px; padding: 4px; font: inherit; }
        input[type="checkbox"] { width: auto; margin: 0 4px 0 0; vertical-align: middle; }
        [hidden] { display: none; }
        label { color: #aaa; font-size: 11px; display: block; margin-top: 6px; }
        pre { margin: 6px 0 0; height: 110px; overflow: auto; background: #111; padding: 6px;
              border-radius: 4px; white-space: pre-wrap; word-break: break-word; font-size: 11px; }
        .small { color: #888; font-size: 10px; margin-top: 4px; }
      </style>
      <div class="p">
        <div class="head"><span id="title">Match Auto Clicker</span><button id="close">×</button></div>
        <div class="row"><span>Статус: <b id="state"></b></span><span style="margin-left:auto">Запусков: <b id="count">0</b></span></div>
        <div class="row" style="color:#aaa">Этап: <span id="stage" style="color:#eee">—</span></div>
        <label for="mode">Режим игры</label>
        <select id="mode">
          <option value="ordinary">Играть — обычные игры</option>
          <option value="premier">Premier</option>
        </select>
        <label id="contracts-option"><input id="contracts" type="checkbox">Проверять контракты каждые 15 минут</label>
        <div class="row"><button id="start">Старт</button><button id="pause">Пауза</button><button id="stop">Стоп</button></div>
        <label>Задержка между проверками, мс</label>
        <input id="delay" type="number" min="500" step="100">
        <label>Количество запусков (0 = без ограничения)</label>
        <input id="max" type="number" min="0" step="1">
        <div id="premier-settings">
          <label for="phrases">Тексты кнопок Premier (по одному на строку)</label>
          <textarea id="phrases" rows="3"></textarea>
        </div>
        <label for="block">Текст таймера отдыха (обновление через 5 минут)</label>
        <textarea id="block" rows="2"></textarea>
        <pre id="log"></pre>
        <div class="small">Аварийная остановка: Alt+Shift+X</div>
      </div>`;
    document.documentElement.appendChild(host);
    root.getElementById("title").textContent = "Match Auto Clicker " + chrome.runtime.getManifest().version;

    ui = {
      state: root.getElementById("state"),
      count: root.getElementById("count"),
      stage: root.getElementById("stage"),
      start: root.getElementById("start"),
      pause: root.getElementById("pause"),
      stop: root.getElementById("stop"),
      mode: root.getElementById("mode"),
      contracts: root.getElementById("contracts"),
      contractsOption: root.getElementById("contracts-option"),
      premierSettings: root.getElementById("premier-settings"),
      delay: root.getElementById("delay"),
      max: root.getElementById("max"),
      phrases: root.getElementById("phrases"),
      block: root.getElementById("block"),
      log: root.getElementById("log")
    };
    ui.delay.value = settings.delay;
    ui.mode.value = sess.running ? (sess.mode || "premier") : settings.mode;
    ui.contracts.checked = settings.contracts;
    ui.contractsOption.hidden = ui.mode.value !== "ordinary";
    ui.premierSettings.hidden = ui.mode.value === "ordinary";
    ui.max.value = settings.maxMatches;
    ui.phrases.value = settings.phrases.join("\n");
    ui.block.value = settings.blockPhrases.join("\n");
    ui.log.textContent = logs.slice(-40).join("\n");

    const readSettings = () => {
      settings.mode = ui.mode.value;
      settings.contracts = ui.contracts.checked;
      ui.contractsOption.hidden = settings.mode !== "ordinary";
      ui.premierSettings.hidden = settings.mode === "ordinary";
      settings.delay = Math.max(500, parseInt(ui.delay.value, 10) || 2000);
      settings.maxMatches = Math.max(0, parseInt(ui.max.value, 10) || 0);
      const ph = ui.phrases.value.split("\n").map((s) => s.trim()).filter(Boolean);
      settings.phrases = ph.length ? ph : DEFAULT_SETTINGS.phrases;
      settings.blockPhrases = ui.block.value.split("\n").map((s) => s.trim()).filter(Boolean);
      saveSettings();
    };
    ui.block.addEventListener("change", readSettings);
    ui.mode.addEventListener("change", readSettings);
    ui.contracts.addEventListener("change", readSettings);
    ui.delay.addEventListener("change", readSettings);
    ui.max.addEventListener("change", readSettings);
    ui.phrases.addEventListener("change", readSettings);

    ui.start.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      readSettings();
      start();
    });
    ui.pause.addEventListener("click", (event) => { if (event.isTrusted) togglePause(); });
    ui.stop.addEventListener("click", (event) => { if (event.isTrusted) stop(); });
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
      if (e.isTrusted && e.altKey && e.shiftKey && e.code === "KeyX") {
        if (sess.running) stop();
      }
    },
    true
  );

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg && msg.type === "showPanel") {
      ready.then(() => {
        buildPanel();
        sendResponse({ ok: true });
      }).catch(() => sendResponse({ ok: false }));
      return true;
    }
    if (msg?.type === "checkGame" && document.hidden) {
      if (initialized && sess.running && !sess.paused) window.dispatchEvent(new Event("mac-animation-wakeup"));
      poll();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) poll();
  });

  document.addEventListener("click", (event) => {
    if (!sess.running || !event.isTrusted) return;
    const screen = ordinaryScreen();
    const tab = screen.menu.find(({ el }) => el.contains(event.target));
    if (tab) manualTab = tab.name;
    const run = sess.contractRun;
    const preset = screen.find(SAVE_ROSTER) && rosterControls(screen).find(({ el }) => el.contains(event.target));
    if (preset || (tab && TEAM_TAB.test(tab.name))) {
      delete sess.teamRating;
      delete sess.nextRatingCheckAt;
      if (preset && run?.verified && !sameRoster(preset, run.roster)) {
        run.verified = false;
        run.wins = 0;
      }
      saveSess();
    }
  }, true);

  // ---------- инициализация ----------
  const init = () => {
    initialized = true;
    syncVisibility();
    if (sess.panel) buildPanel();
    if (sess.running) {
      log("Возобновление после перезагрузки страницы");
      render();
      schedule();
    }
  };

  const ready = Promise.allSettled([
    chrome.storage.local.get(SETTINGS_KEY),
    chrome.runtime.sendMessage({ type: "loadSession" })
  ]).then(([storedSettings, storedSession]) => {
    if (storedSettings.status === "fulfilled" && storedSettings.value?.[SETTINGS_KEY]) {
      settings = { ...DEFAULT_SETTINGS, ...storedSettings.value[SETTINGS_KEY] };
    }
    if (storedSession.status === "fulfilled" && storedSession.value?.ok && storedSession.value.state) {
      Object.assign(sess, storedSession.value.state);
    }
    init();
  });
})();
