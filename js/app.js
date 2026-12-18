import {
  DEFAULT_GEMINI_MODEL,
  PRESET_GEMINI_MODELS,
  translateText,
  transcribeAudio,
  translateAudio,
  translateImage,
  fetchAvailableModels,
} from "./gemini.js";
import {
  speakText,
  LiveSpeechController,
  AudioRecorderController,
  isLiveSpeechSupported,
  compressImageFile,
} from "./speech.js";
import { PHRASE_CATEGORIES, TRAVEL_PHRASES } from "./phrases.js";

const STORAGE_KEYS = {
  SETTINGS: "yuejp_settings_v1",
  HISTORY: "yuejp_history_v1",
  FAVORITES: "yuejp_favorites_v1",
};

const DEFAULT_SETTINGS = {
  apiKey: "",
  model: DEFAULT_GEMINI_MODEL,
  speechRate: 0.95,
  showGuide: true,
  autoSpeak: false,
  darkMode: window.matchMedia?.("(prefers-color-scheme: dark)")?.matches || false,
  voiceEngine: "gemini", // "gemini" (native audio) | "live" (Web Speech API)
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...DEFAULT_SETTINGS };
    }

    // Preserve Gemini key seamlessly whether stored in apiKey or multi-provider apiKeys.gemini
    const apiKey = parsed.apiKey || parsed.apiKeys?.gemini || "";
    const rawModel = parsed.models?.gemini || parsed.model || DEFAULT_GEMINI_MODEL;
    const model = rawModel === "gemini-2.5-flash" ? DEFAULT_GEMINI_MODEL : rawModel;

    return {
      ...DEFAULT_SETTINGS,
      apiKey,
      model,
      speechRate: Number(parsed.speechRate) || DEFAULT_SETTINGS.speechRate,
      showGuide: parsed.showGuide !== undefined ? Boolean(parsed.showGuide) : true,
      autoSpeak: Boolean(parsed.autoSpeak),
      darkMode: parsed.darkMode !== undefined ? Boolean(parsed.darkMode) : DEFAULT_SETTINGS.darkMode,
      voiceEngine: parsed.voiceEngine === "live" ? "live" : "gemini",
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function loadArray(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// App State
const state = {
  settings: loadSettings(),
  history: loadArray(STORAGE_KEYS.HISTORY),
  favorites: new Set(loadArray(STORAGE_KEYS.FAVORITES)),
  activeTab: "translate",
  direction: "yue-to-ja", // "yue-to-ja" | "ja-to-yue"
  tone: "polite",
  lastResult: null,
  f2fRotated: true,
  f2fAutoSpeak: true,
  f2fConfirmBeforeSend: true,
  f2fLastJp: "",
  f2fLastYue: "",
  camMode: "menu",
  currentImage: null, // { base64, dataUrl, mimeType }
  activePhraseCat: "all",
  phraseQuery: "",
  activeRecorderTarget: null, // "main" | "f2f-yue" | "f2f-jp" | null
  bigCardPayload: null,
};

const liveSpeech = new LiveSpeechController();
const audioRecorder = new AudioRecorderController();

const $ = (id) => document.getElementById(id);

function saveSettings() {
  localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(state.settings));
}

function saveHistory() {
  localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(state.history.slice(0, 30)));
}

function saveFavorites() {
  localStorage.setItem(STORAGE_KEYS.FAVORITES, JSON.stringify([...state.favorites]));
}

let toastTimer = null;
function showToast(msg, duration = 3000) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), duration);
}

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/* ===========================
   UI Sync & Navigation
=========================== */
function applyTheme() {
  const isDark = Boolean(state.settings.darkMode);
  document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  $("themeIcon").textContent = isDark ? "☀️" : "🌙";
  $("btnToggleTheme").title = isDark ? "切換淺色模式" : "切換深色模式";
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", isDark ? "#141312" : "#D94126");
}

function syncHeaderAndBanner() {
  applyTheme();
  const hasKey = Boolean(state.settings.apiKey?.trim());
  const badge = $("statusBadge");
  const banner = $("apiBanner");

  if (hasKey) {
    badge.textContent = `Gemini · ${state.settings.model}`;
    badge.classList.add("ready");
    banner.classList.add("hidden");
  } else {
    badge.textContent = "未設 API Key · 短句可用";
    badge.classList.remove("ready");
    banner.classList.remove("hidden");
  }

  $("btnShowGuide").classList.toggle("active-pill", state.settings.showGuide);
  $("guideBadgeText").textContent = "あ/abc";

  syncVoiceEngineLabels();
}

function syncVoiceEngineLabels() {
  const isLive = state.settings.voiceEngine === "live";
  const label = isLive ? "即時語音" : "Gemini 錄音";
  $("voiceEngineLabel").textContent = label;
  $("btnVoiceEngine").classList.toggle("live", isLive);
  $("btnF2FEngine").textContent = isLive ? "⚡ 即時語音" : "🎙️ Gemini 錄音";
}

function switchTab(tab) {
  stopAnyRecording();
  state.activeTab = tab;
  $("app").classList.toggle("f2f-mode", tab === "f2f");
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  $(`view-${tab}`)?.classList.add("active");
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });
}

