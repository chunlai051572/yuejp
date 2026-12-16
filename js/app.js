import {
  PROVIDERS,
  providerSupportsAudio,
  translateText,
  translateAudio,
  translateImage,
  testAndFetchModels,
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
  provider: "openrouter", // "openrouter" | "gemini" | "dashscope"
  apiKeys: {
    gemini: "",
    openrouter: "",
    dashscope: "",
  },
  models: {
    gemini: PROVIDERS.gemini.defaultModel,
    openrouter: PROVIDERS.openrouter.defaultModel,
    dashscope: PROVIDERS.dashscope.defaultModel,
  },
  dashscopeRegion: "intl", // "intl" | "cn"
  dashscopeVisionModel: PROVIDERS.dashscope.defaultVisionModel,
  speechRate: 0.95,
  showGuide: true,
  autoSpeak: false,
  voiceEngine: "gemini", // "gemini" (native audio, Gemini only) | "live" (Web Speech API)
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return structuredClone(DEFAULT_SETTINGS);
    }

    // Migrate legacy single-provider settings seamlessly
    const merged = {
      ...structuredClone(DEFAULT_SETTINGS),
      ...parsed,
      apiKeys: {
        ...DEFAULT_SETTINGS.apiKeys,
        ...(parsed.apiKeys || {}),
      },
      models: {
        ...DEFAULT_SETTINGS.models,
        ...(parsed.models || {}),
      },
    };

    if (parsed.apiKey && !merged.apiKeys.gemini) {
      merged.apiKeys.gemini = parsed.apiKey;
      // Keep user on gemini if they already configured a legacy Gemini key and never picked another provider
      if (!parsed.provider) merged.provider = "gemini";
    }
    if (parsed.model && !parsed.models?.gemini) {
      merged.models.gemini = parsed.model === "gemini-2.5-flash" ? PROVIDERS.gemini.defaultModel : parsed.model;
    }

    if (!PROVIDERS[merged.provider]) merged.provider = "openrouter";
    return merged;
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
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
  f2fLastJp: "",
  f2fLastYue: "",
  camMode: "menu",
  currentImage: null, // { base64, dataUrl, mimeType }
  activePhraseCat: "all",
  phraseQuery: "",
  activeRecorderTarget: null, // "main" | "f2f-yue" | "f2f-jp" | null
  bigCardPayload: null,
  // Temporary draft inside settings modal so switching provider doesn't lose unsaved edits
  modalDraftKeys: {},
  modalDraftModels: {},
};

const liveSpeech = new LiveSpeechController();
const audioRecorder = new AudioRecorderController();

const $ = (id) => document.getElementById(id);

function getActiveProvider() {
  return state.settings.provider || "openrouter";
}

function getActiveApiKey(provider = getActiveProvider()) {
  return (state.settings.apiKeys?.[provider] || "").trim();
}

function getActiveModel(provider = getActiveProvider()) {
  return (state.settings.models?.[provider] || PROVIDERS[provider]?.defaultModel || "").trim();
}

function getEffectiveVoiceEngine() {
  if (!providerSupportsAudio(getActiveProvider())) {
    return "live";
  }
  return state.settings.voiceEngine === "live" ? "live" : "gemini";
}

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
function syncHeaderAndBanner() {
  const provider = getActiveProvider();
  const provMeta = PROVIDERS[provider];
  const hasKey = Boolean(getActiveApiKey(provider));
  const model = getActiveModel(provider);
  const badge = $("statusBadge");
  const banner = $("apiBanner");

  if (hasKey) {
    const shortModel = model.includes("/") ? model.split("/").pop() : model;
    badge.textContent = `${provMeta.shortName} · ${shortModel}`;
    badge.classList.add("ready");
    banner.classList.add("hidden");
  } else {
    badge.textContent = `未設 ${provMeta.shortName} Key`;
    badge.classList.remove("ready");
    banner.classList.remove("hidden");
  }

  $("btnShowGuide").classList.toggle("active-pill", state.settings.showGuide);
  $("guideBadgeText").textContent = state.settings.showGuide ? "あ/abc 開" : "あ/abc 關";

  syncVoiceEngineLabels();
}

