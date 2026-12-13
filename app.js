(() => {
  const STORAGE_KEY = "xuxu-rest-v1";
  const TIMER_KEY = "xuxu-rest-timer-v1";
  const END_ALERT_KEY = "xuxu-rest-end-alert-v1";
  const BG_SCHEDULE_KEY = "xuxu-rest-bg-schedule-v1";
  const BACKUP_APP_ID = "xuxu-rest-minutes";
  const BACKUP_VERSION = 1;
  const SW_PATH = "./sw.js";
  const NTFY_KEY = "xuxu-rest-ntfy-v1";
  const NTFY_SERVER = "https://ntfy.sh";
  const NTFY_MIN_DELAY_SEC = 10;
  const NTFY_GRACE_SEC = 3;
  const NOTIFY_TITLE = "休息時間到";
  const NOTIFY_BODY = "煦煦的休息時間結束了";
  const NOTIFY_TAG_PREFIX = "xuxu-rest-end-";
  const SUBJECTS = ["國文", "數學", "英文"];
  const POINT_MINUTES = 5;
  const SUBJECT_CAP = 20;
  const DAY_CAP = 60;
  const PERFECT_BONUS = 5;
  const LEDGER_LIMIT = 200;
  const DAY_HISTORY_LIMIT = 45;
  const PREPAID_TIMER_MAX = 180;
  const TREND_DAYS = 7;
  const QUALIFY_SCORE = 85;
  const PRACTICE_BONUS_THRESHOLD = 3;
  const PRACTICE_BONUS_MINUTES = 5;
  const QUEST_DEFS = [
    {
      id: "perfect-moon",
      title: "滿月光輝",
      detail: "今日登錄一次 100 分",
      celebrate: "滿分！月環為你亮一整圈。",
    },
    {
      id: "tri-subject",
      title: "三科齊修",
      detail: "國文、數學、英文各至少一次 ≥85",
      celebrate: "三科都達標，九尾齊展。",
    },
    {
      id: "keep-rising",
      title: "狐火更旺",
      detail: "任一科今日最高分高於昨日同科",
      celebrate: "比昨天更高，狐火又旺一分。",
    },
    {
      id: "first-fire",
      title: "月下初火",
      detail: "今日至少一科 ≥85",
      celebrate: "今天的第一簇狐火已點亮。",
    },
    {
      id: "moon-practice",
      title: "月下勤練",
      detail: "今日至少登錄一次練習（不限分數）；滿三次另＋5 分（每日一次）",
      celebrate: "有練就有進度，月下狐狸看見你了。",
      soft: true,
    },
  ];

  const defaultState = () => ({
    balance: 0,
    day: todayKey(),
    regularBySubject: Object.fromEntries(SUBJECTS.map((s) => [s, 0])),
    todayRegular: 0,
    todayOvertime: 0,
    todayBonus: 0,
    todayPracticeBonus: 0,
    todayRedeemed: 0,
    todayManualDeducted: 0,
    allowOvertimeEarn: true,
    endSoundOn: true,
    bgEndNotifyOn: true,
    ledger: [],
    dayHistory: {},
    questCelebrated: {},
  });

  let pendingDeduct = null;
  let pendingPrepaidTimer = null;

  let state = load();
  let selectedSubject = "國文";
  let selectedPurpose = "電視";
  let selectedFunding = "balance"; // "balance" | "prepaid"
  let selectedStatsDay = todayKey();
  let timer = {
    running: false,
    paused: false,
    endAt: null,
    remainingMs: 0,
    startedWithMs: 0,
    purpose: "電視",
    sessionId: null,
    intervalId: null,
    prepaid: false,
    prepaidCharged: 0,
  };
  let finishing = false;
  let audioCtx = null;
  let audioUnlocked = false;
  let fallbackAudio = null;
  let endAlert = {
    id: null,
    shown: false,
    acked: false,
    effectsPlayed: false,
    notified: false,
    charge: 0,
    purpose: "",
  };
  let swRegistration = null;
  let swRegisterAttempted = false;
  let swRegisterFailed = false;
  let swScheduleMode = null;
  let ntfyConfig = loadNtfyConfig();
  const notifiedSessionIds = new Set();

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function dayKeyFromIso(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const merged = { ...defaultState(), ...parsed };
      if (!merged.dayHistory || typeof merged.dayHistory !== "object") {
        merged.dayHistory = {};
      }
      if (!Number.isFinite(merged.todayRedeemed)) merged.todayRedeemed = 0;
      if (!Number.isFinite(merged.todayManualDeducted)) merged.todayManualDeducted = 0;
      if (!Number.isFinite(merged.todayPracticeBonus)) merged.todayPracticeBonus = 0;
      if (typeof merged.endSoundOn !== "boolean") merged.endSoundOn = true;
      if (typeof merged.bgEndNotifyOn !== "boolean") merged.bgEndNotifyOn = true;
      if (!merged.questCelebrated || typeof merged.questCelebrated !== "object") {
        merged.questCelebrated = {};
      }
      migrateLedger(merged);
      rebuildDayHistoryFromLedger(merged);
      return merged;
    } catch {
      return defaultState();
    }
  }

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function persistTimer() {
    if (!timer.running && !timer.paused) {
      localStorage.removeItem(TIMER_KEY);
      return;
    }
    localStorage.setItem(
      TIMER_KEY,
      JSON.stringify({
        running: timer.running,
        paused: timer.paused,
        endAt: timer.endAt,
        remainingMs: timer.remainingMs,
        startedWithMs: timer.startedWithMs,
        purpose: timer.purpose,
        sessionId: timer.sessionId,
        prepaid: Boolean(timer.prepaid),
        prepaidCharged: Number(timer.prepaidCharged) || 0,
      })
    );
  }

  function isPrepaidDebtKind(kind) {
    return kind === "manual_deduct" || kind === "prepaid_timer";
  }

  function clearPersistedTimer() {
    localStorage.removeItem(TIMER_KEY);
  }

  function loadPersistedTimer() {
    try {
      const raw = localStorage.getItem(TIMER_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function emptyDayBucket() {
    return {
      scores: Object.fromEntries(SUBJECTS.map((s) => [s, []])),
      regular: 0,
      overtime: 0,
      bonus: 0,
      practiceBonus: 0,
      redeemed: 0,
      manualDeducted: 0,
    };
  }

  function ensureDayBucket(target, day) {
    if (!target.dayHistory[day]) {
      target.dayHistory[day] = emptyDayBucket();
    }
    const bucket = target.dayHistory[day];
    if (!bucket.scores) bucket.scores = Object.fromEntries(SUBJECTS.map((s) => [s, []]));
    SUBJECTS.forEach((s) => {
      if (!Array.isArray(bucket.scores[s])) bucket.scores[s] = [];
    });
    bucket.regular = Number(bucket.regular) || 0;
    bucket.overtime = Number(bucket.overtime) || 0;
    bucket.bonus = Number(bucket.bonus) || 0;
    bucket.practiceBonus = Number(bucket.practiceBonus) || 0;
    bucket.redeemed = Number(bucket.redeemed) || 0;
    bucket.manualDeducted = Number(bucket.manualDeducted) || 0;
    return bucket;
  }

  function pruneDayHistory(target) {
    const keys = Object.keys(target.dayHistory || {}).sort(compareDayKeysDesc);
    if (keys.length <= DAY_HISTORY_LIMIT) return;
    keys.slice(DAY_HISTORY_LIMIT).forEach((k) => {
      delete target.dayHistory[k];
    });
  }

  function compareDayKeysDesc(a, b) {
    const pa = a.split("-").map(Number);
    const pb = b.split("-").map(Number);
    for (let i = 0; i < 3; i += 1) {
      if (pa[i] !== pb[i]) return pb[i] - pa[i];
    }
    return 0;
  }

  function formatDayLabel(day) {
    const parts = String(day).split("-").map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return day;
    const label = `${parts[1]}/${parts[2]}`;
    return day === todayKey() ? `${label}（今天）` : label;
  }

  function shiftDayKey(day, deltaDays) {
    const parts = String(day).split("-").map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return day;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    d.setDate(d.getDate() + deltaDays);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function scoresForDay(day) {
    const bucket = state.dayHistory?.[day];
    const scores = bucket?.scores || {};
    return Object.fromEntries(
      SUBJECTS.map((s) => [s, Array.isArray(scores[s]) ? scores[s].map(Number).filter(Number.isFinite) : []])
    );
  }

  function bestScore(list) {
    if (!list || !list.length) return null;
    return Math.max(...list);
  }

  function dayHasQualifying(day) {
    const scores = scoresForDay(day);
    return SUBJECTS.some((s) => scores[s].some((n) => n >= QUALIFY_SCORE));
  }

  function computeStreak(today = todayKey()) {
    let cursor = today;
    if (!dayHasQualifying(cursor)) {
      cursor = shiftDayKey(cursor, -1);
    }
    let streak = 0;
    while (dayHasQualifying(cursor)) {
      streak += 1;
      cursor = shiftDayKey(cursor, -1);
      if (streak > DAY_HISTORY_LIMIT) break;
    }
    return streak;
  }

  function dayHasAnyPractice(day) {
    const scores = scoresForDay(day);
    return SUBJECTS.some((s) => scores[s].length > 0);
  }

  function evaluateQuests(day = todayKey()) {
    const todayScores = scoresForDay(day);
    const yesterdayScores = scoresForDay(shiftDayKey(day, -1));
    const hasPractice = dayHasAnyPractice(day);
    const hasFirst = SUBJECTS.some((s) => todayScores[s].some((n) => n >= QUALIFY_SCORE));
    const triOk = SUBJECTS.every((s) => todayScores[s].some((n) => n >= QUALIFY_SCORE));
    const rising = SUBJECTS.some((s) => {
      const todayBest = bestScore(todayScores[s]);
      const yBest = bestScore(yesterdayScores[s]);
      return todayBest != null && yBest != null && todayBest > yBest;
    });
    const perfect = SUBJECTS.some((s) => todayScores[s].some((n) => n === 100));
    return {
      "moon-practice": hasPractice,
      "first-fire": hasFirst,
      "tri-subject": triOk,
      "keep-rising": rising,
      "perfect-moon": perfect,
    };
  }

  function practiceEncourageCopy(score) {
    const s = Number(score);
    if (!Number.isFinite(s)) return "今天有練就有進度，狐狸替你記下一筆。";
    if (s >= QUALIFY_SCORE) return "達標了！休息分鐘仍依原規則入帳。";
    const gap = QUALIFY_SCORE - s;
    if (gap <= 0) return "今天有練就有進度，狐狸替你記下一筆。";
    if (gap === 1) return "今天有練就有進度 · 離 85 只差 1 分，九尾陪你再試";
    if (s >= 70) return `今天有練就有進度 · 離 85 還差 ${gap} 分，狐火已近`;
    return `今天有練就有進度 · 離 85 還差 ${gap} 分，月下慢慢練就好`;
  }

  /** Count today's practice score logs (each earn ledger / dayHistory score push). */
  function countPracticeAttempts(day = todayKey()) {
    const scores = scoresForDay(day);
    return SUBJECTS.reduce((n, s) => n + (scores[s]?.length || 0), 0);
  }

  function hasPracticeBonusForDay(day = todayKey()) {
    if (day === state.day && (Number(state.todayPracticeBonus) || 0) > 0) return true;
    const bucket = state.dayHistory?.[day];
    if ((Number(bucket?.practiceBonus) || 0) > 0) return true;
    return (state.ledger || []).some((item) => {
      const d = item.dayKey || dayKeyFromIso(item.at);
      return d === day && item.kind === "practice_bonus";
    });
  }

  /**
   * Once per calendar day: after the 3rd practice log (any score), +5 rest minutes
   * via creditMinutesAgainstDebt. Does not change the ≥85 points formula.
   */
  function maybeGrantPracticeBonus(day = todayKey()) {
    if (hasPracticeBonusForDay(day)) return null;
    if (countPracticeAttempts(day) < PRACTICE_BONUS_THRESHOLD) return null;

    const settle = creditMinutesAgainstDebt(PRACTICE_BONUS_MINUTES);
    if (day === state.day) {
      state.todayPracticeBonus = (Number(state.todayPracticeBonus) || 0) + PRACTICE_BONUS_MINUTES;
    }
    const bucket = ensureDayBucket(state, day);
    bucket.practiceBonus = (Number(bucket.practiceBonus) || 0) + PRACTICE_BONUS_MINUTES;

    addLedger({
      kind: "practice_bonus",
      title: "勤練三次獎勵",
      detail: [
        `今日練習滿 ${PRACTICE_BONUS_THRESHOLD} 次`,
        `＋${PRACTICE_BONUS_MINUTES} 分休息`,
        settle.repaid > 0 ? `抵扣預支 ${settle.repaid} · 實得 ${settle.credited}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      delta: PRACTICE_BONUS_MINUTES,
      repaid: settle.repaid,
      credited: settle.credited,
      minutes: PRACTICE_BONUS_MINUTES,
    });
    return settle;
  }

  function clearLogToast() {
    const el = document.getElementById("logToast");
    if (!el) return;
    el.hidden = true;
    el.classList.remove("warn", "encourage");
    if (el._t) clearTimeout(el._t);
  }

  function showPracticeBonusCelebrate(settle) {
    const dialog = document.getElementById("questCelebrate");
    const title = document.getElementById("questCelebrateTitle");
    const body = document.getElementById("questCelebrateBody");
    const meta = document.getElementById("questCelebrateMeta");
    const seal = dialog?.querySelector(".mini-seal");
    if (!dialog || !title || !body || !meta) return;
    clearLogToast();
    dialog.classList.add("is-soft");
    title.textContent = "勤練三次";
    body.textContent = `勤練三次，獲得休息 ${PRACTICE_BONUS_MINUTES} 分`;
    if (settle?.repaid > 0) {
      meta.textContent = `已先抵扣預支 ${settle.repaid} 分 · 實得 ${settle.credited} 分`;
    } else {
      meta.textContent = "已入帳休息錢包 · 與達標換分分開計算";
    }
    if (seal) {
      seal.textContent = "獎";
      seal.classList.remove("gold");
      seal.classList.add("lake");
    }
    dialog.hidden = false;
  }

  function celebratedIdsForDay(day) {
    const bag = state.questCelebrated && typeof state.questCelebrated === "object" ? state.questCelebrated : {};
    const list = bag[day];
    return Array.isArray(list) ? list.filter((id) => typeof id === "string") : [];
  }

  function markQuestsCelebrated(day, ids) {
    if (!ids.length) return;
    if (!state.questCelebrated || typeof state.questCelebrated !== "object") {
      state.questCelebrated = {};
    }
    const prev = new Set(celebratedIdsForDay(day));
    ids.forEach((id) => prev.add(id));
    state.questCelebrated[day] = [...prev];
    const keys = Object.keys(state.questCelebrated).sort(compareDayKeysDesc);
    keys.slice(14).forEach((k) => {
      delete state.questCelebrated[k];
    });
  }

  function hideQuestCelebrate() {
    const el = document.getElementById("questCelebrate");
    if (!el) return;
    el.hidden = true;
    el.classList.remove("is-soft");
  }

  function showQuestCelebrate(quest, scoreHint = null) {
    const dialog = document.getElementById("questCelebrate");
    const title = document.getElementById("questCelebrateTitle");
    const body = document.getElementById("questCelebrateBody");
    const meta = document.getElementById("questCelebrateMeta");
    const seal = dialog?.querySelector(".mini-seal");
    if (!dialog || !title || !body || !meta || !quest) return;
    const soft = Boolean(quest.soft);
    dialog.classList.toggle("is-soft", soft);
    title.textContent = soft ? `「${quest.title}」記下一筆` : `完成「${quest.title}」`;
    if (soft && Number.isFinite(Number(scoreHint)) && Number(scoreHint) < QUALIFY_SCORE) {
      body.textContent = practiceEncourageCopy(scoreHint);
    } else {
      body.textContent = quest.celebrate;
    }
    meta.textContent = soft
      ? "不另加休息分鐘 · 九尾只送鼓勵"
      : "休息分鐘仍依原規則計算 · 九尾只送祝賀";
    if (seal) {
      seal.textContent = soft ? "練" : "狐";
      seal.classList.toggle("gold", !soft);
      seal.classList.toggle("lake", soft);
    }
    dialog.hidden = false;
  }

  function maybeCelebrateNewQuests(beforeMap, afterMap, day = todayKey(), scoreHint = null) {
    const celebrated = new Set(celebratedIdsForDay(day));
    const newlyDone = QUEST_DEFS.filter((q) => afterMap[q.id] && !beforeMap[q.id] && !celebrated.has(q.id));
    if (!newlyDone.length) return null;
    markQuestsCelebrated(
      day,
      newlyDone.map((q) => q.id)
    );
    save();
    const shown = newlyDone[0];
    showQuestCelebrate(shown, scoreHint);
    return shown;
  }

  function renderQuestsAndProgress() {
    const day = todayKey();
    const status = evaluateQuests(day);
    const listEl = document.getElementById("questList");
    const lede = document.getElementById("questLede");
    const streakCopy = document.getElementById("streakCopy");
    const trendEl = document.getElementById("trendCharts");
    if (!listEl || !streakCopy || !trendEl) return;

    const doneCount = QUEST_DEFS.filter((q) => status[q.id]).length;
    if (lede) {
      lede.textContent =
        doneCount === QUEST_DEFS.length
          ? "今日任務全數完成，月下九尾點頭。"
          : `月下九尾出題：已完成 ${doneCount}/${QUEST_DEFS.length}。`;
    }

    const displayOrder = ["moon-practice", "first-fire", "keep-rising", "tri-subject", "perfect-moon"];
    const byId = Object.fromEntries(QUEST_DEFS.map((q) => [q.id, q]));
    const practiceCount = countPracticeAttempts(day);
    const practiceBonusDone = hasPracticeBonusForDay(day);
    listEl.innerHTML = displayOrder
      .map((id) => {
        const q = byId[id];
        if (!q) return "";
        const done = Boolean(status[id]);
        const soft = Boolean(q.soft);
        let detail = q.detail;
        if (id === "moon-practice") {
          detail = practiceBonusDone
            ? `今日已練 ${practiceCount} 次 · 勤練三次＋${PRACTICE_BONUS_MINUTES} 已領`
            : `今日已練 ${practiceCount}/${PRACTICE_BONUS_THRESHOLD} 次（滿三次＋${PRACTICE_BONUS_MINUTES} 分，每日一次）`;
        }
        return `<li class="quest-item${done ? " is-done" : ""}${soft ? " is-soft" : ""}">
          <span class="quest-check" aria-hidden="true">${done ? (soft ? "練" : "印") : ""}</span>
          <div class="quest-copy">
            <strong>${escapeHtml(q.title)}</strong>
            <span>${escapeHtml(detail)}</span>
          </div>
        </li>`;
      })
      .join("");

    const streak = computeStreak(day);
    const todayOk = dayHasQualifying(day);
    streakCopy.innerHTML =
      streak > 0
        ? `月下連修 <strong>${streak}</strong> 日${
            todayOk ? "" : "<small>今天尚未達標，連日暫計至昨日</small>"
          }`
        : `月下連修 0 日<small>登錄一筆 ≥85，點燃連日</small>`;

    const days = [];
    for (let i = TREND_DAYS - 1; i >= 0; i -= 1) {
      days.push(shiftDayKey(day, -i));
    }

    trendEl.innerHTML = SUBJECTS.map((subject) => {
      const bars = days
        .map((d) => {
          const best = bestScore(scoresForDay(d)[subject]);
          if (best == null) {
            return `<div class="trend-bar is-empty" title="${escapeHtml(formatDayLabel(d))} · 尚無"><i style="height:3px"></i></div>`;
          }
          const pct = Math.max(4, Math.round((best / 100) * 100));
          const pass = best >= QUALIFY_SCORE;
          const practice = !pass;
          return `<div class="trend-bar has-score${pass ? " is-pass" : ""}${
            practice ? " is-practice" : ""
          }" title="${escapeHtml(formatDayLabel(d))} · ${best}${
            pass ? "（達標）" : "（勤練）"
          }"><i style="height:${pct}%"></i></div>`;
        })
        .join("");
      return `<div class="trend-row"><strong>${subject}</strong><div class="trend-bars" aria-label="${subject}近七日">${bars}</div></div>`;
    }).join("");
  }

  function migrateLedger(target) {
    target.ledger = (target.ledger || []).map((item) => {
      if (item.kind) return item;
      const day = dayKeyFromIso(item.at) || target.day;
      const title = String(item.title || "");
      const scoreMatch = title.match(/^(國文|數學|英文)\s+(\d+)\s*分$/);
      if (scoreMatch) {
        return {
          ...item,
          kind: "earn",
          subject: scoreMatch[1],
          score: Number(scoreMatch[2]),
          dayKey: day,
          regular: Math.max(0, Number(item.delta) || 0),
          overtime: 0,
          bonus: 0,
        };
      }
      if (title === "休息時間到" || title === "結束休息") {
        const mins = Math.abs(Number(item.delta) || 0);
        return {
          ...item,
          kind: "redeem",
          dayKey: day,
          minutes: mins,
        };
      }
      return { ...item, dayKey: day, kind: item.kind || "other" };
    });
  }

  function rebuildDayHistoryFromLedger(target) {
    const fromLedger = {};
    (target.ledger || []).forEach((item) => {
      const day = item.dayKey || dayKeyFromIso(item.at);
      if (!day) return;
      if (!fromLedger[day]) fromLedger[day] = emptyDayBucket();
      const bucket = fromLedger[day];
      if (item.kind === "earn" && item.subject && SUBJECTS.includes(item.subject)) {
        if (Number.isFinite(item.score)) bucket.scores[item.subject].push(Number(item.score));
        bucket.regular += Number(item.regular) || 0;
        bucket.overtime += Number(item.overtime) || 0;
        bucket.bonus += Number(item.bonus) || 0;
      } else if (item.kind === "practice_bonus") {
        bucket.practiceBonus += Number(item.minutes) || Number(item.delta) || 0;
      } else if (item.kind === "redeem") {
        bucket.redeemed += Number(item.minutes) || Math.abs(Number(item.delta) || 0);
      } else if (isPrepaidDebtKind(item.kind)) {
        bucket.manualDeducted += Number(item.minutes) || Math.abs(Number(item.delta) || 0);
      } else if (item.kind === "prepaid_timer_refund") {
        bucket.manualDeducted = Math.max(
          0,
          bucket.manualDeducted - (Number(item.minutes) || Math.abs(Number(item.delta) || 0))
        );
      }
    });

    const merged = {};
    const days = new Set([
      ...Object.keys(target.dayHistory || {}),
      ...Object.keys(fromLedger),
      target.day || todayKey(),
    ]);

    days.forEach((day) => {
      const prev = target.dayHistory?.[day];
      const led = fromLedger[day];
      const bucket = emptyDayBucket();
      SUBJECTS.forEach((s) => {
        const prevScores = Array.isArray(prev?.scores?.[s]) ? prev.scores[s] : [];
        const ledScores = Array.isArray(led?.scores?.[s]) ? led.scores[s] : [];
        // Prefer the richer score list (ledger may be truncated).
        bucket.scores[s] = ledScores.length >= prevScores.length ? [...ledScores] : [...prevScores];
      });
      bucket.regular = Math.max(Number(prev?.regular) || 0, Number(led?.regular) || 0);
      bucket.overtime = Math.max(Number(prev?.overtime) || 0, Number(led?.overtime) || 0);
      bucket.bonus = Math.max(Number(prev?.bonus) || 0, Number(led?.bonus) || 0);
      bucket.practiceBonus = Math.max(Number(prev?.practiceBonus) || 0, Number(led?.practiceBonus) || 0);
      bucket.redeemed = Math.max(Number(prev?.redeemed) || 0, Number(led?.redeemed) || 0);
      bucket.manualDeducted = Math.max(
        Number(prev?.manualDeducted) || 0,
        Number(led?.manualDeducted) || 0
      );
      merged[day] = bucket;
    });

    // Live today counters are authoritative for the current day totals.
    const today = target.day || todayKey();
    if (!merged[today]) merged[today] = emptyDayBucket();
    merged[today].regular = Number(target.todayRegular) || 0;
    merged[today].overtime = Number(target.todayOvertime) || 0;
    merged[today].bonus = Number(target.todayBonus) || 0;
    merged[today].practiceBonus = Number(target.todayPracticeBonus) || 0;
    merged[today].redeemed = Number(target.todayRedeemed) || 0;
    merged[today].manualDeducted = Number(target.todayManualDeducted) || 0;

    target.dayHistory = merged;
    pruneDayHistory(target);
  }

  function syncTodayIntoHistory() {
    const bucket = ensureDayBucket(state, state.day);
    bucket.regular = state.todayRegular || 0;
    bucket.overtime = state.todayOvertime || 0;
    bucket.bonus = state.todayBonus || 0;
    bucket.practiceBonus = state.todayPracticeBonus || 0;
    bucket.redeemed = state.todayRedeemed || 0;
    bucket.manualDeducted = state.todayManualDeducted || 0;
  }

  function rollDayIfNeeded() {
    const key = todayKey();
    if (state.day === key) {
      syncTodayIntoHistory();
      return;
    }
    syncTodayIntoHistory();
    state.day = key;
    state.regularBySubject = Object.fromEntries(SUBJECTS.map((s) => [s, 0]));
    state.todayRegular = 0;
    state.todayOvertime = 0;
    state.todayBonus = 0;
    state.todayPracticeBonus = 0;
    state.todayRedeemed = 0;
    state.todayManualDeducted = 0;
    ensureDayBucket(state, key);
    pruneDayHistory(state);
    // balance carries over (including negative 預支 debt)
    save();
    if (selectedStatsDay !== key && !state.dayHistory[selectedStatsDay]) {
      selectedStatsDay = key;
    }
  }

  function debtMinutes() {
    return state.balance < 0 ? Math.abs(state.balance) : 0;
  }

  function formatBalanceCopy() {
    const debt = debtMinutes();
    if (debt > 0) {
      return { value: debt, label: "尚欠", unit: "分", isDebt: true };
    }
    return { value: state.balance, label: "剩餘可用", unit: "分", isDebt: false };
  }

  /** Credit earned minutes against outstanding 預支 debt first; balance is the only debt source. */
  function creditMinutesAgainstDebt(earned) {
    const total = Math.max(0, Number(earned) || 0);
    const debtBefore = debtMinutes();
    const repaid = Math.min(debtBefore, total);
    const credited = total - repaid;
    state.balance += total;
    return {
      earned: total,
      debtBefore,
      repaid,
      credited,
      debtAfter: debtMinutes(),
    };
  }

  function recentPrepaidLedger(limit = 5) {
    return (state.ledger || [])
      .filter((item) => isPrepaidDebtKind(item.kind) || item.kind === "prepaid_timer_refund")
      .slice(0, limit);
  }

  function syncFundingModeButtons() {
    const balanceBtn = document.getElementById("fundingBalanceBtn");
    const prepaidBtn = document.getElementById("fundingPrepaidBtn");
    const usable = Math.max(0, state.balance);
    if (usable <= 0) {
      selectedFunding = "prepaid";
    }
    if (balanceBtn) {
      balanceBtn.disabled = usable <= 0;
      balanceBtn.classList.toggle("active", selectedFunding === "balance");
      balanceBtn.setAttribute("aria-pressed", selectedFunding === "balance" ? "true" : "false");
    }
    if (prepaidBtn) {
      prepaidBtn.classList.toggle("active", selectedFunding === "prepaid");
      prepaidBtn.setAttribute("aria-pressed", selectedFunding === "prepaid" ? "true" : "false");
    }
  }

  function updateTimerSetupCopy() {
    const setup = document.getElementById("timerSetup");
    const hint = document.getElementById("timerFundingHint");
    const debtHint = document.getElementById("timerDebtHint");
    const startBtn = document.getElementById("startTimerBtn");
    const input = document.getElementById("timerMinutes");
    const usable = Math.max(0, state.balance);
    const debt = debtMinutes();
    const prepaidMode = selectedFunding === "prepaid";

    if (setup) setup.classList.toggle("is-prepaid-mode", prepaidMode);

    if (hint) {
      if (prepaidMode) {
        hint.innerHTML = `預支模式：先把這次分鐘記成欠額再倒數。目前可用 <strong id="timerAvail">${usable}</strong> 分`;
      } else {
        hint.innerHTML = `用賺到的時間倒數。剩餘 <strong id="timerAvail">${usable}</strong> 分`;
      }
    } else {
      const availEl = document.getElementById("timerAvail");
      if (availEl) availEl.textContent = String(usable);
    }

    if (debtHint) {
      if (prepaidMode) {
        debtHint.hidden = false;
        debtHint.textContent =
          debt > 0
            ? `目前尚欠 ${debt} 分；提早結束只會留下實際用掉的預支。`
            : `沒有可用餘額也能開始；確認後會寫入預支流水。`;
      } else if (debt > 0) {
        debtHint.hidden = false;
        debtHint.textContent = `目前尚欠預支 ${debt} 分。可用餘額時走「用餘額」；要再預支請改選「預支休息」。`;
      } else if (usable <= 0) {
        debtHint.hidden = false;
        debtHint.textContent = "沒有可用分鐘時，請改選「預支休息」，或先去記成績換點。";
      } else {
        debtHint.hidden = true;
        debtHint.textContent = "";
      }
    }

    if (startBtn) {
      if (prepaidMode) {
        startBtn.innerHTML = `開始預支休息<small>確認後倒數</small>`;
      } else {
        startBtn.innerHTML = `開始倒數<small>月亮開始走</small>`;
      }
    }

    if (input && !timer.running && !timer.paused) {
      if (prepaidMode) {
        input.max = String(PREPAID_TIMER_MAX);
        const current = Number(input.value);
        if (!Number.isFinite(current) || current < 1) {
          input.value = "10";
        } else if (current > PREPAID_TIMER_MAX) {
          input.value = String(PREPAID_TIMER_MAX);
        }
      } else {
        input.max = String(Math.max(1, usable || 1));
        const current = Number(input.value);
        if (!Number.isFinite(current) || current < 1) {
          input.value = String(Math.max(1, usable || 1));
        } else if (usable > 0 && current > usable) {
          input.value = String(usable);
        }
      }
    }
  }

  function todayDebtRepaidFromLedger() {
    const day = state.day || todayKey();
    return (state.ledger || []).reduce((sum, item) => {
      if (item.kind !== "earn") return sum;
      const itemDay = item.dayKey || dayKeyFromIso(item.at);
      if (itemDay !== day) return sum;
      return sum + (Math.max(0, Number(item.repaid) || 0));
    }, 0);
  }

  function debtRepaidForDay(day) {
    if (day === state.day) return todayDebtRepaidFromLedger();
    return (state.ledger || []).reduce((sum, item) => {
      if (item.kind !== "earn") return sum;
      const itemDay = item.dayKey || dayKeyFromIso(item.at);
      if (itemDay !== day) return sum;
      return sum + (Math.max(0, Number(item.repaid) || 0));
    }, 0);
  }

  function scoreToPoints(score) {
    const s = Number(score);
    if (!Number.isFinite(s) || s <= 84) return 0;
    if (s > 100) return 0;
    return 1 + Math.floor((s - 85) / 5);
  }

  function computeAward(subject, score) {
    const points = scoreToPoints(score);
    const regularWanted = points * POINT_MINUTES;
    const subjectLeft = Math.max(0, SUBJECT_CAP - (state.regularBySubject[subject] || 0));
    const dayLeft = Math.max(0, DAY_CAP - state.todayRegular);
    const regularGranted = Math.min(regularWanted, subjectLeft, dayLeft);
    const overtimeWanted = Math.max(0, regularWanted - regularGranted);
    const overtimeGranted = state.allowOvertimeEarn !== false ? overtimeWanted : 0;
    const bonus = Number(score) === 100 ? PERFECT_BONUS : 0;
    return {
      points,
      regularWanted,
      regularGranted,
      overtimeGranted,
      bonus,
      total: regularGranted + overtimeGranted + bonus,
      hardCapped: overtimeWanted > 0 && overtimeGranted === 0,
      softOvertime: overtimeGranted > 0,
    };
  }

  function addLedger(entry) {
    state.ledger.unshift({
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      at: new Date().toISOString(),
      dayKey: state.day,
      ...entry,
    });
    state.ledger = state.ledger.slice(0, LEDGER_LIMIT);
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function getRemainingMs() {
    if (timer.running && timer.endAt != null) {
      return Math.max(0, timer.endAt - Date.now());
    }
    return Math.max(0, timer.remainingMs);
  }

  function updateCountdownDisplay() {
    const sec = Math.ceil(getRemainingMs() / 1000);
    document.getElementById("countdown").textContent = formatTime(sec);
    const ring = document.getElementById("timerRingFg");
    if (ring) {
      const total = timer.startedWithMs > 0 ? timer.startedWithMs : 1;
      const frac = Math.min(1, Math.max(0, getRemainingMs() / total));
      ring.style.strokeDashoffset = String(703.7 * (1 - frac));
    }
  }

  function showTimerRunUi() {
    document.getElementById("timerSetup").hidden = true;
    document.getElementById("timerRun").hidden = false;
    document.getElementById("purposeTag").textContent = `用途：${timer.purpose}`;
    const prepaidTag = document.getElementById("prepaidRunTag");
    if (prepaidTag) {
      prepaidTag.hidden = !timer.prepaid;
      prepaidTag.textContent = timer.prepaid
        ? `預支休息中 · 已先入帳 ${timer.prepaidCharged || 0} 分`
        : "";
    }
    document.getElementById("pauseTimerBtn").textContent = timer.paused ? "繼續" : "暫停";
    updateCountdownDisplay();
    updateBgNotifyStatusUi();
  }

  function showTimerSetupUi() {
    document.getElementById("timerSetup").hidden = false;
    document.getElementById("timerRun").hidden = true;
    updateBgNotifyStatusUi();
  }

  function clearTickInterval() {
    if (timer.intervalId != null) {
      clearInterval(timer.intervalId);
      timer.intervalId = null;
    }
  }

  function startTickInterval() {
    clearTickInterval();
    timer.intervalId = setInterval(syncFromWallClock, 250);
  }

  function ensureAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function ensureFallbackAudio() {
    if (fallbackAudio) return fallbackAudio;
    try {
      // Short sine beep as data-URI; unlocks with play() on user gesture.
      const sampleRate = 22050;
      const seconds = 0.18;
      const samples = Math.floor(sampleRate * seconds);
      const data = new Uint8Array(44 + samples * 2);
      const view = new DataView(data.buffer);
      const writeStr = (offset, str) => {
        for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
      };
      writeStr(0, "RIFF");
      view.setUint32(4, 36 + samples * 2, true);
      writeStr(8, "WAVE");
      writeStr(12, "fmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, "data");
      view.setUint32(40, samples * 2, true);
      for (let i = 0; i < samples; i += 1) {
        const t = i / sampleRate;
        const env = Math.min(1, i / 200) * Math.min(1, (samples - i) / 400);
        const sample = Math.sin(2 * Math.PI * 880 * t) * 0.35 * env;
        view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample)) * 0x7fff, true);
      }
      let binary = "";
      for (let i = 0; i < data.length; i += 1) binary += String.fromCharCode(data[i]);
      fallbackAudio = new Audio(`data:audio/wav;base64,${btoa(binary)}`);
      fallbackAudio.preload = "auto";
      return fallbackAudio;
    } catch {
      return null;
    }
  }

  function unlockAudio() {
    const ctx = ensureAudio();
    if (ctx) {
      try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0.0001;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.02);
        audioUnlocked = true;
      } catch {
        // ignore unlock failures
      }
      ctx.resume().then(() => {
        audioUnlocked = true;
      }).catch(() => {});
    }
    const beep = ensureFallbackAudio();
    if (beep) {
      try {
        beep.muted = true;
        const p = beep.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            beep.pause();
            beep.currentTime = 0;
            beep.muted = false;
            audioUnlocked = true;
          }).catch(() => {
            beep.muted = false;
          });
        } else {
          beep.muted = false;
        }
      } catch {
        // ignore
      }
    }
  }

  function playWebAudioChime() {
    const ctx = ensureAudio();
    if (!ctx) return false;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
      // Still try; if still suspended the notes may be silent.
    }
    try {
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99]; // C5 E5 G5
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const t0 = now + i * 0.14;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.32);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.34);
      });
      return ctx.state === "running";
    } catch {
      return false;
    }
  }

  function playFallbackBeeps() {
    const beep = ensureFallbackAudio();
    if (!beep) return false;
    try {
      beep.pause();
      beep.currentTime = 0;
      beep.muted = false;
      const p = beep.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {});
      }
      // Two follow-up beeps for a simple chime pattern.
      setTimeout(() => {
        try {
          beep.currentTime = 0;
          beep.play().catch(() => {});
        } catch {
          // ignore
        }
      }, 220);
      setTimeout(() => {
        try {
          beep.currentTime = 0;
          beep.play().catch(() => {});
        } catch {
          // ignore
        }
      }, 440);
      return true;
    } catch {
      return false;
    }
  }

  function playTimeUpChime() {
    if (state.endSoundOn === false) return false;
    const webOk = playWebAudioChime();
    if (webOk) return true;
    return playFallbackBeeps();
  }

  function vibrateTimeUp() {
    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return false;
    try {
      return Boolean(navigator.vibrate([180, 80, 180, 80, 260]));
    } catch {
      return false;
    }
  }

  function supportsNotificationApi() {
    return typeof Notification !== "undefined";
  }

  function notificationPermissionLabel() {
    if (!supportsNotificationApi()) return "不支援";
    const perm = Notification.permission;
    if (perm === "granted") return "已允許";
    if (perm === "denied") return "被拒";
    return "尚未設定";
  }

  function getPlatformInfo() {
    const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
    const isIOS =
      /iPad|iPhone|iPod/.test(ua) ||
      (typeof navigator !== "undefined" && navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    const standalone =
      (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
      (typeof navigator !== "undefined" && navigator.standalone === true);
    return { isIOS, isAndroid, standalone };
  }

  function loadNtfyConfig() {
    try {
      const parsed = JSON.parse(localStorage.getItem(NTFY_KEY) || "null");
      if (parsed && typeof parsed === "object") {
        return {
          on: parsed.on === true,
          topic: typeof parsed.topic === "string" ? parsed.topic : "",
          pending: parsed.pending && parsed.pending.id ? parsed.pending : null,
        };
      }
    } catch {
      // ignore
    }
    return { on: false, topic: "", pending: null };
  }

  function saveNtfyConfig() {
    try {
      localStorage.setItem(NTFY_KEY, JSON.stringify(ntfyConfig));
    } catch {
      // ignore
    }
  }

  function ensureNtfyTopic() {
    if (ntfyConfig.topic) return ntfyConfig.topic;
    const bytes = new Uint8Array(10);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else bytes.forEach((_, i) => (bytes[i] = Math.floor(Math.random() * 256)));
    ntfyConfig.topic = `xuxu-rest-${Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("")}`;
    saveNtfyConfig();
    return ntfyConfig.topic;
  }

  /** Returns the ntfy message id, or null. delaySec omitted = deliver now. */
  async function ntfyPublish({ message, delaySec }) {
    const body = {
      topic: ensureNtfyTopic(),
      title: NOTIFY_TITLE,
      message,
      tags: ["crescent_moon"],
      priority: 4,
      click: new URL("./", location.href).href,
    };
    if (delaySec) body.delay = `${Math.ceil(delaySec)}s`;
    try {
      const res = await fetch(NTFY_SERVER, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) return null;
      const json = await res.json();
      return json && json.id ? String(json.id) : null;
    } catch {
      return null;
    }
  }

  async function ntfyCancelPending() {
    const pending = ntfyConfig.pending;
    if (!pending) return;
    ntfyConfig.pending = null;
    saveNtfyConfig();
    try {
      await fetch(`${NTFY_SERVER}/${encodeURIComponent(pending.topic)}/${encodeURIComponent(pending.id)}`, {
        method: "DELETE",
      });
    } catch {
      // best effort; the server may still deliver the message
    }
  }

  async function ntfyScheduleFor(payload) {
    await ntfyCancelPending();
    if (!ntfyConfig.on) return false;
    const delaySec = Math.ceil((Number(payload.endAt) - Date.now()) / 1000) + NTFY_GRACE_SEC;
    if (delaySec < NTFY_MIN_DELAY_SEC) return false;
    const id = await ntfyPublish({ message: payload.body, delaySec });
    if (!id) return false;
    ntfyConfig.pending = { id, topic: ntfyConfig.topic, sessionId: payload.sessionId, endAt: payload.endAt };
    saveNtfyConfig();
    return true;
  }

  function ntfyArmedForTimer() {
    const pending = ntfyConfig.pending;
    return Boolean(
      ntfyConfig.on && pending && timer.sessionId && pending.sessionId === timer.sessionId && timer.running
    );
  }

  /** level: off | blocked | pending | ready | partial | armed */
  function getBgAlertStatus() {
    const optedIn = state.bgEndNotifyOn !== false;
    const plat = getPlatformInfo();
    const permission = supportsNotificationApi() ? Notification.permission : "unsupported";
    const live = timer.running && timer.endAt != null;
    const ntfyOk = ntfyArmedForTimer();

    if (!optedIn && !ntfyConfig.on) {
      return { level: "off", summary: "背景提醒：已關閉" };
    }
    if (plat.isIOS && !plat.standalone && permission === "unsupported" && !ntfyConfig.on) {
      return {
        level: "blocked",
        summary: "背景提醒：未啟用 — iPhone 請先「加入主畫面」，再從主畫面圖示開啟",
      };
    }
    if (ntfyOk) {
      return { level: "armed", summary: "背景提醒：已啟用（ntfy 伺服器會在時間到時推播）" };
    }
    if (permission === "unsupported") {
      return { level: "blocked", summary: "背景提醒：此瀏覽器不支援系統通知" };
    }
    if (!optedIn) {
      return { level: "off", summary: "背景提醒：系統通知已關閉" };
    }
    if (permission === "denied") {
      return { level: "blocked", summary: "背景提醒：通知被拒 — 請到系統／瀏覽器設定重新允許" };
    }
    if (permission === "default") {
      return { level: "pending", summary: "背景提醒：尚未允許通知 — 按「開始倒數」時會詢問" };
    }
    if (swRegisterFailed) {
      return { level: "partial", summary: "背景提醒：Service Worker 無法使用，只有 App 開著時會提醒" };
    }
    if (!live) {
      return {
        level: "ready",
        summary: plat.isIOS && !plat.standalone
          ? "背景提醒：已允許，但要從主畫面圖示開啟才可靠"
          : "背景提醒：已允許，開始倒數後會排程",
      };
    }
    if (swScheduleMode === "trigger") {
      return { level: "armed", summary: "背景提醒：已啟用（已排程給系統，時間到會自動跳通知）" };
    }
    return {
      level: "partial",
      summary: plat.standalone
        ? "背景提醒：盡力模式 — 手機凍結 App 時可能延遲；建議開啟 ntfy 備援"
        : "背景提醒：盡力模式 — 離開 App 後可能收不到；請加入主畫面，或開啟 ntfy 備援",
    };
  }

  function buildBgTips() {
    const plat = getPlatformInfo();
    const tips = ["允許通知（開始倒數時會詢問一次）"];
    if (!plat.standalone) tips.push("把網頁「加入主畫面」，之後從主畫面圖示開啟（iPhone 必須）");
    if (plat.isAndroid || !plat.isIOS) tips.push("Android：電池設為「不受限制」，並別在多工畫面把 App 滑掉");
    if (plat.isIOS) tips.push("iPhone：勿開「專注模式」擋掉通知；系統版本需 iOS 16.4 以上");
    tips.push("瀏覽器不能保證在背景準時執行；要最穩請開啟下方 ntfy 備援");
    return tips;
  }

  function updateBgNotifyStatusUi() {
    const toggle = document.getElementById("bgEndNotifyToggle");
    if (toggle) toggle.checked = state.bgEndNotifyOn !== false;

    const status = getBgAlertStatus();
    const permLabel = notificationPermissionLabel();

    const statusEl = document.getElementById("bgNotifyStatus");
    if (statusEl) {
      statusEl.textContent = `${status.summary}（通知權限：${permLabel}）`;
      statusEl.dataset.level = status.level;
    }
    const hintEl = document.getElementById("bgNotifyHint");
    if (hintEl) {
      hintEl.textContent = "在其他 App 時用系統通知提醒「休息時間到」。要收到通知：" +
        buildBgTips().map((t, i) => `${i + 1}. ${t}`).join("；");
    }
    const runEl = document.getElementById("timerBgStatus");
    if (runEl) {
      runEl.textContent = status.summary;
      runEl.dataset.level = status.level;
    }
    const setupEl = document.getElementById("timerBgSetupHint");
    if (setupEl) {
      const needsAttention = status.level === "blocked" || status.level === "pending" || status.level === "off";
      setupEl.hidden = !needsAttention;
      setupEl.textContent = needsAttention ? `${status.summary}。細節在「設定」。` : "";
      setupEl.dataset.level = status.level;
    }
    updateNtfyUi();
  }

  function updateNtfyUi() {
    const toggle = document.getElementById("ntfyToggle");
    const box = document.getElementById("ntfyBox");
    if (toggle) toggle.checked = ntfyConfig.on;
    if (box) box.hidden = !ntfyConfig.on;
    if (!ntfyConfig.on) return;
    const topic = ensureNtfyTopic();
    const topicEl = document.getElementById("ntfyTopic");
    if (topicEl) topicEl.textContent = topic;
    const link = document.getElementById("ntfyLink");
    if (link) link.href = `${NTFY_SERVER}/${topic}`;
  }

  function postToServiceWorker(message) {
    return new Promise((resolve) => {
      const worker =
        swRegistration && (swRegistration.active || swRegistration.waiting || swRegistration.installing);
      if (!worker) {
        resolve({ ok: false, reason: "no-worker" });
        return;
      }
      try {
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), 1500);
        channel.port1.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data || { ok: true });
        };
        worker.postMessage(message, [channel.port2]);
      } catch {
        resolve({ ok: false, reason: "post-failed" });
      }
    });
  }

  async function ensureServiceWorker() {
    if (swRegistration) return swRegistration;
    if (swRegisterAttempted) return null;
    swRegisterAttempted = true;
    if (!("serviceWorker" in navigator)) {
      swRegisterFailed = true;
      return null;
    }
    try {
      swRegistration = await navigator.serviceWorker.register(SW_PATH, { scope: "./" });
      swRegisterFailed = false;
      try {
        // Messages posted to a still-installing worker can be lost on first run.
        await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
      } catch {
        // ignore
      }
      return swRegistration;
    } catch (err) {
      swRegisterFailed = true;
      swRegistration = null;
      console.warn("Service worker registration failed; page Notification fallback only.", err);
      return null;
    }
  }

  /** Only call from a user gesture (Start Rest / settings toggle). */
  async function requestBgNotifyPermissionFromGesture() {
    if (state.bgEndNotifyOn === false) {
      updateBgNotifyStatusUi();
      return supportsNotificationApi() ? Notification.permission : "denied";
    }
    // Must run synchronously inside the click handler: Safari drops the user gesture after any await.
    let permissionRequest = null;
    if (supportsNotificationApi() && Notification.permission === "default") {
      try {
        permissionRequest = Notification.requestPermission();
      } catch {
        permissionRequest = null;
      }
    }
    if (permissionRequest) {
      try {
        await permissionRequest;
      } catch {
        // ignore
      }
    }
    await ensureServiceWorker();
    updateBgNotifyStatusUi();
    return supportsNotificationApi() ? Notification.permission : "denied";
  }

  function clearPersistedBgSchedule() {
    try {
      localStorage.removeItem(BG_SCHEDULE_KEY);
    } catch {
      // ignore
    }
  }

  function persistBgSchedule(payload) {
    try {
      if (!payload) {
        clearPersistedBgSchedule();
        return;
      }
      localStorage.setItem(BG_SCHEDULE_KEY, JSON.stringify(payload));
    } catch {
      // ignore
    }
  }

  function readPersistedBgSchedule() {
    try {
      const raw = localStorage.getItem(BG_SCHEDULE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed?.sessionId || !parsed?.endAt) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function buildBgSchedulePayload() {
    if (!timer.sessionId || timer.endAt == null) return null;
    return {
      endAt: Number(timer.endAt),
      sessionId: String(timer.sessionId),
      purpose: timer.purpose || "",
      title: NOTIFY_TITLE,
      body: NOTIFY_BODY,
    };
  }

  async function cancelBgEndSchedule(sessionId, { keepShown = false } = {}) {
    clearPersistedBgSchedule();
    swScheduleMode = null;
    ntfyCancelPending();
    await postToServiceWorker({
      type: "cancel",
      sessionId: sessionId || undefined,
      keepShown,
    });
    updateBgNotifyStatusUi();
  }

  async function scheduleBgEndAlert() {
    if (!timer.running || timer.endAt == null || !timer.sessionId) {
      await cancelBgEndSchedule();
      return;
    }
    if (state.bgEndNotifyOn === false) {
      await postToServiceWorker({ type: "cancel", sessionId: timer.sessionId });
      swScheduleMode = null;
      const payload = buildBgSchedulePayload();
      if (payload && ntfyConfig.on) await ntfyScheduleFor(payload);
      else await ntfyCancelPending();
      updateBgNotifyStatusUi();
      return;
    }
    const payload = buildBgSchedulePayload();
    if (!payload) return;
    persistBgSchedule(payload);
    await ensureServiceWorker();
    const reply = await postToServiceWorker({ type: "schedule", ...payload });
    swScheduleMode = reply && reply.ok ? reply.mode || "sw-timer" : null;
    if (swScheduleMode !== "trigger") {
      await ntfyScheduleFor(payload);
    }
    updateBgNotifyStatusUi();
  }

  function markSessionNotified(sessionId) {
    if (!sessionId) return;
    notifiedSessionIds.add(String(sessionId));
  }

  function wasSessionNotified(sessionId) {
    if (!sessionId) return false;
    return notifiedSessionIds.has(String(sessionId));
  }

  async function showSystemEndNotification(sessionId, { force = false } = {}) {
    if (state.bgEndNotifyOn === false) return false;
    if (!supportsNotificationApi() || Notification.permission !== "granted") return false;
    if (!force && !document.hidden) return false;

    const id = String(sessionId || endAlert.id || "");
    if (!id) return false;
    if (wasSessionNotified(id) || (endAlert.id === id && endAlert.notified)) return false;
    // Claim immediately so concurrent finish + UI paths cannot spam.
    markSessionNotified(id);
    if (endAlert.id === id) endAlert.notified = true;

    const tag = `${NOTIFY_TAG_PREFIX}${id}`;
    const options = {
      body: NOTIFY_BODY,
      lang: "zh-Hant",
      tag,
      renotify: true,
      requireInteraction: true,
      silent: false,
      icon: "assets/icon-192.png",
      badge: "assets/icon-192.png",
      vibrate: [180, 80, 180, 80, 260],
      data: { sessionId: id, url: "./" },
    };

    let shown = false;
    await ensureServiceWorker();
    if (swRegistration && typeof swRegistration.showNotification === "function") {
      try {
        const existing = swRegistration.getNotifications
          ? await swRegistration.getNotifications({ tag })
          : [];
        if (existing.length === 0) {
          await swRegistration.showNotification(NOTIFY_TITLE, options);
        }
        shown = true;
      } catch {
        shown = false;
      }
    }

    if (!shown) {
      try {
        const n = new Notification(NOTIFY_TITLE, options);
        if (typeof n.addEventListener === "function") {
          n.addEventListener("click", () => {
            try {
              window.focus();
            } catch {
              // ignore
            }
            try {
              n.close();
            } catch {
              // ignore
            }
          });
        }
        shown = true;
      } catch {
        shown = false;
      }
    }

    if (shown) {
      // Best-effort vibrate when the page can still run (hidden tab on Android).
      vibrateTimeUp();
    }
    return shown;
  }

  async function notifyRestEndedIfNeeded(sessionId) {
    return showSystemEndNotification(sessionId || endAlert.id, { force: false });
  }

  function clearPersistedEndAlert() {
    try {
      sessionStorage.removeItem(END_ALERT_KEY);
    } catch {
      // ignore
    }
    try {
      localStorage.removeItem(END_ALERT_KEY);
    } catch {
      // ignore
    }
  }

  function persistEndAlert() {
    if (!endAlert.id || endAlert.acked) {
      clearPersistedEndAlert();
      return;
    }
    const payload = JSON.stringify({
      id: endAlert.id,
      shown: endAlert.shown,
      acked: false,
      effectsPlayed: Boolean(endAlert.effectsPlayed),
      notified: Boolean(endAlert.notified),
      charge: endAlert.charge,
      purpose: endAlert.purpose,
    });
    try {
      sessionStorage.setItem(END_ALERT_KEY, payload);
    } catch {
      // ignore
    }
    // localStorage survives tab discard / some mobile reloads where sessionStorage does not.
    try {
      localStorage.setItem(END_ALERT_KEY, payload);
    } catch {
      // ignore
    }
  }

  function readPersistedEndAlert() {
    const sources = [];
    try {
      sources.push(sessionStorage.getItem(END_ALERT_KEY));
    } catch {
      // ignore
    }
    try {
      sources.push(localStorage.getItem(END_ALERT_KEY));
    } catch {
      // ignore
    }
    for (const raw of sources) {
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.id && !parsed.acked) return parsed;
      } catch {
        // ignore corrupt
      }
    }
    return null;
  }

  function loadPendingEndAlert() {
    const parsed = readPersistedEndAlert();
    if (!parsed) {
      clearPersistedEndAlert();
      return;
    }
    endAlert = {
      id: parsed.id,
      shown: Boolean(parsed.shown),
      acked: false,
      effectsPlayed: Boolean(parsed.effectsPlayed),
      notified: Boolean(parsed.notified),
      charge: Number(parsed.charge) || 0,
      purpose: parsed.purpose || "",
    };
    // Always show modal; retry effects if they never landed (bg tab / autoplay).
    showEndAlertUi({ playEffects: !endAlert.effectsPlayed });
  }

  function openEndAlertModal() {
    const modal = document.getElementById("endAlert");
    if (!modal) return;
    modal.hidden = false;
    modal.removeAttribute("hidden");
    modal.setAttribute("aria-hidden", "false");
  }

  function showEndAlertUi({ playEffects } = { playEffects: false }) {
    const modal = document.getElementById("endAlert");
    if (!modal || !endAlert.id || endAlert.acked) return;

    const meta = document.getElementById("endAlertMeta");
    const body = document.getElementById("endAlertBody");
    if (body) body.textContent = "月亮走完這一圈了，回來看看錢包吧。";
    if (meta) {
      meta.textContent = endAlert.charge > 0
        ? `已扣除 ${endAlert.charge} 分${endAlert.purpose ? ` · ${endAlert.purpose}` : ""}`
        : endAlert.purpose
          ? `用途：${endAlert.purpose}`
          : "";
    }

    openEndAlertModal();
    endAlert.shown = true;

    if (playEffects && !endAlert.effectsPlayed) {
      const sounded = playTimeUpChime();
      const vibrated = vibrateTimeUp();
      // System notification only when backgrounded (and opted in); modal/sound stay in-app.
      if (!endAlert.notified && document.hidden) {
        notifyRestEndedIfNeeded(endAlert.id).then((shown) => {
          if (shown) {
            endAlert.notified = true;
            persistEndAlert();
          }
        });
      } else if (wasSessionNotified(endAlert.id)) {
        endAlert.notified = true;
      }
      // Retry later if still backgrounded / audio locked; stop once something worked
      // or we clearly attempted while unlocked & visible.
      if (
        sounded ||
        vibrated ||
        state.endSoundOn === false ||
        (!document.hidden && audioUnlocked)
      ) {
        endAlert.effectsPlayed = true;
      }
    }

    persistEndAlert();

    const ack = document.getElementById("endAlertAck");
    if (ack) {
      setTimeout(() => {
        try {
          ack.focus();
        } catch {
          // ignore
        }
      }, 30);
    }
  }

  function fireRestEndAlert({ id, charge, purpose }) {
    if (!id) return;
    if (endAlert.acked && endAlert.id === id) return;
    if (endAlert.id === id && endAlert.shown) {
      showEndAlertUi({ playEffects: !endAlert.effectsPlayed });
      return;
    }
    endAlert = {
      id,
      shown: false,
      acked: false,
      effectsPlayed: false,
      notified: false,
      charge: Number(charge) || 0,
      purpose: purpose || "",
    };
    showEndAlertUi({ playEffects: true });
  }

  function acknowledgeEndAlert() {
    if (!endAlert.id) {
      hideEndAlertUi();
      return;
    }
    const ackedId = endAlert.id;
    endAlert.acked = true;
    endAlert.shown = true;
    endAlert.effectsPlayed = true;
    endAlert.notified = true;
    markSessionNotified(ackedId);
    persistEndAlert();
    hideEndAlertUi();
    // Dismiss any lingering system notification for this session.
    if (swRegistration && typeof swRegistration.getNotifications === "function") {
      swRegistration
        .getNotifications({ tag: `${NOTIFY_TAG_PREFIX}${ackedId}` })
        .then((list) => {
          list.forEach((n) => {
            try {
              n.close();
            } catch {
              // ignore
            }
          });
        })
        .catch(() => {});
    }
  }

  function hideEndAlertUi() {
    const modal = document.getElementById("endAlert");
    if (!modal) return;
    modal.hidden = true;
    modal.setAttribute("hidden", "");
    modal.setAttribute("aria-hidden", "true");
  }

  function isTimerDue() {
    if (timer.running && timer.endAt != null) {
      return Date.now() >= timer.endAt;
    }
    return false;
  }

  function syncFromWallClock() {
    if (finishing) return;

    if (timer.running && timer.endAt != null) {
      timer.remainingMs = Math.max(0, timer.endAt - Date.now());
      persistTimer();
    }

    if (timer.running || timer.paused) {
      updateCountdownDisplay();
    }

    // Reliable completion: wall-clock due on each tick AND after resume/focus.
    if (isTimerDue()) {
      // Prefer notifying while still hidden before finish tears down the session.
      if (document.hidden) maybeFireOverdueBgNotify();
      finishTimer(true);
    }
  }

  function handleVisibilityOrFocus() {
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    // If timer ended while suspended/hidden, finish first, then show unacked modal.
    syncFromWallClock();
    maybeFireOverdueBgNotify();
    // If time already ended (or alert pending), always re-show modal; retry sound/vibrate once.
    if (endAlert.id && !endAlert.acked) {
      showEndAlertUi({ playEffects: !endAlert.effectsPlayed });
    }
    updateBgNotifyStatusUi();
  }

  function maybeFireOverdueBgNotify() {
    if (state.bgEndNotifyOn === false) return;
    if (!document.hidden) return;
    if (!supportsNotificationApi() || Notification.permission !== "granted") return;

    // Live timer overdue while page still ticking in background.
    if (timer.running && timer.endAt != null && Date.now() >= timer.endAt && timer.sessionId) {
      showSystemEndNotification(timer.sessionId, { force: true });
      return;
    }

    // Persisted schedule: page woke / still hidden after endAt.
    const scheduled = readPersistedBgSchedule();
    if (scheduled && Date.now() >= Number(scheduled.endAt)) {
      showSystemEndNotification(scheduled.sessionId, { force: true });
    }
  }

  function go(screen, options = {}) {
    document.querySelectorAll(".screen").forEach((el) => {
      el.classList.toggle("active", el.dataset.screen === screen);
    });
    document.querySelectorAll(".tab").forEach((el) => {
      el.classList.toggle("active", el.dataset.go === screen);
    });
    if (screen === "timer") {
      if (!timer.running && !timer.paused) {
        if (options.focusPrepaid || Math.max(0, state.balance) <= 0) {
          selectedFunding = "prepaid";
        } else if (selectedFunding !== "prepaid") {
          selectedFunding = "balance";
        }
        const input = document.getElementById("timerMinutes");
        const avail = Math.max(0, state.balance);
        if (selectedFunding === "prepaid") {
          input.value = input.value && Number(input.value) >= 1 ? input.value : "10";
          input.max = PREPAID_TIMER_MAX;
        } else {
          input.value = Math.max(1, avail || 1);
          input.max = Math.max(1, avail || 1);
        }
      }
      syncFromWallClock();
    }
    render();
    if (screen === "wallet" && options.focusDeduct) {
      const panel = document.getElementById("deductPanel");
      const minutesInput = document.getElementById("deductMinutes");
      if (panel) {
        panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
      if (minutesInput) {
        setTimeout(() => minutesInput.focus(), 180);
      }
    }
    if (screen === "timer" && options.focusPrepaid && !timer.running && !timer.paused) {
      const input = document.getElementById("timerMinutes");
      if (input) setTimeout(() => input.focus(), 180);
    }
  }

  function todayEarnedTotal() {
    return (
      state.todayRegular +
      (state.todayOvertime || 0) +
      state.todayBonus +
      (Number(state.todayPracticeBonus) || 0)
    );
  }

  function updateCapCopy() {
    const overtimeOn = state.allowOvertimeEarn !== false;
    const ot = state.todayOvertime || 0;
    const showOt = overtimeOn && (ot > 0 || todayEarnedTotal() > DAY_CAP);

    document.getElementById("dayCapLine").textContent = overtimeOn
      ? `今日一般上限 ${DAY_CAP} 分（可開超時繼續賺）`
      : `今日一般上限 ${DAY_CAP} 分（已關超時，一般最多 ${DAY_CAP}）`;

    const homeOt = document.getElementById("overtimeLine");
    const walletOt = document.getElementById("walletOvertimeLine");
    if (showOt) {
      const bal = formatBalanceCopy();
      const balText = bal.isDebt ? `尚欠 ${bal.value} 分` : `剩餘可用 ${bal.value} 分`;
      const pb = Number(state.todayPracticeBonus) || 0;
      const pbPart = pb > 0 ? `＋勤練 ${pb}` : "";
      const text = `含超時已賺 ${todayEarnedTotal()} 分（一般 ${state.todayRegular}＋超時 ${ot}＋加碼 ${state.todayBonus}${pbPart}）· ${balText}`;
      homeOt.hidden = false;
      walletOt.hidden = false;
      homeOt.textContent = text;
      walletOt.textContent = text;
    } else {
      homeOt.hidden = true;
      walletOt.hidden = true;
    }

    document.getElementById("walletDayCapLine").textContent = `今日一般上限 ${DAY_CAP} 分`;
    document.getElementById("walletHint").textContent = overtimeOn
      ? "一般換算每科上限 20、全日一般池 60；超過部分可當超時繼續賺，當天就能倒數用。100 加碼可一直累加。"
      : "一般換算每科上限 20、全日一般硬上限 60（超時已關閉）；100 加碼可一直累加。";

    const toggle = document.getElementById("allowOvertimeToggle");
    if (toggle) toggle.checked = overtimeOn;
    const soundToggle = document.getElementById("endSoundToggle");
    if (soundToggle) soundToggle.checked = state.endSoundOn !== false;
    updateBgNotifyStatusUi();
  }

  function getStatsForDay(day) {
    const bucket = state.dayHistory[day] || emptyDayBucket();
    if (day === state.day) {
      return {
        scores: bucket.scores,
        regular: state.todayRegular || 0,
        overtime: state.todayOvertime || 0,
        bonus: state.todayBonus || 0,
        practiceBonus: state.todayPracticeBonus || 0,
        redeemed: state.todayRedeemed || 0,
        manualDeducted: state.todayManualDeducted || 0,
      };
    }
    return {
      scores: bucket.scores || Object.fromEntries(SUBJECTS.map((s) => [s, []])),
      regular: Number(bucket.regular) || 0,
      overtime: Number(bucket.overtime) || 0,
      bonus: Number(bucket.bonus) || 0,
      practiceBonus: Number(bucket.practiceBonus) || 0,
      redeemed: Number(bucket.redeemed) || 0,
      manualDeducted: Number(bucket.manualDeducted) || 0,
    };
  }

  function renderStats() {
    const select = document.getElementById("statsDaySelect");
    const scoresEl = document.getElementById("statsScores");
    const restEl = document.getElementById("statsRest");
    if (!select || !scoresEl || !restEl) return;

    const today = todayKey();
    const days = new Set([today, state.day, ...Object.keys(state.dayHistory || {})]);
    // Include days that only appear in ledger (migration edge cases).
    (state.ledger || []).forEach((item) => {
      const day = item.dayKey || dayKeyFromIso(item.at);
      if (day) days.add(day);
    });
    const dayList = [...days].sort(compareDayKeysDesc).slice(0, DAY_HISTORY_LIMIT);
    if (!dayList.includes(selectedStatsDay)) {
      selectedStatsDay = today;
    }

    const prev = select.value;
    select.innerHTML = dayList
      .map((day) => `<option value="${escapeHtml(day)}">${escapeHtml(formatDayLabel(day))}</option>`)
      .join("");
    select.value = selectedStatsDay;
    if (select.value !== selectedStatsDay && dayList.length) {
      selectedStatsDay = dayList[0];
      select.value = selectedStatsDay;
    }
    if (prev && prev !== select.value) {
      // keep selectedStatsDay authoritative
    }

    const stats = getStatsForDay(selectedStatsDay);
    scoresEl.innerHTML = SUBJECTS.map((subject) => {
      const list = Array.isArray(stats.scores?.[subject])
        ? stats.scores[subject].map(Number).filter(Number.isFinite)
        : [];
      if (!list.length) {
        return `<div class="stats-score-row"><strong>${subject}</strong><span class="empty">尚無成績</span></div>`;
      }
      const chips = list
        .map((n) => {
          const pass = n >= QUALIFY_SCORE;
          return `<span class="score-chip${pass ? " is-pass" : " is-practice"}" title="${
            pass ? "達標" : "勤練紀錄"
          }">${n}</span>`;
        })
        .join("");
      const best = bestScore(list);
      const attempts = list.length;
      const meta =
        best != null
          ? `<span class="stats-score-meta">今日最高 ${best} · ${attempts} 次</span>`
          : "";
      return `<div class="stats-score-row"><strong>${subject}</strong><div class="stats-score-values">${chips}${meta}</div></div>`;
    }).join("");

    const practiceBonus = Number(stats.practiceBonus) || 0;
    const earned = stats.regular + stats.overtime + stats.bonus + practiceBonus;
    const manual = stats.manualDeducted || 0;
    const debtNow = debtMinutes();
    const repaid = debtRepaidForDay(selectedStatsDay);
    const isToday = selectedStatsDay === state.day;
    const attempts = countPracticeAttempts(selectedStatsDay);
    restEl.innerHTML =
      `<p>已賺休息 <strong>${earned}</strong> 分` +
      `（一般 ${stats.regular}＋超時 ${stats.overtime}＋加碼 ${stats.bonus}` +
      (practiceBonus > 0 ? `＋勤練 ${practiceBonus}` : "") +
      `）</p>` +
      `<p>${isToday ? "今日" : "該日"}練習 <strong>${attempts}</strong> 次` +
      (practiceBonus > 0
        ? ` · 已領勤練三次＋${PRACTICE_BONUS_MINUTES}`
        : isToday && attempts < PRACTICE_BONUS_THRESHOLD
          ? `（滿 ${PRACTICE_BONUS_THRESHOLD} 次可領＋${PRACTICE_BONUS_MINUTES}）`
          : "") +
      `</p>` +
      `<p>已兌換休息 <strong>${stats.redeemed}</strong> 分</p>` +
      (manual > 0
        ? `<p>預支／扣除 <strong>${manual}</strong> 分</p>`
        : "") +
      (repaid > 0
        ? `<p>已抵扣預支 <strong>${repaid}</strong> 分</p>`
        : "") +
      (isToday && debtNow > 0
        ? `<p class="stats-debt">目前尚欠預支 <strong>${debtNow}</strong> 分（與錢包同一筆餘額）</p>`
        : "");
  }

  function render() {
    rollDayIfNeeded();
    const bal = formatBalanceCopy();
    const chip = document.getElementById("balanceChip");
    document.getElementById("balanceMinutes").textContent = bal.value;
    document.getElementById("balanceUnit").textContent = "分";
    if (chip) {
      chip.classList.toggle("is-debt", bal.isDebt);
      chip.title = bal.isDebt ? `尚欠 ${bal.value} 分` : "剩餘可休息";
      const seal = chip.querySelector(".chip-seal");
      if (seal) seal.textContent = bal.isDebt ? "欠" : "休";
    }

    const homeWrap = document.getElementById("homeBalanceWrap");
    document.getElementById("homeBalance").textContent = bal.value;
    document.getElementById("homeBalanceLabel").textContent = bal.isDebt ? "尚欠" : "分鐘可用";
    if (homeWrap) homeWrap.classList.toggle("is-debt", bal.isDebt);

    const walletStat = document.getElementById("walletBalanceStat");
    document.getElementById("walletBalance").textContent = bal.value;
    document.getElementById("walletBalanceLabel").textContent = bal.isDebt ? "尚欠" : "剩餘可用";
    document.getElementById("walletBalanceUnit").textContent = "分";
    if (walletStat) walletStat.classList.toggle("is-debt", bal.isDebt);

    document.getElementById("walletTodayRegular").textContent = state.todayRegular;
    document.getElementById("walletTodayBonus").textContent = state.todayBonus;
    syncFundingModeButtons();
    updateTimerSetupCopy();
    updateCapCopy();
    renderStats();
    renderQuestsAndProgress();
    renderPrepaidPanels();

    const hint = document.getElementById("homeHint");
    if (bal.isDebt) {
      hint.textContent = `尚欠預支 ${bal.value} 分；下次換點數會先自動抵扣`;
    } else if (state.balance > 0) {
      hint.textContent = "可以按「開始休息」，用計時表倒數使用";
    } else {
      hint.textContent = "記康軒成績，或到計時頁用「預支休息」";
    }

    const caps = document.getElementById("subjectCaps");
    caps.innerHTML = SUBJECTS.map((s) => {
      const used = state.regularBySubject[s] || 0;
      const pct = Math.min(100, (used / SUBJECT_CAP) * 100);
      return `<div class="cap-row"><strong>${s}</strong><div class="cap-bar"><span style="width:${pct}%"></span></div><span>${used}/${SUBJECT_CAP}</span></div>`;
    }).join("");

    const ledger = document.getElementById("ledger");
    if (!state.ledger.length) {
      ledger.innerHTML = `<li><div>尚無紀錄<div class="meta">月下九尾靜候第一筆康軒成績</div></div></li>`;
    } else {
      ledger.innerHTML = state.ledger
        .map((item) => {
          const when = new Date(item.at);
          const time = `${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
          const sign = item.delta >= 0 ? "+" : "";
          const cls = item.delta >= 0 ? "plus" : "minus";
          const scoreNum = Number(item.score);
          const isPracticeEarn =
            item.kind === "earn" && Number.isFinite(scoreNum) && scoreNum < QUALIFY_SCORE;
          const isPracticeBonus = item.kind === "practice_bonus";
          const rowCls = isPracticeEarn || isPracticeBonus ? "is-practice" : "";
          const tag = isPracticeBonus
            ? `<span class="practice-tag">勤練獎勵</span>`
            : isPracticeEarn
              ? `<span class="practice-tag">有練紀錄</span>`
              : "";
          const sideLabel = isPracticeBonus
            ? `<span class="practice-delta">獎</span>`
            : isPracticeEarn
              ? `<span class="practice-delta">勤練</span>`
              : "";
          return `<li class="${rowCls}"><div><span class="ledger-title">${escapeHtml(item.title)}</span>${tag}<div class="meta">${time} · ${escapeHtml(
            item.detail || ""
          )}</div></div><div class="delta-wrap${
            isPracticeEarn || isPracticeBonus ? " is-practice" : ""
          }">${sideLabel}<span class="delta ${cls}">${sign}${item.delta} 分</span></div></li>`;
        })
        .join("");
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function renderPrepaidPanels() {
    const debt = debtMinutes();
    const homePanel = document.getElementById("prepaidStatusPanel");
    const homeSummary = document.getElementById("prepaidStatusSummary");
    const homeHistory = document.getElementById("prepaidHistory");
    const walletSummary = document.getElementById("walletPrepaidSummary");
    const walletHistory = document.getElementById("walletPrepaidHistory");
    const recent = recentPrepaidLedger(5);

    const historyHtml = recent.length
      ? `<ul class="prepaid-history">${recent
          .map((item) => {
            const when = new Date(item.at);
            const time = `${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, "0")}:${String(
              when.getMinutes()
            ).padStart(2, "0")}`;
            const mins = Number(item.minutes) || Math.abs(Number(item.delta) || 0);
            const isRefund = item.kind === "prepaid_timer_refund";
            const source = isRefund
              ? "預支退回"
              : item.kind === "prepaid_timer"
                ? "計時預支"
                : item.note
                  ? escapeHtml(String(item.note))
                  : "手動預支";
            const strongCls = isRefund ? " is-refund" : "";
            const amount = isRefund ? `−${mins} 分` : `${mins} 分`;
            return `<li><span>${time} · ${source}</span><strong class="${strongCls.trim()}">${amount}</strong></li>`;
          })
          .join("")}</ul>`
      : `<p class="hint tight prepaid-empty">尚無預支紀錄</p>`;

    if (homeSummary) {
      if (debt > 0) {
        homeSummary.innerHTML = `目前尚欠預支 <strong>${debt}</strong> 分。可用計時「預支休息」或錢包手動扣除；下次換點數會先自動抵扣。`;
      } else {
        homeSummary.innerHTML = `目前沒有預支欠額。可到計時選「預支休息」，或從錢包手動扣除。`;
      }
    }
    if (homePanel) homePanel.classList.toggle("has-debt", debt > 0);
    if (homeHistory) homeHistory.innerHTML = historyHtml;

    const walletPanel = document.getElementById("deductPanel");
    if (walletSummary) {
      if (debt > 0) {
        walletSummary.innerHTML = `尚欠預支 <strong>${debt}</strong> 分（計時預支與手動扣除同一筆餘額）。換點數入帳時會先還這筆。`;
      } else {
        walletSummary.innerHTML = `目前無欠額。計時預支或手動扣除超過可用餘額時，會以負餘額記為預支。`;
      }
    }
    if (walletPanel) walletPanel.classList.toggle("has-debt", debt > 0);
    if (walletHistory) walletHistory.innerHTML = historyHtml;
  }

  function normalizeSubject(value) {
    const raw = String(value || "").trim();
    return SUBJECTS.includes(raw) ? raw : null;
  }

  /** Prefer live DOM selection over the module variable so submit cannot keep a stale default. */
  function resolveSelectedSubject() {
    const activeBtn = document.querySelector("#subjectSeg .seg-btn[data-subject].active");
    const fromActive = normalizeSubject(activeBtn?.dataset?.subject);
    if (fromActive) return fromActive;

    const pressedBtn = document.querySelector('#subjectSeg .seg-btn[data-subject][aria-pressed="true"]');
    const fromPressed = normalizeSubject(pressedBtn?.dataset?.subject);
    if (fromPressed) return fromPressed;

    const fromInput = normalizeSubject(document.getElementById("subjectInput")?.value);
    if (fromInput) return fromInput;

    const fromMemory = normalizeSubject(selectedSubject);
    return fromMemory || SUBJECTS[0];
  }

  function setSelectedSubject(subject, { syncPreview = true } = {}) {
    const next = normalizeSubject(subject) || SUBJECTS[0];
    selectedSubject = next;
    const input = document.getElementById("subjectInput");
    if (input) input.value = next;
    document.querySelectorAll("#subjectSeg .seg-btn[data-subject]").forEach((btn) => {
      const on = btn.dataset.subject === next;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
    if (syncPreview) updatePreview();
  }

  function updatePreview() {
    const score = Number(document.getElementById("scoreInput").value);
    const el = document.getElementById("scorePreview");
    if (!Number.isFinite(score) || document.getElementById("scoreInput").value === "") {
      el.textContent = "輸入分數後，九尾狐會算出可以休息幾分鐘";
      return;
    }
    if (score < 0 || score > 100) {
      el.textContent = "請輸入 0–100 的分數";
      return;
    }
    const subject = resolveSelectedSubject();
    if (subject !== selectedSubject) setSelectedSubject(subject, { syncPreview: false });
    const award = computeAward(subject, score);
    if (award.points === 0) {
      const gap = QUALIFY_SCORE - score;
      el.textContent =
        score < QUALIFY_SCORE
          ? `${score} 分 → 0 點休息（未達 85，還差 ${gap} 分）· 仍會記勤練`
          : `${score} 分 → 0 點（未達 85）`;
      return;
    }
    let text = `${score} 分 → ${award.points} 點 → 一般 ${award.regularGranted} 分`;
    if (award.softOvertime) {
      text += `，超時 +${award.overtimeGranted} 分`;
    } else if (award.hardCapped) {
      text += `（原 ${award.regularWanted}，已套用每科／全日硬上限）`;
    }
    if (award.bonus) {
      text += `，滿分加碼 +${award.bonus} 分`;
    }
    text += `，合計 +${award.total} 分`;
    const debt = debtMinutes();
    if (debt > 0 && award.total > 0) {
      const repaid = Math.min(debt, award.total);
      const net = award.total - repaid;
      text += `（先抵扣預支 ${repaid} 分，實得 ${net} 分）`;
    }
    el.textContent = text;
  }

  function showToast(id, message, warn = false, encourage = false) {
    const el = document.getElementById(id);
    el.hidden = false;
    el.textContent = message;
    el.classList.toggle("warn", Boolean(warn) && !encourage);
    el.classList.toggle("encourage", Boolean(encourage));
    clearTimeout(el._t);
    el._t = setTimeout(() => {
      el.hidden = true;
      el.classList.remove("encourage");
    }, encourage ? 4200 : 3200);
    // Keep encourage copy clear of the pinned tab bar on short viewports.
    requestAnimationFrame(() => {
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      } catch {
        /* ignore */
      }
    });
  }

  function hideDeductConfirm() {
    const el = document.getElementById("deductConfirm");
    if (el) el.hidden = true;
    pendingDeduct = null;
  }

  function showDeductConfirm(minutes, note) {
    pendingDeduct = { minutes, note };
    const after = state.balance - minutes;
    const body = document.getElementById("deductConfirmBody");
    const meta = document.getElementById("deductConfirmMeta");
    const dialog = document.getElementById("deductConfirm");
    if (!body || !meta || !dialog) return;

    const noteText = note ? `備註「${note}」` : "無備註";
    body.textContent = `將扣除 ${minutes} 分（${noteText}）。`;
    if (after < 0) {
      meta.textContent = `目前 ${state.balance} 分 → 尚欠 ${Math.abs(after)} 分（預支）`;
    } else {
      meta.textContent = `目前 ${state.balance} 分 → 剩餘 ${after} 分`;
    }
    dialog.hidden = false;
  }

  function requestManualDeduct(event) {
    event.preventDefault();
    rollDayIfNeeded();
    const minutes = Number(document.getElementById("deductMinutes").value);
    const note = document.getElementById("deductNote").value.trim();
    if (!Number.isFinite(minutes) || !Number.isInteger(minutes) || minutes < 1) {
      showToast("deductToast", "請輸入至少 1 的整數分鐘", true);
      return;
    }
    if (minutes > 24 * 60) {
      showToast("deductToast", "一次最多扣除 1440 分", true);
      return;
    }
    showDeductConfirm(minutes, note);
  }

  function applyManualDeduct() {
    if (!pendingDeduct) return;
    const { minutes, note } = pendingDeduct;
    rollDayIfNeeded();

    state.balance -= minutes;
    state.todayManualDeducted = (state.todayManualDeducted || 0) + minutes;
    const bucket = ensureDayBucket(state, state.day);
    bucket.manualDeducted = state.todayManualDeducted;

    const noteLabel = note || "預支";
    addLedger({
      kind: "manual_deduct",
      minutes,
      note: noteLabel,
      title: "手動扣除／預支",
      detail: note ? `${note} · 扣 ${minutes} 分` : `扣 ${minutes} 分`,
      delta: -minutes,
    });
    pruneDayHistory(state);
    save();
    selectedStatsDay = state.day;

    document.getElementById("deductMinutes").value = "";
    document.getElementById("deductNote").value = "";
    hideDeductConfirm();
    render();

    const bal = formatBalanceCopy();
    if (bal.isDebt) {
      showToast("deductToast", `已扣除 ${minutes} 分 · 尚欠 ${bal.value} 分`, true);
    } else {
      showToast("deductToast", `已扣除 ${minutes} 分 · 剩餘 ${bal.value} 分`);
    }
  }

  function submitScore(event) {
    event.preventDefault();
    rollDayIfNeeded();
    // Read subject from the active control at submit time (not a possibly stale module var).
    const subject = resolveSelectedSubject();
    setSelectedSubject(subject, { syncPreview: false });
    const score = Number(document.getElementById("scoreInput").value);
    const unit = document.getElementById("unitInput").value.trim();
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      showToast("logToast", "請輸入 0–100 的分數", true);
      return;
    }
    const questsBefore = evaluateQuests(state.day);
    const award = computeAward(subject, score);
    state.regularBySubject[subject] = (state.regularBySubject[subject] || 0) + award.regularGranted;
    state.todayRegular += award.regularGranted;
    state.todayOvertime = (state.todayOvertime || 0) + award.overtimeGranted;
    state.todayBonus += award.bonus;
    const settle = creditMinutesAgainstDebt(award.total);

    const bucket = ensureDayBucket(state, state.day);
    bucket.scores[subject].push(score);
    bucket.regular = state.todayRegular;
    bucket.overtime = state.todayOvertime;
    bucket.bonus = state.todayBonus;

    addLedger({
      kind: "earn",
      subject,
      score,
      points: award.points,
      regular: award.regularGranted,
      overtime: award.overtimeGranted,
      bonus: award.bonus,
      repaid: settle.repaid,
      credited: settle.credited,
      title: `${subject} ${score} 分`,
      detail: [
        unit || "康軒刷題",
        `${award.points} 點`,
        award.overtimeGranted ? `超時＋${award.overtimeGranted}` : null,
        award.bonus ? `滿分＋${award.bonus}` : null,
        award.hardCapped ? "已套用硬上限" : null,
        settle.repaid > 0 ? `抵扣預支 ${settle.repaid} · 實得 ${settle.credited}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      delta: award.total,
    });

    const practiceSettle = maybeGrantPracticeBonus(state.day);
    pruneDayHistory(state);
    save();
    selectedStatsDay = state.day;
    document.getElementById("scoreInput").value = "";
    document.getElementById("unitInput").value = "";
    updatePreview();
    render();
    const questsAfter = evaluateQuests(state.day);
    // Prefer the +5 practice-bonus modal over stacked quest/encourage toasts.
    if (practiceSettle) {
      const newlyDone = QUEST_DEFS.filter(
        (q) => questsAfter[q.id] && !questsBefore[q.id] && !celebratedIdsForDay(state.day).includes(q.id)
      );
      if (newlyDone.length) {
        markQuestsCelebrated(
          state.day,
          newlyDone.map((q) => q.id)
        );
        save();
      }
      showPracticeBonusCelebrate(practiceSettle);
      return;
    }
    const celebratedQuest = maybeCelebrateNewQuests(questsBefore, questsAfter, state.day, score);
    if (score < QUALIFY_SCORE) {
      // Soft quest modal already carries the encourage copy; toast only when no modal.
      if (!celebratedQuest) {
        showToast("logToast", practiceEncourageCopy(score), false, true);
      }
      return;
    }
    if (award.total === 0) {
      showToast("logToast", "已記錄達標成績，但這次是 0 分休息（已達上限）", true);
    } else if (settle.repaid > 0) {
      const bal = formatBalanceCopy();
      const tail = bal.isDebt
        ? `仍尚欠 ${bal.value} 分`
        : `目前剩餘 ${bal.value} 分`;
      const ot = award.softOvertime ? `（含超時 ${award.overtimeGranted}）` : "";
      showToast(
        "logToast",
        `已抵扣預支 ${settle.repaid} 分，實得 ${settle.credited} 分${ot} · ${tail}`
      );
    } else if (award.softOvertime) {
      const bal = formatBalanceCopy();
      showToast(
        "logToast",
        `已入帳 +${award.total} 分鐘（含超時 ${award.overtimeGranted}）！目前剩餘 ${bal.value} 分`
      );
    } else {
      const bal = formatBalanceCopy();
      showToast("logToast", `已入帳 +${award.total} 分鐘！目前剩餘 ${bal.value} 分`);
    }
  }

  function hidePrepaidTimerConfirm() {
    const el = document.getElementById("prepaidTimerConfirm");
    if (el) el.hidden = true;
    pendingPrepaidTimer = null;
  }

  function showPrepaidTimerConfirm(minutes) {
    pendingPrepaidTimer = { minutes, purpose: selectedPurpose };
    const after = state.balance - minutes;
    const body = document.getElementById("prepaidTimerConfirmBody");
    const meta = document.getElementById("prepaidTimerConfirmMeta");
    const dialog = document.getElementById("prepaidTimerConfirm");
    if (!body || !meta || !dialog) return;

    body.textContent = `將預支 ${minutes} 分（用途：${selectedPurpose}）。提早結束只會留下實際用掉的分鐘。`;
    if (after < 0) {
      meta.textContent = `目前 ${state.balance} 分 → 結束後尚欠約 ${Math.abs(after)} 分`;
    } else {
      meta.textContent = `目前 ${state.balance} 分 → 結束後剩餘約 ${after} 分`;
    }
    dialog.hidden = false;
  }

  function beginTimerSession({ mins, prepaid, prepaidCharged }) {
    timer.purpose = selectedPurpose;
    timer.sessionId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    timer.startedWithMs = Math.round(mins * 60) * 1000;
    timer.remainingMs = timer.startedWithMs;
    timer.endAt = Date.now() + timer.remainingMs;
    timer.running = true;
    timer.paused = false;
    timer.prepaid = Boolean(prepaid);
    timer.prepaidCharged = prepaid ? Number(prepaidCharged) || mins : 0;
    // New session clears prior end-alert ack state only when starting fresh.
    if (endAlert.acked || !endAlert.id) {
      endAlert = { id: null, shown: false, acked: false, effectsPlayed: false, notified: false, charge: 0, purpose: "" };
      persistEndAlert();
    }
    persistTimer();
    requestBgNotifyPermissionFromGesture().then(() => scheduleBgEndAlert());
    showTimerRunUi();
    startTickInterval();
    syncFromWallClock();
  }

  function applyPrepaidTimerStart() {
    if (!pendingPrepaidTimer) return;
    const { minutes, purpose } = pendingPrepaidTimer;
    rollDayIfNeeded();
    if (timer.running || timer.paused) {
      hidePrepaidTimerConfirm();
      showToast("timerToast", "休息計時進行中", true);
      return;
    }

    selectedPurpose = purpose || selectedPurpose;
    state.balance -= minutes;
    state.todayManualDeducted = (state.todayManualDeducted || 0) + minutes;
    const bucket = ensureDayBucket(state, state.day);
    bucket.manualDeducted = state.todayManualDeducted;

    addLedger({
      kind: "prepaid_timer",
      minutes,
      note: "計時預支",
      purpose: selectedPurpose,
      title: "預支休息計時",
      detail: `${selectedPurpose} · 預支 ${minutes} 分`,
      delta: -minutes,
    });
    pruneDayHistory(state);
    save();
    selectedStatsDay = state.day;
    hidePrepaidTimerConfirm();

    beginTimerSession({ mins: minutes, prepaid: true, prepaidCharged: minutes });
    render();

    const bal = formatBalanceCopy();
    if (bal.isDebt) {
      showToast("timerToast", `已預支 ${minutes} 分 · 尚欠 ${bal.value} 分`, true);
    } else {
      showToast("timerToast", `已預支 ${minutes} 分 · 剩餘 ${bal.value} 分`);
    }
  }

  function startTimer() {
    rollDayIfNeeded();
    unlockAudio();
    if (timer.running || timer.paused) {
      showToast("timerToast", "休息計時進行中", true);
      return;
    }

    syncFundingModeButtons();
    const prepaidMode = selectedFunding === "prepaid";
    const mins = Number(document.getElementById("timerMinutes").value);
    if (!Number.isFinite(mins) || !Number.isInteger(mins) || mins < 1) {
      showToast("timerToast", "請輸入至少 1 的整數分鐘", true);
      return;
    }

    if (prepaidMode) {
      if (mins > PREPAID_TIMER_MAX) {
        showToast("timerToast", `預支休息一次最多 ${PREPAID_TIMER_MAX} 分`, true);
        return;
      }
      showPrepaidTimerConfirm(mins);
      return;
    }

    if (state.balance <= 0) {
      selectedFunding = "prepaid";
      updateTimerSetupCopy();
      showToast("timerToast", "沒有可用餘額，已切到預支休息；確認後即可倒數", true);
      return;
    }
    if (mins > state.balance) {
      showToast("timerToast", `最多只能用 ${state.balance} 分`, true);
      return;
    }

    beginTimerSession({ mins, prepaid: false, prepaidCharged: 0 });
  }

  function pauseTimer() {
    unlockAudio();
    if (timer.paused) {
      timer.endAt = Date.now() + timer.remainingMs;
      timer.running = true;
      timer.paused = false;
      persistTimer();
      scheduleBgEndAlert();
      document.getElementById("pauseTimerBtn").textContent = "暫停";
      startTickInterval();
      syncFromWallClock();
      return;
    }
    if (!timer.running) return;
    const pausedSessionId = timer.sessionId;
    timer.remainingMs = getRemainingMs();
    timer.endAt = null;
    timer.running = false;
    timer.paused = true;
    clearTickInterval();
    persistTimer();
    cancelBgEndSchedule(pausedSessionId);
    document.getElementById("pauseTimerBtn").textContent = "繼續";
    updateCountdownDisplay();
  }

  function finishTimer(completed) {
    if (finishing) return;
    if (!timer.running && !timer.paused && timer.startedWithMs <= 0) return;
    finishing = true;

    try {
      const remainingMs = getRemainingMs();
      const startedWithMs = timer.startedWithMs;
      const purpose = timer.purpose;
      const sessionId = timer.sessionId || `${Date.now()}-ended`;
      const wasPrepaid = Boolean(timer.prepaid);
      const prepaidCharged = Math.max(0, Number(timer.prepaidCharged) || 0);

      clearTickInterval();
      timer.running = false;
      timer.paused = false;
      timer.endAt = null;
      timer.remainingMs = 0;
      timer.startedWithMs = 0;
      timer.sessionId = null;
      timer.prepaid = false;
      timer.prepaidCharged = 0;
      clearPersistedTimer();
      cancelBgEndSchedule(sessionId, { keepShown: Boolean(completed && document.hidden) });
      // If completing while backgrounded, fire system notification before modal path.
      if (completed && document.hidden) {
        showSystemEndNotification(sessionId, { force: true });
      }

      const usedMs = Math.max(0, startedWithMs - remainingMs);
      const usedMin = usedMs <= 0 ? 0 : Math.max(1, Math.ceil(usedMs / 60000));
      let charge = 0;
      let refund = 0;

      if (wasPrepaid) {
        // Prepaid was charged at start; keep only minutes actually used.
        const actualUsed = usedMs <= 0 ? 0 : Math.min(prepaidCharged, usedMin);
        refund = Math.max(0, prepaidCharged - actualUsed);
        charge = actualUsed;
        if (refund > 0) {
          state.balance += refund;
          state.todayManualDeducted = Math.max(0, (state.todayManualDeducted || 0) - refund);
          const bucket = ensureDayBucket(state, state.day);
          bucket.manualDeducted = state.todayManualDeducted;
          addLedger({
            kind: "prepaid_timer_refund",
            minutes: refund,
            purpose,
            title: "預支未用退回",
            detail: `${purpose} · 退回 ${refund} 分（實用 ${actualUsed}／原預支 ${prepaidCharged}）`,
            delta: refund,
          });
          pruneDayHistory(state);
          save();
        } else {
          save();
        }
      } else {
        // Allow charge even when balance briefly races; floor at 0 for normal redeem.
        charge = usedMs <= 0 ? 0 : Math.min(Math.max(0, state.balance), usedMin);
        if (charge > 0) {
          state.balance -= charge;
          state.todayRedeemed = (state.todayRedeemed || 0) + charge;
          const bucket = ensureDayBucket(state, state.day);
          bucket.redeemed = state.todayRedeemed;
          addLedger({
            kind: "redeem",
            minutes: charge,
            purpose,
            title: completed ? "休息時間到" : "結束休息",
            detail: `${purpose} · 用了 ${charge} 分`,
            delta: -charge,
          });
          pruneDayHistory(state);
          save();
        }
      }

      showTimerSetupUi();
      render();
      if (wasPrepaid) {
        const bal = formatBalanceCopy();
        const debtText = bal.isDebt ? `尚欠 ${bal.value} 分` : `剩餘 ${bal.value} 分`;
        if (refund > 0) {
          showToast(
            "timerToast",
            completed
              ? `休息時間到！預支實用 ${charge} 分，退回 ${refund} 分 · ${debtText}`
              : `已結束，預支實用 ${charge} 分，退回 ${refund} 分 · ${debtText}`
          );
        } else {
          showToast(
            "timerToast",
            completed
              ? `休息時間到！預支 ${charge} 分 · ${debtText}`
              : `已結束，預支 ${charge} 分 · ${debtText}`,
            bal.isDebt
          );
        }
      } else {
        showToast(
          "timerToast",
          completed ? `休息時間到！已扣除 ${charge} 分` : `已結束，扣除 ${charge} 分`
        );
      }
      if (completed) {
        fireRestEndAlert({ id: sessionId, charge, purpose });
      }
    } finally {
      finishing = false;
    }
  }

  function restoreTimerFromStorage() {
    const saved = loadPersistedTimer();
    if (!saved || !saved.startedWithMs) return false;
    timer.purpose = saved.purpose || "電視";
    timer.sessionId = saved.sessionId || `${Date.now()}-restored`;
    timer.startedWithMs = Number(saved.startedWithMs) || 0;
    timer.remainingMs = Math.max(0, Number(saved.remainingMs) || 0);
    timer.endAt = saved.endAt == null ? null : Number(saved.endAt);
    timer.running = Boolean(saved.running) && timer.endAt != null;
    timer.paused = Boolean(saved.paused) && !timer.running;
    timer.prepaid = Boolean(saved.prepaid);
    timer.prepaidCharged = Math.max(0, Number(saved.prepaidCharged) || 0);
    if (!timer.running && !timer.paused) {
      clearPersistedTimer();
      return false;
    }
    if (timer.running && timer.endAt != null) {
      timer.remainingMs = Math.max(0, timer.endAt - Date.now());
    }
    selectedPurpose = timer.purpose;
    if (timer.prepaid) selectedFunding = "prepaid";
    showTimerRunUi();
    go("timer");
    if (timer.running) {
      startTickInterval();
      scheduleBgEndAlert();
    } else {
      cancelBgEndSchedule(timer.sessionId);
    }
    syncFromWallClock();
    return true;
  }

  // Events
  document.querySelectorAll("[data-go]").forEach((btn) => {
    btn.addEventListener("click", () => {
      go(btn.dataset.go, {
        focusDeduct: btn.dataset.focusDeduct === "1",
        focusPrepaid: btn.dataset.focusPrepaid === "1",
      });
    });
  });

  document.getElementById("deductForm").addEventListener("submit", requestManualDeduct);
  document.getElementById("deductConfirmOk").addEventListener("click", applyManualDeduct);
  document.getElementById("deductConfirmCancel").addEventListener("click", hideDeductConfirm);
  document.getElementById("deductConfirmBackdrop").addEventListener("click", hideDeductConfirm);
  document.getElementById("prepaidTimerConfirmOk").addEventListener("click", applyPrepaidTimerStart);
  document.getElementById("prepaidTimerConfirmCancel").addEventListener("click", hidePrepaidTimerConfirm);
  document.getElementById("prepaidTimerConfirmBackdrop").addEventListener("click", hidePrepaidTimerConfirm);

  document.querySelectorAll("#fundingSeg .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      const mode = btn.dataset.funding;
      if (mode !== "balance" && mode !== "prepaid") return;
      if (mode === "balance" && Math.max(0, state.balance) <= 0) return;
      selectedFunding = mode;
      updateTimerSetupCopy();
      syncFundingModeButtons();
    });
  });

  document.querySelectorAll("#subjectSeg .seg-btn[data-subject]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setSelectedSubject(btn.dataset.subject);
    });
  });

  document.querySelectorAll("#purposeSeg .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedPurpose = btn.dataset.purpose;
      document.querySelectorAll("#purposeSeg .seg-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
    });
  });

  document.getElementById("scoreInput").addEventListener("input", updatePreview);
  document.getElementById("scoreForm").addEventListener("submit", submitScore);
  document.getElementById("startTimerBtn").addEventListener("click", startTimer);
  document.getElementById("pauseTimerBtn").addEventListener("click", pauseTimer);
  document.getElementById("stopTimerBtn").addEventListener("click", () => finishTimer(false));
  document.getElementById("allowOvertimeToggle").addEventListener("change", (event) => {
    state.allowOvertimeEarn = Boolean(event.target.checked);
    save();
    updatePreview();
    render();
  });
  document.getElementById("endSoundToggle").addEventListener("change", (event) => {
    state.endSoundOn = Boolean(event.target.checked);
    save();
  });
  document.getElementById("bgEndNotifyToggle").addEventListener("change", (event) => {
    state.bgEndNotifyOn = Boolean(event.target.checked);
    save();
    if (state.bgEndNotifyOn) {
      requestBgNotifyPermissionFromGesture().then(() => {
        if (timer.running && timer.endAt != null) scheduleBgEndAlert();
        updateBgNotifyStatusUi();
      });
    } else {
      cancelBgEndSchedule(timer.sessionId);
      updateBgNotifyStatusUi();
    }
  });
  document.getElementById("ntfyToggle").addEventListener("change", (event) => {
    ntfyConfig.on = Boolean(event.target.checked);
    if (ntfyConfig.on) ensureNtfyTopic();
    saveNtfyConfig();
    if (timer.running && timer.endAt != null) scheduleBgEndAlert();
    else if (!ntfyConfig.on) ntfyCancelPending();
    updateBgNotifyStatusUi();
  });
  document.getElementById("ntfyTestBtn").addEventListener("click", async () => {
    const out = document.getElementById("ntfyTestStatus");
    out.hidden = false;
    out.textContent = "傳送中…";
    const id = await ntfyPublish({ message: "測試：這是煦煦休息時間的背景通知測試" });
    out.textContent = id
      ? "已送出。手機若已訂閱頻道，幾秒內會跳通知。"
      : "送出失敗（網路或 ntfy.sh 無法連線），請稍後再試。";
  });
  document.getElementById("statsDaySelect").addEventListener("change", (event) => {
    selectedStatsDay = event.target.value || todayKey();
    renderStats();
  });
  document.getElementById("endAlertAck").addEventListener("click", acknowledgeEndAlert);
  document.getElementById("endAlertBackdrop").addEventListener("click", acknowledgeEndAlert);
  document.getElementById("questCelebrateAck").addEventListener("click", hideQuestCelebrate);
  document.getElementById("questCelebrateBackdrop").addEventListener("click", hideQuestCelebrate);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const questDialog = document.getElementById("questCelebrate");
    if (questDialog && !questDialog.hidden) {
      hideQuestCelebrate();
      return;
    }
    const prepaidDialog = document.getElementById("prepaidTimerConfirm");
    if (prepaidDialog && !prepaidDialog.hidden) {
      hidePrepaidTimerConfirm();
      return;
    }
    const deductDialog = document.getElementById("deductConfirm");
    if (deductDialog && !deductDialog.hidden) {
      hideDeductConfirm();
      return;
    }
    if (endAlert.id && !endAlert.acked) {
      acknowledgeEndAlert();
    }
  });
  function setBackupStatus(message, isError = false) {
    const el = document.getElementById("backupStatus");
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      el.classList.remove("is-error");
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.classList.toggle("is-error", isError);
  }

  function buildBackupPayload() {
    let timerSnapshot = null;
    if (timer.running || timer.paused) {
      timerSnapshot = {
        running: timer.running,
        paused: timer.paused,
        endAt: timer.endAt,
        remainingMs: getRemainingMs(),
        startedWithMs: timer.startedWithMs,
        purpose: timer.purpose,
        sessionId: timer.sessionId,
        prepaid: Boolean(timer.prepaid),
        prepaidCharged: Number(timer.prepaidCharged) || 0,
      };
    } else {
      timerSnapshot = loadPersistedTimer();
    }

    let endAlertSnapshot = null;
    if (endAlert.id && !endAlert.acked) {
      endAlertSnapshot = {
        id: endAlert.id,
        shown: endAlert.shown,
        acked: false,
        effectsPlayed: Boolean(endAlert.effectsPlayed),
        notified: Boolean(endAlert.notified),
        charge: endAlert.charge,
        purpose: endAlert.purpose,
      };
    } else {
      endAlertSnapshot = readPersistedEndAlert();
    }

    return {
      app: BACKUP_APP_ID,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      state: {
        balance: state.balance,
        day: state.day,
        regularBySubject: { ...state.regularBySubject },
        todayRegular: state.todayRegular,
        todayOvertime: state.todayOvertime,
        todayBonus: state.todayBonus,
        todayPracticeBonus: Number(state.todayPracticeBonus) || 0,
        todayRedeemed: state.todayRedeemed,
        todayManualDeducted: state.todayManualDeducted,
        allowOvertimeEarn: state.allowOvertimeEarn !== false,
        endSoundOn: state.endSoundOn !== false,
        bgEndNotifyOn: state.bgEndNotifyOn !== false,
        ledger: Array.isArray(state.ledger) ? state.ledger : [],
        dayHistory: state.dayHistory && typeof state.dayHistory === "object" ? state.dayHistory : {},
        questCelebrated:
          state.questCelebrated && typeof state.questCelebrated === "object" ? state.questCelebrated : {},
      },
      timer: timerSnapshot,
      endAlert: endAlertSnapshot,
    };
  }

  function exportBackup() {
    try {
      const payload = buildBackupPayload();
      const json = JSON.stringify(payload, null, 2);
      const stamp = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const filename =
        `xuxu-rest-backup-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}` +
        `-${pad(stamp.getHours())}${pad(stamp.getMinutes())}.json`;
      const blob = new Blob([json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBackupStatus(`已匯出 ${filename}`);
    } catch {
      setBackupStatus("匯出失敗，請再試一次", true);
    }
  }

  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function validateBackupPayload(data) {
    if (!isPlainObject(data)) {
      return { ok: false, error: "檔案不是有效的備份物件" };
    }
    if (data.app != null && data.app !== BACKUP_APP_ID) {
      return { ok: false, error: "這不是煦煦休息時間的備份檔" };
    }
    if (data.version != null && (!Number.isFinite(Number(data.version)) || Number(data.version) > BACKUP_VERSION)) {
      return { ok: false, error: "備份版本較新，請先更新 App 再還原" };
    }
    const rawState = data.state != null ? data.state : data;
    if (!isPlainObject(rawState)) {
      return { ok: false, error: "備份缺少 state 資料" };
    }
    if (!Number.isFinite(Number(rawState.balance))) {
      return { ok: false, error: "備份的餘額格式不正確" };
    }
    if (rawState.ledger != null && !Array.isArray(rawState.ledger)) {
      return { ok: false, error: "備份的流水帳格式不正確" };
    }
    if (rawState.dayHistory != null && !isPlainObject(rawState.dayHistory)) {
      return { ok: false, error: "備份的每日紀錄格式不正確" };
    }
    if (rawState.regularBySubject != null && !isPlainObject(rawState.regularBySubject)) {
      return { ok: false, error: "備份的科目點數格式不正確" };
    }
    if (data.timer != null && data.timer !== null && !isPlainObject(data.timer)) {
      return { ok: false, error: "備份的計時狀態格式不正確" };
    }
    if (data.endAlert != null && data.endAlert !== null && !isPlainObject(data.endAlert)) {
      return { ok: false, error: "備份的結束提示格式不正確" };
    }
    return { ok: true, state: rawState, timer: data.timer ?? null, endAlert: data.endAlert ?? null };
  }

  function applyBackup(parsed) {
    clearTickInterval();
    timer = {
      running: false,
      paused: false,
      endAt: null,
      remainingMs: 0,
      startedWithMs: 0,
      purpose: "電視",
      sessionId: null,
      intervalId: null,
      prepaid: false,
      prepaidCharged: 0,
    };
    clearPersistedTimer();
    cancelBgEndSchedule();
    endAlert = { id: null, shown: false, acked: false, effectsPlayed: false, notified: false, charge: 0, purpose: "" };
    clearPersistedEndAlert();
    hideEndAlertUi();
    hidePrepaidTimerConfirm();
    hideDeductConfirm();

    const merged = { ...defaultState(), ...parsed.state };
    if (!merged.dayHistory || typeof merged.dayHistory !== "object") merged.dayHistory = {};
    if (!Number.isFinite(merged.todayRedeemed)) merged.todayRedeemed = 0;
    if (!Number.isFinite(merged.todayManualDeducted)) merged.todayManualDeducted = 0;
    if (!Number.isFinite(merged.todayPracticeBonus)) merged.todayPracticeBonus = 0;
    if (typeof merged.endSoundOn !== "boolean") merged.endSoundOn = true;
    if (typeof merged.bgEndNotifyOn !== "boolean") merged.bgEndNotifyOn = true;
    if (typeof merged.allowOvertimeEarn !== "boolean") merged.allowOvertimeEarn = true;
    if (!merged.questCelebrated || typeof merged.questCelebrated !== "object") {
      merged.questCelebrated = {};
    }
    migrateLedger(merged);
    rebuildDayHistoryFromLedger(merged);
    state = merged;
    save();

    if (parsed.endAlert && parsed.endAlert.id && !parsed.endAlert.acked) {
      try {
        const payload = JSON.stringify({
          id: parsed.endAlert.id,
          shown: Boolean(parsed.endAlert.shown),
          acked: false,
          effectsPlayed: Boolean(parsed.endAlert.effectsPlayed),
          notified: Boolean(parsed.endAlert.notified),
          charge: Number(parsed.endAlert.charge) || 0,
          purpose: parsed.endAlert.purpose || "",
        });
        sessionStorage.setItem(END_ALERT_KEY, payload);
        localStorage.setItem(END_ALERT_KEY, payload);
      } catch {
        // ignore
      }
    }

    if (parsed.timer && isPlainObject(parsed.timer) && parsed.timer.startedWithMs) {
      try {
        localStorage.setItem(
          TIMER_KEY,
          JSON.stringify({
            ...parsed.timer,
            prepaid: Boolean(parsed.timer.prepaid),
            prepaidCharged: Number(parsed.timer.prepaidCharged) || 0,
          })
        );
      } catch {
        // ignore
      }
    }

    selectedStatsDay = todayKey();
    setSelectedSubject("國文", { syncPreview: false });
    selectedPurpose = "電視";
    document.querySelectorAll("#purposeSeg .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.purpose === selectedPurpose);
    });
    selectedFunding = Math.max(0, state.balance) > 0 ? "balance" : "prepaid";
    showTimerSetupUi();
    render();
    updatePreview();
    loadPendingEndAlert();
    restoreTimerFromStorage();
    go(timer.running || timer.paused ? "timer" : "home");
  }

  function importBackupFromFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => {
      setBackupStatus("讀取檔案失敗，原有資料未變更", true);
    };
    reader.onload = () => {
      let data;
      try {
        data = JSON.parse(String(reader.result || ""));
      } catch {
        setBackupStatus("檔案不是有效的 JSON，原有資料未變更", true);
        return;
      }
      const checked = validateBackupPayload(data);
      if (!checked.ok) {
        setBackupStatus(`${checked.error}，原有資料未變更`, true);
        return;
      }
      const when = data.exportedAt ? `\n備份時間：${data.exportedAt}` : "";
      const ok = confirm(
        `確定用備份覆寫目前本機資料？\n（點數、流水、設定與計時都會被取代）${when}\n\n此動作無法復原。`
      );
      if (!ok) {
        setBackupStatus("已取消還原");
        return;
      }
      try {
        applyBackup(checked);
        setBackupStatus("還原完成");
      } catch (err) {
        setBackupStatus("還原時發生錯誤，請再試一次或換一份備份", true);
        console.error(err);
      }
    };
    reader.readAsText(file, "utf-8");
  }

  document.getElementById("exportBackupBtn").addEventListener("click", exportBackup);
  document.getElementById("importBackupBtn").addEventListener("click", () => {
    setBackupStatus("");
    const input = document.getElementById("importBackupFile");
    if (input) {
      input.value = "";
      input.click();
    }
  });
  document.getElementById("importBackupFile").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    importBackupFromFile(file);
  });

  document.getElementById("resetBtn").addEventListener("click", () => {
    if (!confirm("確定清除本機所有點數與紀錄？")) return;
    clearTickInterval();
    timer = {
      running: false,
      paused: false,
      endAt: null,
      remainingMs: 0,
      startedWithMs: 0,
      purpose: "電視",
      sessionId: null,
      intervalId: null,
      prepaid: false,
      prepaidCharged: 0,
    };
    clearPersistedTimer();
    cancelBgEndSchedule();
    endAlert = { id: null, shown: false, acked: false, effectsPlayed: false, notified: false, charge: 0, purpose: "" };
    persistEndAlert();
    hideEndAlertUi();
    hidePrepaidTimerConfirm();
    hideDeductConfirm();
    hideQuestCelebrate();
    const keepOvertime = state.allowOvertimeEarn !== false;
    const keepSound = state.endSoundOn !== false;
    const keepBgNotify = state.bgEndNotifyOn !== false;
    state = defaultState();
    state.allowOvertimeEarn = keepOvertime;
    state.endSoundOn = keepSound;
    state.bgEndNotifyOn = keepBgNotify;
    selectedStatsDay = todayKey();
    setSelectedSubject("國文", { syncPreview: false });
    selectedPurpose = "電視";
    document.querySelectorAll("#purposeSeg .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.purpose === selectedPurpose);
    });
    selectedFunding = "prepaid";
    save();
    showTimerSetupUi();
    render();
    go("home");
  });

  document.addEventListener("visibilitychange", handleVisibilityOrFocus);
  window.addEventListener("pageshow", handleVisibilityOrFocus);
  window.addEventListener("focus", handleVisibilityOrFocus);
  window.addEventListener("pagehide", () => {
    // Flush wall-clock remaining so a later restore sees an accurate endAt.
    if (timer.running && timer.endAt != null) {
      timer.remainingMs = Math.max(0, timer.endAt - Date.now());
      persistTimer();
    }
    persistEndAlert();
  });
  // Test / automation hook: dispatch to force a completed rest end without waiting.
  window.addEventListener("xuxu-rest-force-end", () => {
    if (timer.running || timer.paused) finishTimer(true);
  });
  // Test / automation hook: start an N-second rest.
  // detail.prepaid=true allows starting with 預支 even when balance <= 0.
  window.addEventListener("xuxu-rest-start-seconds", (event) => {
    const seconds = Number(event?.detail?.seconds);
    const wantPrepaid = Boolean(event?.detail?.prepaid);
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    unlockAudio();
    if (timer.running || timer.paused) return;
    const minsNeeded = Math.max(1, Math.ceil(seconds / 60));
    if (wantPrepaid || selectedFunding === "prepaid" || state.balance <= 0) {
      if (minsNeeded > PREPAID_TIMER_MAX) return;
      rollDayIfNeeded();
      state.balance -= minsNeeded;
      state.todayManualDeducted = (state.todayManualDeducted || 0) + minsNeeded;
      const bucket = ensureDayBucket(state, state.day);
      bucket.manualDeducted = state.todayManualDeducted;
      addLedger({
        kind: "prepaid_timer",
        minutes: minsNeeded,
        note: "計時預支",
        purpose: selectedPurpose,
        title: "預支休息計時",
        detail: `${selectedPurpose} · 預支 ${minsNeeded} 分`,
        delta: -minsNeeded,
      });
      pruneDayHistory(state);
      save();
      selectedFunding = "prepaid";
      timer.purpose = selectedPurpose;
      timer.sessionId = `${Date.now()}-sec-${Math.random().toString(16).slice(2)}`;
      timer.startedWithMs = Math.round(seconds * 1000);
      timer.remainingMs = timer.startedWithMs;
      timer.endAt = Date.now() + timer.remainingMs;
      timer.running = true;
      timer.paused = false;
      timer.prepaid = true;
      timer.prepaidCharged = minsNeeded;
      if (endAlert.acked || !endAlert.id) {
        endAlert = { id: null, shown: false, acked: false, effectsPlayed: false, notified: false, charge: 0, purpose: "" };
        persistEndAlert();
      }
      persistTimer();
      requestBgNotifyPermissionFromGesture().then(() => scheduleBgEndAlert());
      showTimerRunUi();
      go("timer");
      startTickInterval();
      syncFromWallClock();
      render();
      return;
    }
    if (state.balance < minsNeeded && state.balance < 1) return;
    timer.purpose = selectedPurpose;
    timer.sessionId = `${Date.now()}-sec-${Math.random().toString(16).slice(2)}`;
    timer.startedWithMs = Math.round(seconds * 1000);
    timer.remainingMs = timer.startedWithMs;
    timer.endAt = Date.now() + timer.remainingMs;
    timer.running = true;
    timer.paused = false;
    timer.prepaid = false;
    timer.prepaidCharged = 0;
    if (endAlert.acked || !endAlert.id) {
      endAlert = { id: null, shown: false, acked: false, effectsPlayed: false, notified: false, charge: 0, purpose: "" };
      persistEndAlert();
    }
    persistTimer();
    requestBgNotifyPermissionFromGesture().then(() => scheduleBgEndAlert());
    showTimerRunUi();
    go("timer");
    startTickInterval();
    syncFromWallClock();
  });

  // Register SW early (no permission prompt). Permission only on Start / settings toggle.
  ensureServiceWorker().finally(() => {
    updateBgNotifyStatusUi();
    if (timer.running && timer.endAt != null) scheduleBgEndAlert();
  });

  // If permission changes in another tab / system UI, refresh status copy.
  if (supportsNotificationApi() && navigator.permissions && navigator.permissions.query) {
    try {
      navigator.permissions.query({ name: "notifications" }).then((status) => {
        status.onchange = () => updateBgNotifyStatusUi();
      }).catch(() => {});
    } catch {
      // ignore unsupported permission query
    }
  }

  rollDayIfNeeded();
  selectedStatsDay = todayKey();
  setSelectedSubject(resolveSelectedSubject(), { syncPreview: false });
  render();
  updatePreview();
  loadPendingEndAlert();
  restoreTimerFromStorage();
  // Catch overdue timers immediately after restore (in case interval was delayed).
  syncFromWallClock();
  maybeFireOverdueBgNotify();
  updateBgNotifyStatusUi();
})();