function syncDirectionUI() {
  const isYueToJa = state.direction === "yue-to-ja";
  $("btnDirYueJa").classList.toggle("active", isYueToJa);
  $("btnDirJaYue").classList.toggle("active", !isYueToJa);

  $("sourceLangLabel").textContent = isYueToJa
    ? "廣東話（口語直打或講出嚟）"
    : "日本語（輸入或錄音譯成廣東話）";
  $("sourceInput").placeholder = isYueToJa
    ? "例如：唔該，我哋兩位，想叫碗唔辣嘅豚骨拉麵走蔥，同埋一杯凍烏龍茶走冰。"
    : "例：すみません、現金のみのお支払いとなります。";
  $("micMainText").textContent = isYueToJa ? "講廣東話" : "講日文";
  $("btnMicMain").classList.toggle("jp-mode", !isYueToJa);
}

/* ===========================
   Tab 1: Instant Translate
=========================== */
async function runTextTranslation() {
  const text = $("sourceInput").value.trim();
  if (!text) {
    showToast("請先輸入內容或者撳咪講嘢");
    return;
  }
  if (!ensureApiKey()) return;

  setTranslateLoading(true, "Gemini 翻譯緊，等一陣…");
  try {
    const result = await translateText({
      apiKey: state.settings.apiKey,
      model: state.settings.model,
      text,
      direction: state.direction,
      tone: state.tone,
    });
    handleTranslationSuccess(result, state.direction);
  } catch (err) {
    showToast(err.message || "翻譯失敗", 4500);
  } finally {
    setTranslateLoading(false);
  }
}

function setTranslateLoading(loading, msg = "") {
  $("translateLoading").classList.toggle("hidden", !loading);
  if (msg) $("loadingMessage").textContent = msg;
  $("btnTranslate").disabled = loading;
}

function handleTranslationSuccess(res, direction) {
  if (!res?.targetText) {
    showToast(res?.sourceText || "未能辨識內容，請再試一次", 3200);
    return;
  }

  const isToJa = direction === "yue-to-ja";
  const record = {
    id: Date.now(),
    direction,
    tone: state.tone,
    sourceText: res.sourceText || $("sourceInput").value.trim(),
    targetText: res.targetText,
    hiragana: res.hiragana || "",
    romaji: res.romaji || "",
    cantoneseNote: res.cantoneseNote || "",
    alternatives: Array.isArray(res.alternatives) ? res.alternatives : [],
  };

  state.lastResult = record;
  renderMainResult(record);

  state.history.unshift(record);
  if (state.history.length > 30) state.history.pop();
  saveHistory();
  renderHistory();

  if (state.settings.autoSpeak) {
    speakText(record.targetText, isToJa ? "ja" : "yue", state.settings.speechRate);
  }
}

function renderMainResult(rec) {
  if (!rec) return;
  const isToJa = rec.direction === "yue-to-ja";
  const toneLabels = { polite: "禮貌敬語", casual: "輕鬆口語", "extra-polite": "超客氣" };

  $("targetLangLabel").textContent = isToJa
    ? `日本語（${toneLabels[rec.tone] || "禮貌敬語"}）`
    : "香港廣東話（口語翻譯）";

  $("resultTargetText").textContent = rec.targetText;

  const showPron = state.settings.showGuide && (rec.hiragana || rec.romaji);
  $("pronunciationBox").classList.toggle("hidden", !showPron);
  $("rowHiragana").classList.toggle("hidden", !rec.hiragana);
  $("rowRomaji").classList.toggle("hidden", !rec.romaji);
  $("resultHiragana").textContent = rec.hiragana || "";
  $("resultRomaji").textContent = rec.romaji || "";

  if (rec.cantoneseNote) {
    $("resultNote").textContent = rec.cantoneseNote;
    $("resultNoteBox").classList.remove("hidden");
  } else {
    $("resultNoteBox").classList.add("hidden");
  }

  const alts = (rec.alternatives || []).filter((a) => a?.text);
  if (alts.length) {
    $("resultAltList").innerHTML = alts
      .map(
        (a, idx) => `
      <div class="alt-item">
        <div>
          <div><strong>${escapeHtml(a.text)}</strong></div>
          ${a.romaji && state.settings.showGuide ? `<div class="pron-val mono">${escapeHtml(a.romaji)}</div>` : ""}
        </div>
        <button type="button" class="icon-mini" data-alt-speak="${idx}" title="朗讀">🔊</button>
      </div>`
      )
      .join("");
    $("resultAltList").querySelectorAll("[data-alt-speak]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = alts[Number(btn.dataset.altSpeak)];
        if (item) speakText(item.text, isToJa ? "ja" : "yue", state.settings.speechRate);
      });
    });
    $("resultAltBox").classList.remove("hidden");
  } else {
    $("resultAltBox").classList.add("hidden");
  }

  $("resultCard").classList.remove("hidden");
}

