(() => {
  "use strict";

  const STORAGE_KEY = "ontap_lsd_v1";
  const AUTH_STORAGE_KEY = "ontap_lsd_token_v1";
  const DEVICE_STORAGE_KEY = "ontap_lsd_device_v1";
  let QUESTIONS = [];
  let FORGETTABLE_QUESTIONS = [];
  const LETTERS = ["A", "B", "C", "D"];
  let appUnlocked = false;
  let appInitialized = false;

  // ==================== STATE ====================
  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          progress: parsed.progress || {},
          bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
          examHistory: Array.isArray(parsed.examHistory) ? parsed.examHistory : [],
          theme: parsed.theme || "light",
        };
      }
    } catch (_) {}
    return { progress: {}, bookmarks: [], examHistory: [], theme: "light" };
  }

  const store = loadStore();

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (_) {}
  }

  let currentView = "dashboard";

  // Practice state
  const practice = {
    source: "all",
    rangeStart: 1,
    rangeEnd: 50,
    shuffleQ: false,
    shuffleA: false,
    autoNext: false,
    list: [],
    index: 0,
    sessionAnswers: {}, // qId -> { chosenKey, optionOrder }
    optionOrders: {},   // qId -> ['A','B','C','D']
    revealed: {},       // qId -> bool
    autoNextTimer: null,
    lastTapTime: 0,
    lastTapQId: null,
  };

  // Exam state
  const exam = {
    active: false,
    items: [],          // [{ q, optionOrder }]
    answers: {},        // idx -> origKey ('A'|'B'|'C'|'D')
    flags: new Set(),
    index: 0,
    totalSeconds: 0,
    remainingSeconds: 0,
    timerId: null,
    lastResult: null,
    reviewWrongOnly: false,
  };

  // Browse state
  const browse = {
    query: "",
    filter: "all",
    showAns: true,
    pageSize: 30,
    shown: 30,
    filtered: [],
  };

  // ==================== HELPERS ====================
  const $ = (id) => document.getElementById(id);

  function shuffleArray(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function normalizeVN(str) {
    return (str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d");
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function isBookmarked(qId) {
    return store.bookmarks.includes(qId);
  }

  function toggleBookmark(qId) {
    const idx = store.bookmarks.indexOf(qId);
    if (idx >= 0) {
      store.bookmarks.splice(idx, 1);
      showToast(`Đã bỏ đánh dấu Câu ${qId}`);
    } else {
      store.bookmarks.push(qId);
      showToast(`Đã đánh dấu Câu ${qId}`);
    }
    saveStore();
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2000);
  }

  // ==================== THEME & NAVIGATION ====================
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    $("themeIcon").textContent = theme === "dark" ? "☀️" : "🌙";
    store.theme = theme;
    saveStore();
  }

  function openDrawer(sidebarEl) {
    if (!sidebarEl) return;
    closeAllDrawers();
    sidebarEl.classList.add("drawer-open");
    $("drawerBackdrop")?.classList.add("open");
  }

  function closeAllDrawers() {
    document.querySelectorAll(".practice-sidebar.drawer-open").forEach((el) => {
      el.classList.remove("drawer-open");
    });
    $("drawerBackdrop")?.classList.remove("open");
  }

  function clearAutoNext() {
    if (practice.autoNextTimer) {
      clearTimeout(practice.autoNextTimer);
      practice.autoNextTimer = null;
    }
  }

  function advancePracticeNext() {
    clearAutoNext();
    practice.lastTapTime = 0;
    if (practice.index < practice.list.length - 1) {
      practice.index++;
      renderPractice();
      if (window.innerWidth <= 640) {
        const card = $("practiceCard");
        if (card && card.getBoundingClientRect().top < 0) {
          card.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }
    } else {
      showToast("Bạn đã hoàn thành câu cuối cùng!");
    }
  }

  function advancePracticeIfCorrect() {
    const q = practice.list[practice.index];
    if (!q || practice.sessionAnswers[q.id] !== q.answer) return false;
    advancePracticeNext();
    return true;
  }

  function switchView(view) {
    if (exam.active && view !== "exam") {
      if (!confirm("Bạn đang trong bài thi thử. Rời khỏi trang này sẽ tạm dừng? Chọn OK để chuyển trang (đồng hồ vẫn chạy).")) {
        return;
      }
    }
    closeAllDrawers();
    clearAutoNext();
    currentView = view;
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    $(`view-${view}`).classList.add("active");
    document.querySelectorAll(".nav-tab, .mobile-nav-item").forEach((t) => {
      t.classList.toggle("active", t.dataset.view === view);
    });

    if (view === "dashboard") renderDashboard();
    if (view === "practice") {
      if (practice.list.length === 0) buildPracticeList(false);
      renderPractice();
    }
    if (view === "browse") renderBrowse(false);
  }

  // ==================== DASHBOARD ====================
  function renderDashboard() {
    const total = QUESTIONS.length;
    let answered = 0;
    let correct = 0;
    let wrong = 0;

    for (const q of QUESTIONS) {
      const p = store.progress[q.id];
      if (p) {
        answered++;
        if (p.status === "correct") correct++;
        else if (p.status === "wrong") wrong++;
      }
    }

    const pct = total ? Math.round((correct / total) * 100) : 0;
    $("dashPercent").textContent = `${pct}%`;
    const circumference = 2 * Math.PI * 50;
    $("dashRingFill").style.strokeDashoffset = circumference * (1 - pct / 100);

    $("statAnswered").textContent = `${answered} / ${total}`;
    $("statCorrect").textContent = String(correct);
    $("statWrong").textContent = String(wrong);
    $("statBookmarked").textContent = String(store.bookmarks.length);

    // Chunks of 50
    const grid = $("chunksGrid");
    grid.innerHTML = "";
    const chunkSize = 50;
    for (let start = 1; start <= total; start += chunkSize) {
      const end = Math.min(start + chunkSize - 1, total);
      let cOk = 0;
      let cErr = 0;
      for (let id = start; id <= end; id++) {
        const st = store.progress[id]?.status;
        if (st === "correct") cOk++;
        else if (st === "wrong") cErr++;
      }
      const count = end - start + 1;
      const okPct = (cOk / count) * 100;
      const errPct = (cErr / count) * 100;

      const card = document.createElement("div");
      card.className = "chunk-card";
      const hasProgress = cOk + cErr > 0;
      card.innerHTML = `
        <div class="chunk-top">
          <span class="chunk-title">Câu ${start} – ${end}</span>
          <span class="chunk-count">${cOk + cErr}/${count}</span>
        </div>
        <div class="chunk-bar">
          <div class="chunk-bar-ok" style="width:${okPct}%"></div>
          <div class="chunk-bar-err" style="width:${errPct}%"></div>
        </div>
        <div class="chunk-meta">
          <span>Đúng: ${cOk} • Sai: ${cErr}</span>
          <button type="button" class="chunk-reset-btn" ${hasProgress ? "" : "disabled"} title="Xóa tiến độ phần này để làm lại">↺ Làm lại</button>
        </div>
      `;
      card.querySelector(".chunk-reset-btn").addEventListener("click", (e) => {
        e.stopPropagation();
        if (!hasProgress) return;
        if (confirm(`Bạn có chắc muốn đặt lại tiến độ Câu ${start} – ${end} để làm lại từ đầu?`)) {
          for (let id = start; id <= end; id++) {
            delete store.progress[id];
            delete practice.sessionAnswers[id];
            delete practice.revealed[id];
          }
          saveStore();
          renderDashboard();
          showToast(`Đã đặt lại tiến độ Câu ${start} – ${end}`);
        }
      });
      card.addEventListener("click", () => {
        practice.source = "range";
        practice.rangeStart = start;
        practice.rangeEnd = end;
        $("practiceSource").value = "range";
        $("rangeStart").value = start;
        $("rangeEnd").value = end;
        $("practiceRangeWrap").style.display = "inline-flex";
        buildPracticeList(true);
        switchView("practice");
      });
      grid.appendChild(card);
    }

    // Exam history
    const histHeader = $("examHistoryHeader");
    const histList = $("examHistoryList");
    if (store.examHistory.length > 0) {
      histHeader.style.display = "flex";
      histList.innerHTML = store.examHistory
        .slice(0, 6)
        .map(
          (h) => `
          <div class="history-item">
            <div>
              <strong>${h.correct}/${h.total} câu đúng</strong>
              <div class="muted">${escapeHtml(h.date)} • ${formatTime(h.durationSec)}</div>
            </div>
            <div class="history-score">${h.score10.toFixed(1)}</div>
          </div>`
        )
        .join("");
    } else {
      histHeader.style.display = "none";
      histList.innerHTML = "";
    }
  }

  // ==================== PRACTICE MODE ====================
  function buildPracticeList(resetIndex = true) {
    clearAutoNext();
    let items = [];
    if (practice.source === "all") {
      items = QUESTIONS.slice();
    } else if (practice.source === "forgettable") {
      items = FORGETTABLE_QUESTIONS.slice();
    } else if (practice.source === "unanswered") {
      items = QUESTIONS.filter((q) => !store.progress[q.id]);
    } else if (practice.source === "wrong") {
      items = QUESTIONS.filter((q) => store.progress[q.id]?.status === "wrong");
    } else if (practice.source === "bookmarked") {
      items = QUESTIONS.filter((q) => isBookmarked(q.id));
    } else if (practice.source === "range") {
      const s = Math.max(1, Math.min(400, Number(practice.rangeStart) || 1));
      const e = Math.max(s, Math.min(400, Number(practice.rangeEnd) || 50));
      items = QUESTIONS.filter((q) => q.id >= s && q.id <= e);
    }

    if (practice.shuffleQ) {
      items = shuffleArray(items);
    }

    practice.list = items;
    if (resetIndex) {
      practice.index = 0;
      practice.sessionAnswers = {};
      practice.revealed = {};
    } else if (practice.index >= practice.list.length) {
      practice.index = Math.max(0, practice.list.length - 1);
    }
    practice.optionOrders = {};
  }

  function getOptionOrder(qId) {
    if (!practice.optionOrders[qId]) {
      practice.optionOrders[qId] = practice.shuffleA ? shuffleArray(LETTERS) : LETTERS.slice();
    }
    return practice.optionOrders[qId];
  }

  function renderPractice() {
    if (practice.list.length === 0) {
      $("practiceEmpty").style.display = "block";
      $("practiceCard").style.display = "none";
      $("pNavGrid").innerHTML = "";
      $("pNavSummary").textContent = "0/0";
      return;
    }

    $("practiceEmpty").style.display = "none";
    $("practiceCard").style.display = "block";

    const q = practice.list[practice.index];
    const order = getOptionOrder(q.id);
    const chosen = practice.sessionAnswers[q.id];
    const isRevealed = Boolean(practice.revealed[q.id]);
    const locked = Boolean(chosen || isRevealed);

    $("pQNumber").textContent = q.label ? q.label : `Câu ${q.id}`;
    $("pQProgress").textContent = `${practice.index + 1} / ${practice.list.length}`;
    $("pQText").textContent = q.question;

    // Historical status tag
    const tag = $("pQStatus");
    const hist = store.progress[q.id];
    tag.className = "q-status-tag";
    if (hist?.status === "correct") {
      tag.textContent = "Đã từng đúng";
      tag.classList.add("show-ok");
    } else if (hist?.status === "wrong") {
      tag.textContent = "Từng làm sai";
      tag.classList.add("show-err");
    } else {
      tag.textContent = "";
    }

    // Bookmark
    const bm = isBookmarked(q.id);
    $("pBookmarkBtn").classList.toggle("active", bm);
    $("pBookmarkIcon").textContent = bm ? "★" : "☆";

    // Options
    const optWrap = $("pOptions");
    optWrap.innerHTML = "";
    order.forEach((origKey, i) => {
      const displayLetter = LETTERS[i];
      const btn = document.createElement("button");
      btn.className = "option-btn";
      if (locked) btn.classList.add("locked");

      if (locked) {
        if (origKey === q.answer) {
          btn.classList.add("correct");
        } else if (chosen === origKey) {
          btn.classList.add("wrong");
        }
      }

      btn.innerHTML = `
        <span class="option-letter">${displayLetter}</span>
        <span class="option-text">${escapeHtml(q.options[origKey])}</span>
      `;

      btn.addEventListener("click", (e) => {
        if (!locked) {
          e.stopPropagation();
          handlePracticeChoice(q, origKey);
          if (origKey === q.answer) {
            practice.lastTapTime = Date.now();
            practice.lastTapQId = q.id;
          }
        }
      });
      optWrap.appendChild(btn);
    });

    // Actions
    $("pExplanation").style.display = "none";
    if (locked) {
      $("pRevealBtn").style.display = "none";
      $("pRetryBtn").style.display = "inline-flex";
    } else {
      $("pRevealBtn").style.display = "inline-flex";
      $("pRetryBtn").style.display = "none";
    }

    $("pPrevBtn").disabled = practice.index === 0;
    $("pNextBtn").disabled = practice.index === practice.list.length - 1;

    renderPracticeNav();
  }

  function handlePracticeChoice(q, origKey) {
    practice.sessionAnswers[q.id] = origKey;
    const isCorrect = origKey === q.answer;
    const prev = store.progress[q.id] || { attempts: 0, wrongCount: 0 };
    store.progress[q.id] = {
      status: isCorrect ? "correct" : "wrong",
      lastChoice: origKey,
      attempts: prev.attempts + 1,
      wrongCount: prev.wrongCount + (isCorrect ? 0 : 1),
    };
    saveStore();
    renderPractice();

    clearAutoNext();
    if (isCorrect && practice.autoNext && practice.index < practice.list.length - 1) {
      practice.autoNextTimer = setTimeout(() => {
        practice.autoNextTimer = null;
        if (currentView === "practice" && practice.list[practice.index]?.id === q.id) {
          practice.index++;
          renderPractice();
        }
      }, 900);
    }
  }

  function renderPracticeNav() {
    const grid = $("pNavGrid");
    let doneCount = 0;
    const frag = document.createDocumentFragment();

    practice.list.forEach((q, idx) => {
      const st = store.progress[q.id]?.status;
      if (st) doneCount++;
      const cell = document.createElement("button");
      cell.className = "q-cell";
      if (idx === practice.index) cell.classList.add("current");
      if (st === "correct") cell.classList.add("correct");
      else if (st === "wrong") cell.classList.add("wrong");
      if (isBookmarked(q.id)) cell.classList.add("bookmarked");
      cell.textContent = q.shortLabel || q.id;
      cell.title = q.label ? q.label : `Câu ${q.id}`;
      cell.addEventListener("click", () => {
        clearAutoNext();
        practice.index = idx;
        renderPractice();
        closeAllDrawers();
      });
      frag.appendChild(cell);
    });

    grid.innerHTML = "";
    grid.appendChild(frag);
    $("pNavSummary").textContent = `${doneCount}/${practice.list.length} đã làm`;

    const curCell = grid.querySelector(".q-cell.current");
    if (curCell) curCell.scrollIntoView({ block: "nearest" });
  }

  // ==================== EXAM MODE ====================
  function startExam() {
    const count = Math.max(5, Math.min(400, Number($("examCount").value) || 40));
    const mins = Math.max(1, Math.min(180, Number($("examMinutes").value) || 30));
    const poolType = $("examPool").value;
    const shuffleOpts = $("examShuffleOpts").checked;

    let pool = QUESTIONS.slice();
    if (poolType === "forgettable") {
      pool = FORGETTABLE_QUESTIONS.slice();
    } else if (poolType === "wrong") {
      const wrongQs = QUESTIONS.filter((q) => store.progress[q.id]?.status === "wrong");
      if (wrongQs.length >= count) {
        pool = wrongQs;
      } else {
        const rest = shuffleArray(QUESTIONS.filter((q) => store.progress[q.id]?.status !== "wrong"));
        pool = wrongQs.concat(rest.slice(0, count - wrongQs.length));
      }
    } else if (poolType === "bookmarked") {
      const bmQs = QUESTIONS.filter((q) => isBookmarked(q.id));
      if (bmQs.length === 0) {
        showToast("Bạn chưa đánh dấu câu nào!");
        return;
      }
      pool = bmQs;
    }

    const picked = shuffleArray(pool).slice(0, Math.min(count, pool.length));
    exam.active = true;
    exam.items = picked.map((q) => ({
      q,
      optionOrder: shuffleOpts ? shuffleArray(LETTERS) : LETTERS.slice(),
    }));
    exam.answers = {};
    exam.flags = new Set();
    exam.index = 0;
    exam.totalSeconds = mins * 60;
    exam.remainingSeconds = mins * 60;
    exam.lastResult = null;

    $("examSetup").style.display = "none";
    $("examResult").style.display = "none";
    $("examActive").style.display = "block";
    $("examTitle").textContent = `Đề thi thử (${exam.items.length} câu)`;

    clearInterval(exam.timerId);
    updateExamTimerUI();
    exam.timerId = setInterval(() => {
      exam.remainingSeconds--;
      updateExamTimerUI();
      if (exam.remainingSeconds <= 0) {
        submitExam(true);
      }
    }, 1000);

    renderExamQuestion();
  }

  function updateExamTimerUI() {
    const el = $("examTimer");
    el.textContent = formatTime(exam.remainingSeconds);
    el.classList.toggle("warning", exam.remainingSeconds <= 120);
  }

  function renderExamQuestion() {
    const item = exam.items[exam.index];
    const q = item.q;
    const chosen = exam.answers[exam.index];

    $("eQBadge").textContent = `Câu ${exam.index + 1} / ${exam.items.length}`;
    $("eOrigId").textContent = q.label ? `(${q.label})` : `(Ngân hàng: Câu ${q.id})`;
    $("eQText").textContent = q.question;

    const isFlagged = exam.flags.has(exam.index);
    $("eFlagBtn").classList.toggle("active", isFlagged);
    $("eFlagBtn").textContent = isFlagged ? "⚑ Đã đánh dấu xem lại" : "⚑ Đánh dấu xem lại";

    const optWrap = $("eOptions");
    optWrap.innerHTML = "";
    item.optionOrder.forEach((origKey, i) => {
      const btn = document.createElement("button");
      btn.className = "option-btn";
      if (chosen === origKey) btn.classList.add("selected");
      btn.innerHTML = `
        <span class="option-letter">${LETTERS[i]}</span>
        <span class="option-text">${escapeHtml(q.options[origKey])}</span>
      `;
      btn.addEventListener("click", () => {
        exam.answers[exam.index] = origKey;
        renderExamQuestion();
      });
      optWrap.appendChild(btn);
    });

    $("ePrevBtn").disabled = exam.index === 0;
    $("eNextBtn").disabled = exam.index === exam.items.length - 1;

    const answeredCount = Object.keys(exam.answers).length;
    $("examAnsweredCount").textContent = `Đã chọn: ${answeredCount} / ${exam.items.length}`;
    $("eGridSummary").textContent = `${answeredCount}/${exam.items.length}`;

    const grid = $("eNavGrid");
    const frag = document.createDocumentFragment();
    exam.items.forEach((_, idx) => {
      const cell = document.createElement("button");
      cell.className = "q-cell";
      if (idx === exam.index) cell.classList.add("current");
      if (exam.answers[idx]) cell.classList.add("answered");
      if (exam.flags.has(idx)) cell.classList.add("bookmarked");
      cell.textContent = idx + 1;
      cell.addEventListener("click", () => {
        exam.index = idx;
        renderExamQuestion();
        closeAllDrawers();
      });
      frag.appendChild(cell);
    });
    grid.innerHTML = "";
    grid.appendChild(frag);
  }

  function submitExam(auto = false) {
    const unanswered = exam.items.length - Object.keys(exam.answers).length;
    if (!auto && unanswered > 0) {
      if (!confirm(`Bạn còn ${unanswered} câu chưa chọn đáp án. Bạn có chắc muốn nộp bài?`)) {
        return;
      }
    }

    clearInterval(exam.timerId);
    exam.active = false;

    let correct = 0;
    let wrong = 0;
    let skipped = 0;

    exam.items.forEach((item, idx) => {
      const choice = exam.answers[idx];
      const q = item.q;
      if (!choice) {
        skipped++;
      } else if (choice === q.answer) {
        correct++;
        const prev = store.progress[q.id] || { attempts: 0, wrongCount: 0 };
        store.progress[q.id] = {
          status: "correct",
          lastChoice: choice,
          attempts: prev.attempts + 1,
          wrongCount: prev.wrongCount,
        };
      } else {
        wrong++;
        const prev = store.progress[q.id] || { attempts: 0, wrongCount: 0 };
        store.progress[q.id] = {
          status: "wrong",
          lastChoice: choice,
          attempts: prev.attempts + 1,
          wrongCount: prev.wrongCount + 1,
        };
      }
    });

    const total = exam.items.length;
    const score10 = total ? (correct / total) * 10 : 0;
    const durationSec = Math.max(1, exam.totalSeconds - exam.remainingSeconds);

    const now = new Date();
    const dateStr = `${String(now.getDate()).padStart(2, "0")}/${String(now.getMonth() + 1).padStart(2, "0")}/${now.getFullYear()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    store.examHistory.unshift({ date: dateStr, total, correct, score10, durationSec });
    if (store.examHistory.length > 20) store.examHistory.length = 20;
    saveStore();

    exam.lastResult = { total, correct, wrong, skipped, score10, durationSec };
    exam.reviewWrongOnly = false;

    $("examActive").style.display = "none";
    $("examResult").style.display = "block";
    renderExamResult();
  }

  function renderExamResult() {
    const r = exam.lastResult;
    $("resScore10").textContent = r.score10.toFixed(1);
    $("resCorrect").textContent = `Đúng: ${r.correct}`;
    $("resWrong").textContent = `Sai: ${r.wrong}`;
    $("resSkipped").textContent = `Bỏ trống: ${r.skipped}`;
    $("resTime").textContent = `Thời gian: ${formatTime(r.durationSec)}`;

    if (r.score10 >= 8.5) $("resHeadline").textContent = "Xuất sắc! Bạn nắm bài rất chắc!";
    else if (r.score10 >= 7) $("resHeadline").textContent = "Khá tốt! Cố gắng ôn thêm các câu sai nhé.";
    else if (r.score10 >= 5) $("resHeadline").textContent = "Đạt yêu cầu! Hãy xem lại đáp án bên dưới.";
    else $("resHeadline").textContent = "Cần ôn tập thêm! Xem kỹ các câu làm sai nhé.";

    const wrap = $("examReviewList");
    wrap.innerHTML = "";

    exam.items.forEach((item, idx) => {
      const q = item.q;
      const choice = exam.answers[idx];
      const isOk = choice === q.answer;
      if (exam.reviewWrongOnly && isOk) return;

      const card = document.createElement("div");
      card.className = "browse-item";
      const badge = isOk
        ? `<span class="badge-pill badge-success">Đúng</span>`
        : choice
        ? `<span class="badge-pill badge-danger">Sai</span>`
        : `<span class="badge-pill badge-muted">Bỏ trống</span>`;

      const optsHtml = item.optionOrder
        .map((origKey, i) => {
          let cls = "browse-opt";
          if (origKey === q.answer) cls += " is-correct";
          else if (origKey === choice) cls += " is-user-wrong";
          return `<div class="${cls}"><strong>${LETTERS[i]}.</strong> ${escapeHtml(q.options[origKey])}</div>`;
        })
        .join("");

      card.innerHTML = `
        <div class="browse-item-head">
          <div class="browse-q">Câu ${idx + 1} (NH #${q.id}): ${escapeHtml(q.question)}</div>
          ${badge}
        </div>
        <div class="browse-opts">${optsHtml}</div>
      `;
      wrap.appendChild(card);
    });
  }

  // ==================== BROWSE / SEARCH ====================
  function filterBrowse() {
    const qNorm = normalizeVN(browse.query.trim());
    browse.filtered = QUESTIONS.filter((q) => {
      const st = store.progress[q.id]?.status;
      if (browse.filter === "unanswered" && st) return false;
      if (browse.filter === "correct" && st !== "correct") return false;
      if (browse.filter === "wrong" && st !== "wrong") return false;
      if (browse.filter === "bookmarked" && !isBookmarked(q.id)) return false;

      if (qNorm) {
        const hay = normalizeVN(
          `cau ${q.id} ${q.question} ${q.options.A} ${q.options.B} ${q.options.C} ${q.options.D}`
        );
        if (!hay.includes(qNorm)) return false;
      }
      return true;
    });
  }

  function renderBrowse(resetPaging = true) {
    filterBrowse();
    if (resetPaging) browse.shown = browse.pageSize;

    const total = browse.filtered.length;
    $("browseCount").textContent = `Hiển thị ${Math.min(browse.shown, total)} / ${total} câu hỏi`;

    const list = $("browseList");
    list.innerHTML = "";
    const slice = browse.filtered.slice(0, browse.shown);

    if (slice.length === 0) {
      list.innerHTML = `<div class="card empty-state"><h3>Không tìm thấy câu hỏi phù hợp</h3><p class="muted">Hãy thử từ khóa hoặc bộ lọc khác.</p></div>`;
      $("browseLoadMoreWrap").style.display = "none";
      return;
    }

    const frag = document.createDocumentFragment();
    slice.forEach((q) => {
      const bm = isBookmarked(q.id);
      const item = document.createElement("div");
      item.className = "browse-item";

      const optsHtml = LETTERS.map((L) => {
        const cls = browse.showAns && L === q.answer ? "browse-opt is-correct" : "browse-opt";
        return `<div class="${cls}"><strong>${L}.</strong> ${escapeHtml(q.options[L])}</div>`;
      }).join("");

      item.innerHTML = `
        <div class="browse-item-head">
          <div class="browse-q"><span class="q-badge" style="margin-right:0.45rem;">Câu ${q.id}</span>${escapeHtml(q.question)}</div>
          <button class="bookmark-btn ${bm ? "active" : ""}" data-bm="${q.id}">${bm ? "★" : "☆"}</button>
        </div>
        <div class="browse-opts">${optsHtml}</div>
      `;

      item.querySelector("[data-bm]").addEventListener("click", (e) => {
        toggleBookmark(q.id);
        const active = isBookmarked(q.id);
        e.currentTarget.classList.toggle("active", active);
        e.currentTarget.textContent = active ? "★" : "☆";
      });

      frag.appendChild(item);
    });

    list.appendChild(frag);
    $("browseLoadMoreWrap").style.display = browse.shown < total ? "block" : "none";
  }

  // ==================== EVENTS ====================
  function bindEvents() {
    $("themeToggle").addEventListener("click", () => {
      applyTheme(store.theme === "dark" ? "light" : "dark");
    });

    $("brandHome").addEventListener("click", () => switchView("dashboard"));

    document.querySelectorAll(".nav-tab, .mobile-nav-item").forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.dataset.view));
    });

    $("pOpenNavBtn")?.addEventListener("click", () => {
      openDrawer(document.querySelector("#view-practice .practice-sidebar"));
    });
    $("pCloseNavBtn")?.addEventListener("click", closeAllDrawers);
    $("eOpenNavBtn")?.addEventListener("click", () => {
      openDrawer(document.querySelector("#examActive .practice-sidebar"));
    });
    $("eCloseNavBtn")?.addEventListener("click", closeAllDrawers);
    $("drawerBackdrop")?.addEventListener("click", closeAllDrawers);

    $("practiceCard")?.addEventListener("click", (e) => {
      if (e.target.closest("button:not(.option-btn), a, input, select, label")) return;
      const q = practice.list[practice.index];
      if (!q || practice.sessionAnswers[q.id] !== q.answer) return;
      const now = Date.now();
      if (practice.lastTapQId === q.id && now - practice.lastTapTime <= 400) {
        advancePracticeIfCorrect();
      } else {
        practice.lastTapTime = now;
        practice.lastTapQId = q.id;
      }
    });

    // Dashboard quick actions
    $("btnQuickPractice").addEventListener("click", () => {
      practice.source = "all";
      $("practiceSource").value = "all";
      $("practiceRangeWrap").style.display = "none";
      buildPracticeList(true);
      switchView("practice");
    });

    $("btnQuickUnanswered").addEventListener("click", () => {
      practice.source = "unanswered";
      $("practiceSource").value = "unanswered";
      $("practiceRangeWrap").style.display = "none";
      buildPracticeList(true);
      switchView("practice");
    });

    $("btnQuickExam").addEventListener("click", () => {
      $("examCount").value = 40;
      $("examMinutes").value = 30;
      switchView("exam");
    });

    $("btnQuickForgettable")?.addEventListener("click", () => {
      practice.source = "forgettable";
      $("practiceSource").value = "forgettable";
      $("practiceRangeWrap").style.display = "none";
      buildPracticeList(true);
      switchView("practice");
    });

    $("btnStudyWrong").addEventListener("click", () => {
      practice.source = "wrong";
      $("practiceSource").value = "wrong";
      $("practiceRangeWrap").style.display = "none";
      buildPracticeList(true);
      switchView("practice");
    });

    $("btnStudyBookmarks").addEventListener("click", () => {
      practice.source = "bookmarked";
      $("practiceSource").value = "bookmarked";
      $("practiceRangeWrap").style.display = "none";
      buildPracticeList(true);
      switchView("practice");
    });

    $("btnResetProgress").addEventListener("click", () => {
      if (confirm("Bạn có chắc muốn xóa toàn bộ tiến độ ôn tập, đánh dấu và lịch sử thi thử?")) {
        store.progress = {};
        store.bookmarks = [];
        store.examHistory = [];
        saveStore();
        practice.sessionAnswers = {};
        practice.revealed = {};
        renderDashboard();
        showToast("Đã đặt lại toàn bộ tiến độ");
      }
    });

    // Practice toolbar
    $("practiceSource").addEventListener("change", (e) => {
      practice.source = e.target.value;
      $("practiceRangeWrap").style.display = practice.source === "range" ? "inline-flex" : "none";
      buildPracticeList(true);
      renderPractice();
    });

    $("btnApplyRange").addEventListener("click", () => {
      practice.rangeStart = Number($("rangeStart").value) || 1;
      practice.rangeEnd = Number($("rangeEnd").value) || 50;
      buildPracticeList(true);
      renderPractice();
    });

    $("optShuffleQ").addEventListener("change", (e) => {
      practice.shuffleQ = e.target.checked;
      buildPracticeList(true);
      renderPractice();
    });

    $("optShuffleA").addEventListener("change", (e) => {
      practice.shuffleA = e.target.checked;
      practice.optionOrders = {};
      renderPractice();
    });

    $("optAutoNext").addEventListener("change", (e) => {
      practice.autoNext = e.target.checked;
    });

    $("btnPracticeResetFilter").addEventListener("click", () => {
      practice.source = "all";
      $("practiceSource").value = "all";
      $("practiceRangeWrap").style.display = "none";
      buildPracticeList(true);
      renderPractice();
    });

    // Practice controls
    $("pBookmarkBtn").addEventListener("click", () => {
      const q = practice.list[practice.index];
      if (!q) return;
      toggleBookmark(q.id);
      renderPractice();
    });

    $("pRevealBtn").addEventListener("click", () => {
      const q = practice.list[practice.index];
      if (!q) return;
      practice.revealed[q.id] = true;
      renderPractice();
    });

    $("pRetryBtn").addEventListener("click", () => {
      const q = practice.list[practice.index];
      if (!q) return;
      delete practice.sessionAnswers[q.id];
      delete practice.revealed[q.id];
      renderPractice();
    });

    $("pPrevBtn").addEventListener("click", () => {
      clearAutoNext();
      if (practice.index > 0) {
        practice.index--;
        renderPractice();
      }
    });

    $("pNextBtn").addEventListener("click", () => {
      clearAutoNext();
      if (practice.index < practice.list.length - 1) {
        practice.index++;
        renderPractice();
      }
    });

    // Exam presets & controls
    document.querySelectorAll(".preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        $("examCount").value = btn.dataset.count;
        $("examMinutes").value = btn.dataset.mins;
      });
    });

    $("btnStartExam").addEventListener("click", startExam);
    $("examPool")?.addEventListener("change", (e) => {
      if (e.target.value === "forgettable") {
        $("examCount").value = FORGETTABLE_QUESTIONS.length || 36;
      }
    });
    $("btnSubmitExam").addEventListener("click", () => submitExam(false));
    $("btnCancelExam").addEventListener("click", () => {
      if (confirm("Thoát bài thi hiện tại? Kết quả sẽ không được lưu.")) {
        clearInterval(exam.timerId);
        exam.active = false;
        $("examActive").style.display = "none";
        $("examSetup").style.display = "block";
      }
    });

    $("eFlagBtn").addEventListener("click", () => {
      if (exam.flags.has(exam.index)) exam.flags.delete(exam.index);
      else exam.flags.add(exam.index);
      renderExamQuestion();
    });

    $("ePrevBtn").addEventListener("click", () => {
      if (exam.index > 0) {
        exam.index--;
        renderExamQuestion();
      }
    });

    $("eNextBtn").addEventListener("click", () => {
      if (exam.index < exam.items.length - 1) {
        exam.index++;
        renderExamQuestion();
      }
    });

    $("btnNewExam").addEventListener("click", () => {
      $("examResult").style.display = "none";
      $("examSetup").style.display = "block";
    });

    $("btnFilterResWrong").addEventListener("click", () => {
      exam.reviewWrongOnly = true;
      renderExamResult();
    });

    $("btnFilterResAll").addEventListener("click", () => {
      exam.reviewWrongOnly = false;
      renderExamResult();
    });

    // Browse controls
    let searchTimer = null;
    $("browseSearch").addEventListener("input", (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        browse.query = e.target.value;
        renderBrowse(true);
      }, 160);
    });

    $("browseFilter").addEventListener("change", (e) => {
      browse.filter = e.target.value;
      renderBrowse(true);
    });

    $("browseShowAns").addEventListener("change", (e) => {
      browse.showAns = e.target.checked;
      renderBrowse(false);
    });

    $("btnBrowseLoadMore").addEventListener("click", () => {
      browse.shown += browse.pageSize;
      renderBrowse(false);
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if (!appUnlocked) return;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;

      if (e.key === "Escape") {
        closeAllDrawers();
        return;
      }

      if (currentView === "practice" && practice.list.length > 0) {
        const q = practice.list[practice.index];
        const key = e.key.toLowerCase();
        if (e.key === "Enter") {
          const active = document.activeElement;
          if (active && active.tagName === "BUTTON" && !active.classList.contains("option-btn")) return;
          if (practice.sessionAnswers[q.id] || practice.revealed[q.id]) {
            e.preventDefault();
            advancePracticeNext();
          }
        } else if (e.key === "ArrowLeft" && practice.index > 0) {
          clearAutoNext();
          practice.index--;
          renderPractice();
        } else if (e.key === "ArrowRight" && practice.index < practice.list.length - 1) {
          clearAutoNext();
          practice.index++;
          renderPractice();
        } else if (key === "s") {
          toggleBookmark(q.id);
          renderPractice();
        } else if (key === "e") {
          practice.revealed[q.id] = true;
          renderPractice();
        } else {
          const map = { "1": 0, "2": 1, "3": 2, "4": 3, a: 0, b: 1, c: 2, d: 3 };
          if (key in map && !practice.sessionAnswers[q.id] && !practice.revealed[q.id]) {
            const order = getOptionOrder(q.id);
            const origKey = order[map[key]];
            if (origKey) handlePracticeChoice(q, origKey);
          }
        }
      } else if (currentView === "exam" && exam.active) {
        const key = e.key.toLowerCase();
        if (e.key === "Enter") {
          const active = document.activeElement;
          if (active && active.tagName === "BUTTON" && !active.classList.contains("option-btn")) return;
          if (exam.answers[exam.index] && exam.index < exam.items.length - 1) {
            e.preventDefault();
            exam.index++;
            renderExamQuestion();
          }
        } else if (e.key === "ArrowLeft" && exam.index > 0) {
          exam.index--;
          renderExamQuestion();
        } else if (e.key === "ArrowRight" && exam.index < exam.items.length - 1) {
          exam.index++;
          renderExamQuestion();
        } else {
          const map = { "1": 0, "2": 1, "3": 2, "4": 3, a: 0, b: 1, c: 2, d: 3 };
          if (key in map) {
            const origKey = exam.items[exam.index].optionOrder[map[key]];
            if (origKey) {
              exam.answers[exam.index] = origKey;
              renderExamQuestion();
            }
          }
        }
      }
    });
  }

  // ==================== ACCESS KEY GATE ====================
  function getDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_STORAGE_KEY);
      if (!id || id.length < 8) {
        id = window.crypto?.randomUUID
          ? window.crypto.randomUUID()
          : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
        localStorage.setItem(DEVICE_STORAGE_KEY, id);
      }
      return id;
    } catch (_) {
      return `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    }
  }

  async function verifyWithServer(payload) {
    const res = await fetch("/api/verify-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || "Không thể xác thực key.");
    }
    return data.token;
  }

  async function fetchQuestions(token, deviceId) {
    const res = await fetch("/api/questions", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Device-Id": deviceId,
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !Array.isArray(data.questions)) {
      throw new Error(data.error || "Không thể tải ngân hàng câu hỏi.");
    }
    QUESTIONS = data.questions;
    FORGETTABLE_QUESTIONS = Array.isArray(data.forgettableQuestions) ? data.forgettableQuestions : [];
  }

  function unlockApp() {
    appUnlocked = true;
    $("keyGate").style.display = "none";
    $("appShell").style.display = "block";
    if (!appInitialized) {
      appInitialized = true;
      bindEvents();
      $("btnLockApp")?.addEventListener("click", lockApp);
    }
    renderDashboard();
  }

  function lockApp() {
    if (exam.active && !confirm("Bạn đang trong bài thi thử. Khóa ứng dụng sẽ hủy bài thi hiện tại?")) {
      return;
    }
    if (exam.active) {
      clearInterval(exam.timerId);
      exam.active = false;
      $("examActive").style.display = "none";
      $("examSetup").style.display = "block";
    }
    try {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch (_) {}
    QUESTIONS = [];
    FORGETTABLE_QUESTIONS = [];
    appUnlocked = false;
    closeAllDrawers();
    clearAutoNext();
    $("appShell").style.display = "none";
    $("keyGate").style.display = "flex";
    $("keyError").textContent = "";
    $("keyInput").value = "";
    $("keyInput").focus();
  }

  async function initAuthGate() {
    const deviceId = getDeviceId();
    let savedToken = "";
    try {
      savedToken = localStorage.getItem(AUTH_STORAGE_KEY) || "";
    } catch (_) {}

    if (savedToken) {
      try {
        const verifiedToken = await verifyWithServer({ token: savedToken, deviceId });
        await fetchQuestions(verifiedToken, deviceId);
        unlockApp();
      } catch (_) {
        try {
          localStorage.removeItem(AUTH_STORAGE_KEY);
        } catch (__) {}
        $("keyGate").style.display = "flex";
        $("appShell").style.display = "none";
        $("keyInput")?.focus();
      }
    } else {
      $("keyGate").style.display = "flex";
      $("appShell").style.display = "none";
      $("keyInput")?.focus();
    }

    $("keyGateForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const raw = $("keyInput").value.trim();
      if (!raw) {
        $("keyError").textContent = "Vui lòng nhập key.";
        return;
      }

      const btn = $("keySubmitBtn");
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Đang xác thực...";
      $("keyError").textContent = "";

      try {
        const token = await verifyWithServer({ key: raw, deviceId });
        await fetchQuestions(token, deviceId);
        try {
          localStorage.setItem(AUTH_STORAGE_KEY, token);
        } catch (_) {}
        $("keyInput").value = "";
        unlockApp();
      } catch (err) {
        $("keyError").textContent = err.message || "Key không hợp lệ.";
        $("keyInput").select();
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    });
  }

  // ==================== INIT ====================
  applyTheme(store.theme);
  initAuthGate();
})();