function syncVoiceEngineLabels() {
  const effective = getEffectiveVoiceEngine();
  const isLive = effective === "live";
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
    : "日本語（輸入或語音譯成廣東話）";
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

  const provider = getActiveProvider();
  setTranslateLoading(true, `${PROVIDERS[provider].shortName} 翻譯緊，等一陣…`);
  try {
    const result = await translateText({
      provider,
      apiKey: getActiveApiKey(provider),
      model: getActiveModel(provider),
      dashscopeRegion: state.settings.dashscopeRegion,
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
  $("f2fMicYueText").textContent = "🎤 撳掣講廣東話";
  $("btnF2FMicJp").classList.remove("recording");
  $("f2fMicJpText").textContent = "🎤 日本語で話す";
}

async function toggleVoiceCapture(target) {
  if (state.activeRecorderTarget) {
    stopAnyRecording();
    return;
  }

  if (!ensureApiKey()) return;

  const provider = getActiveProvider();
  const isJa =
    target === "f2f-jp" || (target === "main" && state.direction === "ja-to-yue");
  const direction = isJa ? "ja-to-yue" : "yue-to-ja";
  const wantLive = getEffectiveVoiceEngine() === "live";

  if (wantLive && !isLiveSpeechSupported()) {
    showToast(
      providerSupportsAudio(provider)
        ? "此瀏覽器唔支援即時語音，已自動改用 Gemini 原生錄音"
        : "此瀏覽器唔支援網頁即時語音，請改用鍵盤輸入（或轉用 Google Gemini 錄音）",
      3800
    );
    if (!providerSupportsAudio(provider)) return;
  }

  const useLive = wantLive && isLiveSpeechSupported();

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
          $("f2fYueDisplay").innerHTML = `<div class="f2f-text-sub">聽緊你講：${escapeHtml(text)}</div>`;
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
              provider,
              apiKey: getActiveApiKey(provider),
              model: getActiveModel(provider),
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
    $("f2fMicYueText").textContent = isLive ? "⏹️ 聆聽中… 講完自動譯" : "⏹️ 錄音中… 再撳停止";
  } else if (target === "f2f-jp") {
    $("btnF2FMicJp").classList.add("recording");
    $("f2fMicJpText").textContent = isLive ? "⏹️ 聞き取り中…" : "⏹️ 録音中… タップで停止";
  }
}

/* ===========================
   Tab 2: Face-to-Face Split Screen
=========================== */
async function runF2FTextTranslation(text, direction) {
  const provider = getActiveProvider();
  setF2FLoading(direction);
  try {
    const res = await translateText({
      provider,
      apiKey: getActiveApiKey(provider),
      model: getActiveModel(provider),
      dashscopeRegion: state.settings.dashscopeRegion,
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
  const provider = getActiveProvider();
  setF2FLoading(direction);
  try {
    const res = await translateAudio({
      provider,
      apiKey: getActiveApiKey(provider),
      model: getActiveModel(provider),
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
  const name = PROVIDERS[getActiveProvider()].shortName;
  if (direction === "yue-to-ja") {
    $("f2fJpDisplay").innerHTML = `<div class="f2f-placeholder">翻訳しています…</div>`;
    $("f2fYueDisplay").innerHTML = `<div class="f2f-placeholder">${escapeHtml(name)} 翻譯緊…</div>`;
  } else {
    $("f2fYueDisplay").innerHTML = `<div class="f2f-placeholder">${escapeHtml(name)} 翻譯緊對方講嘅日文…</div>`;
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
    $("uploadPlaceholder").classList.add("hidden");
    $("btnAnalyzePhoto").classList.remove("hidden");
    await analyzeCurrentPhoto();
  } catch (err) {
    showToast(err.message || "圖片處理失敗");
  }
}

async function analyzeCurrentPhoto() {
  if (!state.currentImage) {
    showToast("請先影相或者喺相簿揀一張相");
    return;
  }
  if (!ensureApiKey()) return;

  const provider = getActiveProvider();
  const visionModel =
    provider === "dashscope" ? state.settings.dashscopeVisionModel : "";

  $("cameraLoadingMsg").textContent =
    provider === "dashscope"
      ? `阿里雲百煉 (${visionModel}) 睇緊張相，幫你逐樣解讀…`
      : `${PROVIDERS[provider].shortName} 睇緊張相，幫你逐樣解讀…`;
  $("cameraLoading").classList.remove("hidden");
  $("cameraResultArea").classList.add("hidden");

  try {
    const res = await translateImage({
      provider,
      apiKey: getActiveApiKey(provider),
      model: getActiveModel(provider),
      visionModel,
      dashscopeRegion: state.settings.dashscopeRegion,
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
    list.innerHTML = `<p class="empty-hint">搵唔到相關短句，可以試下其他關鍵字，或者去「即時翻譯」問 AI！</p>`;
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

let currentModalProvider = "openrouter";

function populateModelSelect(provider, modelsList, selectedModel) {
  const select = $("selectModel");
  const list = modelsList || PROVIDERS[provider].presetModels;
  select.innerHTML =
    list
      .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label || m.id)}</option>`)
      .join("") + `<option value="custom">自訂模型名稱…</option>`;

  const targetModel = selectedModel || PROVIDERS[provider].defaultModel;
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

function renderProviderFieldsInModal(provider) {
  currentModalProvider = provider;
  const meta = PROVIDERS[provider];

  $("providerTip").textContent = `💡 ${meta.badgeHint}`;
  $("labelApiKey").textContent = `${meta.shortName} API Key`;
  $("inputApiKey").placeholder = meta.keyPlaceholder;
  $("inputApiKey").value = state.modalDraftKeys[provider] ?? "";
  $("inputApiKey").type = "password";
  $("btnToggleKey").textContent = "顯示";

  const helpLink = $("linkKeyHelp");
  helpLink.href = meta.keyHelpUrl;
  helpLink.textContent = meta.keyHelpText;

  const isDashscope = provider === "dashscope";
  $("dashscopeRegionGroup").classList.toggle("hidden", !isDashscope);
  $("visionModelGroup").classList.toggle("hidden", !isDashscope);
  $("labelSelectModel").textContent = isDashscope ? "文字翻譯模型" : `${meta.shortName} 模型`;

  populateModelSelect(provider, meta.presetModels, state.modalDraftModels[provider]);
  $("modelTestStatus").classList.add("hidden");
}

function syncModalDraftForCurrentProvider() {
  state.modalDraftKeys[currentModalProvider] = $("inputApiKey").value.trim();
  const sel = $("selectModel").value;
  state.modalDraftModels[currentModalProvider] =
    sel === "custom" ? $("inputCustomModel").value.trim() : sel;
}

function openSettingsModal() {
  state.modalDraftKeys = { ...state.settings.apiKeys };
  state.modalDraftModels = { ...state.settings.models };

  const provider = getActiveProvider();
  $("selectProvider").value = provider;
  $("selectDashscopeRegion").value = state.settings.dashscopeRegion || "intl";
  $("selectVisionModel").value = state.settings.dashscopeVisionModel || PROVIDERS.dashscope.defaultVisionModel;
  $("selectSpeechRate").value = String(state.settings.speechRate || 0.95);
  $("chkShowGuide").checked = Boolean(state.settings.showGuide);
  $("chkAutoSpeak").checked = Boolean(state.settings.autoSpeak);

  renderProviderFieldsInModal(provider);
  $("settingsModal").classList.remove("hidden");
}

function closeSettingsModal() {
  $("settingsModal").classList.add("hidden");
}

function ensureApiKey() {
  if (getActiveApiKey()) return true;
  showToast(`請先填入 ${PROVIDERS[getActiveProvider()].shortName} API Key`);
  openSettingsModal();
  return false;
}

async function handleFetchModels() {
  syncModalDraftForCurrentProvider();
  const provider = $("selectProvider").value;
  const key = $("inputApiKey").value.trim();
  const region = $("selectDashscopeRegion").value;
  const statusEl = $("modelTestStatus");

  if (!key) {
    statusEl.textContent = `請先貼上 ${PROVIDERS[provider].shortName} API Key`;
    statusEl.className = "test-status err";
    statusEl.classList.remove("hidden");
    return;
  }

  statusEl.textContent = "連線驗證中，正載入可用模型…";
  statusEl.className = "test-status";
  statusEl.classList.remove("hidden");

  try {
    const { models, note } = await testAndFetchModels({
      provider,
      apiKey: key,
      dashscopeRegion: region,
    });
    if (!models.length) throw new Error("未搵到可用模型");

    populateModelSelect(provider, models, models[0].id);
    state.modalDraftModels[provider] = models[0].id;

    statusEl.textContent = `✅ ${note}（已自動揀選 ${models[0].id}）`;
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
    const provider = getActiveProvider();
    if (!providerSupportsAudio(provider)) {
      showToast(`${PROVIDERS[provider].shortName} 使用瀏覽器即時語音辨識；如需原生錄音直譯請切換至 Google Gemini`, 3400);
      return;
    }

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
    $("f2fJpDisplay").innerHTML = `<div class="f2f-placeholder">下のボタンを押して、日本語で話してください</div>`;
    $("f2fYueDisplay").innerHTML = `<div class="f2f-placeholder">撳下面個掣講廣東話，系統會即時譯成日文並讀畀對方聽</div>`;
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
  $("selectProvider").addEventListener("change", () => {
    syncModalDraftForCurrentProvider();
    renderProviderFieldsInModal($("selectProvider").value);
  });
  $("selectDashscopeRegion").addEventListener("change", () => {
    const isCn = $("selectDashscopeRegion").value === "cn";
    const helpLink = $("linkKeyHelp");
    helpLink.href = isCn
      ? "https://bailian.console.aliyun.com/"
      : "https://modelstudio.console.alibabacloud.com/";
    helpLink.textContent = isCn
      ? "前往阿里雲百煉（中國大陸版）建立 Key ↗"
      : "前往阿里雲百煉（國際版）建立 Key ↗";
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
    syncModalDraftForCurrentProvider();
    const provider = $("selectProvider").value;

    state.settings.provider = provider;
    state.settings.apiKeys = { ...state.modalDraftKeys };
    state.settings.models = {
      gemini: state.modalDraftModels.gemini || PROVIDERS.gemini.defaultModel,
      openrouter: state.modalDraftModels.openrouter || PROVIDERS.openrouter.defaultModel,
      dashscope: state.modalDraftModels.dashscope || PROVIDERS.dashscope.defaultModel,
    };
    state.settings.dashscopeRegion = $("selectDashscopeRegion").value || "intl";
    state.settings.dashscopeVisionModel =
      $("selectVisionModel").value || PROVIDERS.dashscope.defaultVisionModel;
    state.settings.speechRate = Number($("selectSpeechRate").value) || 0.95;
    state.settings.showGuide = $("chkShowGuide").checked;
    state.settings.autoSpeak = $("chkAutoSpeak").checked;
    saveSettings();

    syncHeaderAndBanner();
    if (state.lastResult) renderMainResult(state.lastResult);
    renderPhrases();
    closeSettingsModal();
    showToast(`已切換至 ${PROVIDERS[provider].shortName} 並儲存設定！`);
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