function renderHistory() {
  const list = $("historyList");
  if (!state.history.length) {
    list.innerHTML = `<p class="empty-hint">暫時未有翻譯記錄。你可以試下打句廣東話或者撳咪講嘢！</p>`;
    return;
  }

  list.innerHTML = state.history
    .map(
      (item, idx) => `
      <div class="history-item" data-hist-idx="${idx}">
        <div class="history-src">${item.direction === "yue-to-ja" ? "🇭🇰" : "🇯🇵"} ${escapeHtml(item.sourceText)}</div>
        <div class="history-dst">${item.direction === "yue-to-ja" ? "🇯🇵" : "🇭🇰"} ${escapeHtml(item.targetText)}</div>
        ${state.settings.showGuide && item.romaji ? `<div class="history-romaji">${escapeHtml(item.romaji)}</div>` : ""}
      </div>`
    )
    .join("");

  list.querySelectorAll(".history-item").forEach((el) => {
    el.addEventListener("click", () => {
      const rec = state.history[Number(el.dataset.histIdx)];
      if (!rec) return;
      state.direction = rec.direction;
      syncDirectionUI();
      $("sourceInput").value = rec.sourceText;
      $("btnClearInput").classList.remove("hidden");
      state.lastResult = rec;
      renderMainResult(rec);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });
}

/* ===========================
   Voice Input Handling (Shared by Tab 1 & Tab 2)
=========================== */
function stopAnyRecording() {
  if (audioRecorder.active) audioRecorder.stop();
  if (liveSpeech.active) liveSpeech.stop();
  clearRecordingVisuals();
}

function clearRecordingVisuals() {
  state.activeRecorderTarget = null;
  $("btnMicMain").classList.remove("recording");
  $("recordingStatus").classList.add("hidden");
  syncDirectionUI();

  $("btnF2FMicYue").classList.remove("recording");
  $("f2fMicYueText").textContent = "🎤 講廣東話";
  $("btnF2FMicJp").classList.remove("recording");
  $("f2fMicJpText").textContent = "🎤 日本語で話す";
}

async function toggleVoiceCapture(target) {
  if (state.activeRecorderTarget) {
    stopAnyRecording();
    return;
  }

  if (!ensureApiKey()) return;

  const isJa =
    target === "f2f-jp" || (target === "main" && state.direction === "ja-to-yue");
  const direction = isJa ? "ja-to-yue" : "yue-to-ja";
  const useLive = state.settings.voiceEngine === "live" && isLiveSpeechSupported();

  state.activeRecorderTarget = target;
  setRecordingVisual(target, true, useLive);

  if (useLive) {
    liveSpeech.start({
      lang: isJa ? "ja" : "yue",
      onInterim: (text) => {
        if (target === "main") {
          $("sourceInput").value = text;
          $("btnClearInput").classList.toggle("hidden", !text);
        } else if (target === "f2f-yue") {
          $("f2fYueInput").value = text;
          $("btnF2FDraftClear").classList.toggle("hidden", !text);
        } else {
          $("f2fJpDisplay").innerHTML = `<div class="f2f-text-sub">聞き取り中：${escapeHtml(text)}</div>`;
        }
      },
      onFinal: async (finalText) => {
        clearRecordingVisuals();
        if (!finalText) return;
        if (target === "main") {
          $("sourceInput").value = finalText;
          await runTextTranslation();
        } else if (target === "f2f-yue" && state.f2fConfirmBeforeSend) {
          $("f2fYueInput").value = finalText;
          $("btnF2FDraftClear").classList.remove("hidden");
          $("f2fYueInput").focus();
          showToast("已辨識到草稿框，檢查／修改後撳「翻譯發送」");
        } else {
          await runF2FTextTranslation(finalText, direction);
        }
      },
      onError: (msg) => {
        clearRecordingVisuals();
        showToast(msg, 3400);
      },
      onEnd: () => {
        clearRecordingVisuals();
      },
    });
  } else {
    const ok = await audioRecorder.start({
      onComplete: async ({ base64, mimeType }) => {
        clearRecordingVisuals();
        if (target === "main") {
          setTranslateLoading(true, "Gemini 聽緊錄音並即時翻譯…");
          try {
            const res = await translateAudio({
              apiKey: state.settings.apiKey,
              model: state.settings.model,
              base64Audio: base64,
              mimeType,
              direction,
              tone: state.tone,
            });
            if (res.sourceText) {
              $("sourceInput").value = res.sourceText;
              $("btnClearInput").classList.remove("hidden");
            }
            handleTranslationSuccess(res, direction);
          } catch (err) {
            showToast(err.message || "語音翻譯失敗", 4200);
          } finally {
            setTranslateLoading(false);
          }
        } else if (target === "f2f-yue" && state.f2fConfirmBeforeSend) {
          await runF2FTranscribeToDraft({ base64, mimeType });
        } else {
          await runF2FAudioTranslation({ base64, mimeType, direction });
        }
      },
      onError: (msg) => {
        clearRecordingVisuals();
        showToast(msg, 3500);
      },
    });
    if (!ok) clearRecordingVisuals();
  }
}

function setRecordingVisual(target, active, isLive) {
  if (!active) {
    clearRecordingVisuals();
    return;
  }
  if (target === "main") {
    $("btnMicMain").classList.add("recording");
    $("micMainText").textContent = "停止";
    $("recordingStatus").textContent = isLive ? "即時聆聽中…" : "錄音中… 再撳停止並翻譯";
    $("recordingStatus").classList.remove("hidden");
  } else if (target === "f2f-yue") {
    $("btnF2FMicYue").classList.add("recording");
    $("f2fMicYueText").textContent = isLive ? "⏹️ 聆聽中…" : "⏹️ 停止錄音";
  } else if (target === "f2f-jp") {
    $("btnF2FMicJp").classList.add("recording");
    $("f2fMicJpText").textContent = isLive ? "⏹️ 聞き取り中…" : "⏹️ 録音中… タップで停止";
  }
}

/* ===========================
   Tab 2: Face-to-Face Split Screen
=========================== */
async function runF2FTranscribeToDraft({ base64, mimeType }) {
  $("btnF2FSendYue").disabled = true;
  $("f2fYueInput").placeholder = "Gemini 轉寫錄音中，等一陣…";
  try {
    const res = await transcribeAudio({
      apiKey: state.settings.apiKey,
      model: state.settings.model,
      base64Audio: base64,
      mimeType,
      lang: "yue",
    });
    const text = (res?.text || "").trim();
    if (!text) {
      showToast("聽唔清楚，請靠近啲再講一次");
      return;
    }
    $("f2fYueInput").value = text;
    $("btnF2FDraftClear").classList.remove("hidden");
    $("f2fYueInput").focus();
    showToast("已轉寫到草稿框，確認冇錯再撳「翻譯發送」");
  } catch (err) {
    showToast(err.message || "語音轉寫失敗", 4200);
  } finally {
    $("btnF2FSendYue").disabled = false;
    $("f2fYueInput").placeholder = "講完會落入呢度方便修改錯字，或者直接打廣東話…";
  }
}

async function sendF2FDraft() {
  const text = $("f2fYueInput").value.trim();
  if (!text) {
    showToast("請先撳「講廣東話」或者輸入想講嘅內容");
    return;
  }
  if (!ensureApiKey()) return;

  $("btnF2FSendYue").disabled = true;
  try {
    await runF2FTextTranslation(text, "yue-to-ja");
    $("f2fYueInput").value = "";
    $("btnF2FDraftClear").classList.add("hidden");
  } finally {
    $("btnF2FSendYue").disabled = false;
  }
}

async function runF2FTextTranslation(text, direction) {
  setF2FLoading(direction);
  try {
    const res = await translateText({
      apiKey: state.settings.apiKey,
      model: state.settings.model,
      text,
      direction,
      tone: state.tone,
    });
    renderF2FResult(res, direction);
  } catch (err) {
    showToast(err.message || "對話翻譯失敗", 4200);
  }
}

async function runF2FAudioTranslation({ base64, mimeType, direction }) {
  setF2FLoading(direction);
  try {
    const res = await translateAudio({
      apiKey: state.settings.apiKey,
      model: state.settings.model,
      base64Audio: base64,
      mimeType,
      direction,
      tone: state.tone,
    });
    renderF2FResult(res, direction);
  } catch (err) {
    showToast(err.message || "錄音對話翻譯失敗", 4200);
  }
}

function setF2FLoading(direction) {
  if (direction === "yue-to-ja") {
    $("f2fJpDisplay").innerHTML = `<div class="f2f-placeholder">翻訳しています…</div>`;
    $("f2fYueDisplay").innerHTML = `<div class="f2f-placeholder">Gemini 翻譯緊…</div>`;
  } else {
    $("f2fYueDisplay").innerHTML = `<div class="f2f-placeholder">Gemini 翻譯緊對方講嘅日文…</div>`;
    $("f2fJpDisplay").innerHTML = `<div class="f2f-placeholder">翻訳しています…</div>`;
  }
}

function renderF2FResult(res, direction) {
  if (!res?.targetText) {
    showToast(res?.sourceText || "聽唔清楚，請再講一次");
    return;
  }

  if (direction === "yue-to-ja") {
    state.f2fLastYue = res.sourceText;
    state.f2fLastJp = res.targetText;

    $("f2fYueDisplay").innerHTML = `
      <div class="f2f-text-main">${escapeHtml(res.sourceText)}</div>
      ${state.settings.showGuide && res.romaji ? `<div class="f2f-text-romaji">日文讀音：${escapeHtml(res.romaji)}</div>` : ""}
    `;
    $("f2fJpDisplay").innerHTML = `
      <div class="f2f-text-main">${escapeHtml(res.targetText)}</div>
      ${state.settings.showGuide && res.hiragana ? `<div class="f2f-text-sub">${escapeHtml(res.hiragana)}</div>` : ""}
    `;
    if (state.f2fAutoSpeak) {
      speakText(res.targetText, "ja", state.settings.speechRate);
    }
  } else {
    state.f2fLastJp = res.sourceText;
    state.f2fLastYue = res.targetText;

    $("f2fJpDisplay").innerHTML = `
      <div class="f2f-text-main">${escapeHtml(res.sourceText)}</div>
      ${state.settings.showGuide && res.hiragana ? `<div class="f2f-text-sub">${escapeHtml(res.hiragana)}</div>` : ""}
    `;
    $("f2fYueDisplay").innerHTML = `
      <div class="f2f-text-main">${escapeHtml(res.targetText)}</div>
      ${res.cantoneseNote ? `<div class="f2f-text-sub">💡 ${escapeHtml(res.cantoneseNote)}</div>` : ""}
    `;
    if (state.f2fAutoSpeak) {
      speakText(res.targetText, "yue", 1.0);
    }
  }
}

/* ===========================
   Tab 3: Camera & Menu Translator
=========================== */
async function handlePhotoSelected(file) {
  if (!file) return;
  try {
    const compressed = await compressImageFile(file);
    state.currentImage = compressed;
    $("previewImage").src = compressed.dataUrl;
    $("previewImage").classList.remove("hidden");
    $("btnDeletePhotoCorner").classList.remove("hidden");
    $("uploadPlaceholder").classList.add("hidden");
    $("cameraActionBar").classList.remove("hidden");
    await analyzeCurrentPhoto();
  } catch (err) {
    showToast(err.message || "圖片處理失敗");
  }
}

function clearCurrentPhoto() {
  state.currentImage = null;
  $("cameraInput").value = "";
  $("galleryInput").value = "";
  $("previewImage").src = "";
  $("previewImage").classList.add("hidden");
  $("btnDeletePhotoCorner").classList.add("hidden");
  $("uploadPlaceholder").classList.remove("hidden");
  $("cameraActionBar").classList.add("hidden");
  $("cameraLoading").classList.add("hidden");
  $("cameraResultArea").classList.add("hidden");
  $("cameraItemsList").innerHTML = "";
  $("cameraHint").value = "";
  showToast("已刪除相片及分析結果");
}

async function analyzeCurrentPhoto() {
  if (!state.currentImage) {
    showToast("請先影相或者喺相簿揀一張相");
    return;
  }
  if (!ensureApiKey()) return;

  $("cameraLoadingMsg").textContent = "Gemini 睇緊張相，幫你逐樣解讀…";
  $("cameraLoading").classList.remove("hidden");
  $("cameraResultArea").classList.add("hidden");

  try {
    const res = await translateImage({
      apiKey: state.settings.apiKey,
      model: state.settings.model,
      base64Image: state.currentImage.base64,
      mimeType: state.currentImage.mimeType,
      mode: state.camMode,
      hint: $("cameraHint").value.trim(),
    });
    renderCameraResult(res);
  } catch (err) {
    showToast(err.message || "圖片分析失敗", 4500);
  } finally {
    $("cameraLoading").classList.add("hidden");
  }
}

function renderCameraResult(res) {
  $("cameraSummaryTitle").textContent =
    state.camMode === "menu" ? "🍜 餐牌重點解讀" : "🏷️ 圖片翻譯摘要";
  $("cameraSummaryText").textContent = res.summary || "已完成解讀：";

  const items = Array.isArray(res.items) ? res.items : [];
  const list = $("cameraItemsList");

  if (!items.length) {
    list.innerHTML = `<p class="empty-hint">圖中未辨識到清楚嘅日文項目，可以影近啲或者補光再試。</p>`;
  } else {
    list.innerHTML = items
      .map(
        (item, idx) => `
      <div class="menu-item-card">
        <div class="menu-item-top">
          <div class="menu-yue">${escapeHtml(item.cantonese || item.japanese)}</div>
          ${item.price ? `<span class="menu-price">${escapeHtml(item.price)}</span>` : ""}
        </div>
        <div class="menu-jp">
          ${escapeHtml(item.japanese || "")}
          ${state.settings.showGuide && item.hiragana ? `<span>（${escapeHtml(item.hiragana)}）</span>` : ""}
        </div>
        ${item.description ? `<div class="menu-desc">${escapeHtml(item.description)}</div>` : ""}
        ${
          Array.isArray(item.warnings) && item.warnings.length
            ? `<div class="menu-tags">${item.warnings.map((w) => `<span class="warn-tag">⚠️ ${escapeHtml(w)}</span>`).join("")}</div>`
            : ""
        }
        ${
          item.orderJapanese
            ? `<div class="menu-order-box">
                <div>
                  <div class="menu-order-text"><strong>點餐講法：</strong>${escapeHtml(item.orderJapanese)}</div>
                  ${state.settings.showGuide && item.orderRomaji ? `<div class="menu-order-romaji">${escapeHtml(item.orderRomaji)}</div>` : ""}
                </div>
                <div class="result-actions">
                  <button type="button" class="icon-mini" data-cam-speak="${idx}" title="朗讀點餐句">🔊</button>
                  <button type="button" class="icon-mini" data-cam-big="${idx}" title="放大畀店員睇">⛶</button>
                </div>
              </div>`
            : ""
        }
      </div>`
      )
      .join("");

    list.querySelectorAll("[data-cam-speak]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = items[Number(btn.dataset.camSpeak)];
        if (item?.orderJapanese) speakText(item.orderJapanese, "ja", state.settings.speechRate);
      });
    });

    list.querySelectorAll("[data-cam-big]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = items[Number(btn.dataset.camBig)];
        if (item?.orderJapanese) {
          openBigCard({
            source: item.cantonese,
            target: item.orderJapanese,
            hiragana: item.hiragana || "",
            romaji: item.orderRomaji || "",
          });
        }
      });
    });
  }

  $("cameraResultArea").classList.remove("hidden");
}

/* ===========================
   Tab 4: Offline Travel Phrasebook
=========================== */
function renderPhraseCategories() {
  const container = $("phraseCategories");
  const allCats = [
    { id: "all", label: "全部" },
    { id: "fav", label: `⭐ 收藏 (${state.favorites.size})` },
    ...PHRASE_CATEGORIES,
  ];

  container.innerHTML = allCats
    .map(
      (c) =>
        `<button type="button" class="cat-btn ${state.activePhraseCat === c.id ? "active" : ""}" data-cat="${c.id}">${escapeHtml(c.label)}</button>`
    )
    .join("");

  container.querySelectorAll(".cat-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activePhraseCat = btn.dataset.cat;
      renderPhraseCategories();
      renderPhrases();
    });
  });
}

function renderPhrases() {
  const q = state.phraseQuery.trim().toLowerCase();
  const filtered = TRAVEL_PHRASES.filter((p) => {
    if (state.activePhraseCat === "fav" && !state.favorites.has(p.id)) return false;
    if (state.activePhraseCat !== "all" && state.activePhraseCat !== "fav" && p.cat !== state.activePhraseCat) {
      return false;
    }
    if (!q) return true;
    return (
      p.yue.toLowerCase().includes(q) ||
      p.ja.toLowerCase().includes(q) ||
      p.hira.toLowerCase().includes(q) ||
      p.romaji.toLowerCase().includes(q)
    );
  });

  const list = $("phraseList");
  if (!filtered.length) {
    list.innerHTML = `<p class="empty-hint">搵唔到相關短句，可以試下其他關鍵字，或者去「即時翻譯」問 Gemini！</p>`;
    return;
  }

  list.innerHTML = filtered
    .map((p) => {
      const isFav = state.favorites.has(p.id);
      return `
      <div class="phrase-card">
        <div class="phrase-top">
          <div class="phrase-yue">${escapeHtml(p.yue)}</div>
          <button type="button" class="star-btn" data-fav="${p.id}" aria-label="收藏">${isFav ? "⭐" : "☆"}</button>
        </div>
        <div class="phrase-jp">${escapeHtml(p.ja)}</div>
        ${state.settings.showGuide ? `<div class="phrase-hira">${escapeHtml(p.hira)}</div>` : ""}
        ${state.settings.showGuide ? `<div class="phrase-romaji">${escapeHtml(p.romaji)}</div>` : ""}
        <div class="phrase-actions">
          <button type="button" class="phrase-btn" data-p-speak="${p.id}">🔊 朗讀</button>
          <button type="button" class="phrase-btn" data-p-slow="${p.id}">🐢 慢速</button>
          <button type="button" class="phrase-btn" data-p-big="${p.id}">⛶ 大字展示</button>
        </div>
      </div>`;
    })
    .join("");

  list.querySelectorAll("[data-fav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.fav;
      if (state.favorites.has(id)) state.favorites.delete(id);
      else state.favorites.add(id);
      saveFavorites();
      renderPhraseCategories();
      renderPhrases();
    });
  });

  list.querySelectorAll("[data-p-speak]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = TRAVEL_PHRASES.find((x) => x.id === btn.dataset.pSpeak);
      if (p) speakText(p.ja, "ja", state.settings.speechRate);
    });
  });

  list.querySelectorAll("[data-p-slow]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = TRAVEL_PHRASES.find((x) => x.id === btn.dataset.pSlow);
      if (p) speakText(p.ja, "ja", 0.72);
    });
  });

  list.querySelectorAll("[data-p-big]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = TRAVEL_PHRASES.find((x) => x.id === btn.dataset.pBig);
      if (p) {
        openBigCard({
          source: p.yue,
          target: p.ja,
          hiragana: p.hira,
          romaji: p.romaji,
        });
      }
    });
  });
}

/* ===========================
   Big Card & Settings Modals
=========================== */
function openBigCard({ source, target, hiragana, romaji }) {
  state.bigCardPayload = { source, target, hiragana, romaji };
  $("bigCardSource").textContent = source || "";
  $("bigCardTarget").textContent = target || "";
  $("bigCardHira").textContent = state.settings.showGuide ? hiragana || "" : "";
  $("bigCardRomaji").textContent = state.settings.showGuide ? romaji || "" : "";
  $("bigCardModal").classList.remove("hidden");
}

function closeBigCard() {
  $("bigCardModal").classList.add("hidden");
}

function populateModels(modelsList, selectedModel) {
  const select = $("selectModel");
  const list = modelsList || PRESET_GEMINI_MODELS;
  select.innerHTML =
    list
      .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label || m.id)}</option>`)
      .join("") + `<option value="custom">自訂模型名稱…</option>`;

  const targetModel = selectedModel || DEFAULT_GEMINI_MODEL;
  const exists = [...select.options].some((o) => o.value === targetModel);
  if (exists) {
    select.value = targetModel;
    $("inputCustomModel").classList.add("hidden");
  } else {
    select.value = "custom";
    $("inputCustomModel").value = targetModel;
    $("inputCustomModel").classList.remove("hidden");
  }
}

function openSettingsModal() {
  $("inputApiKey").value = state.settings.apiKey || "";
  $("inputApiKey").type = "password";
  $("btnToggleKey").textContent = "顯示";

  populateModels(PRESET_GEMINI_MODELS, state.settings.model);

  $("selectSpeechRate").value = String(state.settings.speechRate || 0.95);
  $("chkDarkMode").checked = Boolean(state.settings.darkMode);
  $("chkShowGuide").checked = Boolean(state.settings.showGuide);
  $("chkAutoSpeak").checked = Boolean(state.settings.autoSpeak);
  $("modelTestStatus").classList.add("hidden");
  $("settingsModal").classList.remove("hidden");
}

function closeSettingsModal() {
  $("settingsModal").classList.add("hidden");
}

function ensureApiKey() {
  if (state.settings.apiKey?.trim()) return true;
  showToast("請先填入 Google Gemini API Key");
  openSettingsModal();
  return false;
}

async function handleFetchModels() {
  const key = $("inputApiKey").value.trim();
  const statusEl = $("modelTestStatus");
  if (!key) {
    statusEl.textContent = "請先貼上 Gemini API Key";
    statusEl.className = "test-status err";
    statusEl.classList.remove("hidden");
    return;
  }

  statusEl.textContent = "連線驗證中，正載入可用模型…";
  statusEl.className = "test-status";
  statusEl.classList.remove("hidden");

  try {
    const models = await fetchAvailableModels(key);
    if (!models.length) throw new Error("此 Key 未搵到支援 generateContent 嘅 Gemini 模型");

    populateModels(models, models[0].id);

    statusEl.textContent = `✅ 連線成功！已載入 ${models.length} 個可用模型，已自動揀選 ${models[0].id}`;
    statusEl.className = "test-status ok";
  } catch (err) {
    statusEl.textContent = `❌ ${err.message}`;
    statusEl.className = "test-status err";
  }
}

/* ===========================
   Event Listeners & Init
=========================== */
function bindEvents() {
  // Bottom Nav
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Topbar & Banner
  $("btnToggleTheme").addEventListener("click", () => {
    state.settings.darkMode = !state.settings.darkMode;
    saveSettings();
    applyTheme();
    showToast(state.settings.darkMode ? "已切換深色模式 🌙" : "已切換淺色模式 ☀️");
  });
  $("btnOpenSettings").addEventListener("click", openSettingsModal);
  $("btnBannerSetup").addEventListener("click", openSettingsModal);
  $("btnShowGuide").addEventListener("click", () => {
    state.settings.showGuide = !state.settings.showGuide;
    saveSettings();
    syncHeaderAndBanner();
    if (state.lastResult) renderMainResult(state.lastResult);
    renderHistory();
    renderPhrases();
    showToast(state.settings.showGuide ? "已顯示平假名與羅馬音" : "已隱藏讀音標註");
  });

  // Direction & Tone
  $("btnDirYueJa").addEventListener("click", () => {
    state.direction = "yue-to-ja";
    syncDirectionUI();
  });
  $("btnDirJaYue").addEventListener("click", () => {
    state.direction = "ja-to-yue";
    syncDirectionUI();
  });
  $("btnSwapDir").addEventListener("click", () => {
    state.direction = state.direction === "yue-to-ja" ? "ja-to-yue" : "yue-to-ja";
    syncDirectionUI();
  });

  document.querySelectorAll("[data-tone]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tone = btn.dataset.tone;
      document.querySelectorAll("[data-tone]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  // Voice Engine Toggle
  const toggleEngine = () => {
    if (state.settings.voiceEngine === "gemini") {
      if (!isLiveSpeechSupported()) {
        showToast("呢個瀏覽器唔支援即時語音 API，維持使用高精準 Gemini 錄音");
        return;
      }
      state.settings.voiceEngine = "live";
      showToast("已切換：瀏覽器即時語音辨識（講完即譯）");
    } else {
      state.settings.voiceEngine = "gemini";
      showToast("已切換：Gemini 原生錄音直譯（廣東話口語最準）");
    }
    saveSettings();
    syncVoiceEngineLabels();
  };
  $("btnVoiceEngine").addEventListener("click", toggleEngine);
  $("btnF2FEngine").addEventListener("click", toggleEngine);

  // Input & Translate
  $("sourceInput").addEventListener("input", () => {
    $("btnClearInput").classList.toggle("hidden", !$("sourceInput").value.trim());
  });
  $("sourceInput").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      runTextTranslation();
    }
  });
  $("btnClearInput").addEventListener("click", () => {
    $("sourceInput").value = "";
    $("btnClearInput").classList.add("hidden");
    $("sourceInput").focus();
  });
  $("btnTranslate").addEventListener("click", runTextTranslation);
  $("btnMicMain").addEventListener("click", () => toggleVoiceCapture("main"));

  // Result actions
  $("btnSpeakResult").addEventListener("click", () => {
    if (!state.lastResult) return;
    const lang = state.lastResult.direction === "yue-to-ja" ? "ja" : "yue";
    speakText(state.lastResult.targetText, lang, state.settings.speechRate);
  });
  $("btnSpeakSlow").addEventListener("click", () => {
    if (!state.lastResult) return;
    const lang = state.lastResult.direction === "yue-to-ja" ? "ja" : "yue";
    speakText(state.lastResult.targetText, lang, 0.72);
  });
  $("btnShowBig").addEventListener("click", () => {
    if (!state.lastResult) return;
    openBigCard({
      source: state.lastResult.sourceText,
      target: state.lastResult.targetText,
      hiragana: state.lastResult.hiragana,
      romaji: state.lastResult.romaji,
    });
  });
  $("btnCopyResult").addEventListener("click", async () => {
    if (!state.lastResult) return;
    try {
      await navigator.clipboard.writeText(state.lastResult.targetText);
      showToast("已複製譯文！");
    } catch {
      showToast("無法自動複製，請長按文字複製");
    }
  });
  $("btnClearHistory").addEventListener("click", () => {
    state.history = [];
    saveHistory();
    renderHistory();
    showToast("已清空翻譯記錄");
  });

  // Tab 2: Face-to-Face
  $("btnF2FMicYue").addEventListener("click", () => toggleVoiceCapture("f2f-yue"));
  $("btnF2FSendYue").addEventListener("click", sendF2FDraft);
  $("f2fYueInput").addEventListener("input", () => {
    $("btnF2FDraftClear").classList.toggle("hidden", !$("f2fYueInput").value.trim());
  });
  $("f2fYueInput").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      sendF2FDraft();
    }
  });
  $("btnF2FDraftClear").addEventListener("click", () => {
    $("f2fYueInput").value = "";
    $("btnF2FDraftClear").classList.add("hidden");
    $("f2fYueInput").focus();
  });
  $("btnF2FConfirm").addEventListener("click", () => {
    state.f2fConfirmBeforeSend = !state.f2fConfirmBeforeSend;
    $("btnF2FConfirm").classList.toggle("active", state.f2fConfirmBeforeSend);
    $("btnF2FConfirm").textContent = state.f2fConfirmBeforeSend ? "✋ 確認再發：開" : "⚡ 講完即譯";
    showToast(
      state.f2fConfirmBeforeSend
        ? "講完會先放落草稿框畀你修改，再撳「翻譯發送」"
        : "已切換為講完即時翻譯發送"
    );
  });
  $("btnF2FMicJp").addEventListener("click", () => toggleVoiceCapture("f2f-jp"));
  $("btnToggleRotate").addEventListener("click", () => {
    state.f2fRotated = !state.f2fRotated;
    $("f2fTop").classList.toggle("rotated", state.f2fRotated);
  });
  $("btnF2FAutoSpeak").addEventListener("click", () => {
    state.f2fAutoSpeak = !state.f2fAutoSpeak;
    $("btnF2FAutoSpeak").textContent = state.f2fAutoSpeak ? "🔊 自動朗讀：開" : "🔇 自動朗讀：關";
  });
  $("btnF2FClear").addEventListener("click", () => {
    state.f2fLastJp = "";
    state.f2fLastYue = "";
    $("f2fYueInput").value = "";
    $("btnF2FDraftClear").classList.add("hidden");
    $("f2fJpDisplay").innerHTML = `<div class="f2f-placeholder">下のボタンを押して、日本語で話してください</div>`;
    $("f2fYueDisplay").innerHTML = `<div class="f2f-placeholder">講完廣東話會先顯示喺下面草稿框畀你檢查修改，再撳「翻譯發送」</div>`;
  });
  $("btnSpeakF2FJp").addEventListener("click", () => {
    if (state.f2fLastJp) speakText(state.f2fLastJp, "ja", state.settings.speechRate);
  });
  $("btnSpeakF2FYue").addEventListener("click", () => {
    if (state.f2fLastYue) speakText(state.f2fLastYue, "yue", 1.0);
  });

  // Tab 3: Camera / Menu
  document.querySelectorAll("[data-cam-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.camMode = btn.dataset.camMode;
      document.querySelectorAll("[data-cam-mode]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  $("btnTakePhoto").addEventListener("click", () => $("cameraInput").click());
  $("btnPickGallery").addEventListener("click", () => $("galleryInput").click());
  $("cameraInput").addEventListener("change", (e) => handlePhotoSelected(e.target.files?.[0]));
  $("galleryInput").addEventListener("change", (e) => handlePhotoSelected(e.target.files?.[0]));
  $("btnAnalyzePhoto").addEventListener("click", analyzeCurrentPhoto);
  $("btnDeletePhoto").addEventListener("click", clearCurrentPhoto);
  $("btnDeletePhotoCorner").addEventListener("click", clearCurrentPhoto);

  // Tab 4: Phrasebook
  $("phraseSearch").addEventListener("input", (e) => {
    state.phraseQuery = e.target.value;
    renderPhrases();
  });

  // Big Card Modal
  $("btnCloseBig").addEventListener("click", closeBigCard);
  $("bigCardModal").addEventListener("click", (e) => {
    if (e.target === $("bigCardModal")) closeBigCard();
  });
  $("btnBigSpeak").addEventListener("click", () => {
    if (state.bigCardPayload?.target) {
      speakText(state.bigCardPayload.target, "ja", state.settings.speechRate);
    }
  });
  $("btnBigSpeakSlow").addEventListener("click", () => {
    if (state.bigCardPayload?.target) {
      speakText(state.bigCardPayload.target, "ja", 0.7);
    }
  });

  // Settings Modal
  $("btnCloseSettings").addEventListener("click", closeSettingsModal);
  $("btnCancelSettings").addEventListener("click", closeSettingsModal);
  $("settingsModal").addEventListener("click", (e) => {
    if (e.target === $("settingsModal")) closeSettingsModal();
  });
  $("btnToggleKey").addEventListener("click", () => {
    const input = $("inputApiKey");
    const isPwd = input.type === "password";
    input.type = isPwd ? "text" : "password";
    $("btnToggleKey").textContent = isPwd ? "隱藏" : "顯示";
  });
  $("selectModel").addEventListener("change", () => {
    $("inputCustomModel").classList.toggle("hidden", $("selectModel").value !== "custom");
  });
  $("btnFetchModels").addEventListener("click", handleFetchModels);
  $("btnSaveSettings").addEventListener("click", () => {
    const key = $("inputApiKey").value.trim();
    const selModel = $("selectModel").value;
    const model = selModel === "custom" ? $("inputCustomModel").value.trim() || DEFAULT_GEMINI_MODEL : selModel;

    state.settings.apiKey = key;
    state.settings.model = model;
    state.settings.speechRate = Number($("selectSpeechRate").value) || 0.95;
    state.settings.darkMode = $("chkDarkMode").checked;
    state.settings.showGuide = $("chkShowGuide").checked;
    state.settings.autoSpeak = $("chkAutoSpeak").checked;
    saveSettings();

    syncHeaderAndBanner();
    if (state.lastResult) renderMainResult(state.lastResult);
    renderPhrases();
    closeSettingsModal();
    showToast("Gemini 設定已儲存！");
  });
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // ignore
      });
    });
  }
}

function init() {
  syncHeaderAndBanner();
  syncDirectionUI();
  renderHistory();
  renderPhraseCategories();
  renderPhrases();
  bindEvents();
  registerServiceWorker();
}

init();
