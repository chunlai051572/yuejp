/**
 * Multi-Provider AI Client for Authentic Hong Kong Cantonese <-> Japanese Travel Translation
 * Supported Providers:
 *   1. gemini     - Google Gemini API (Text + Native Audio + Vision)
 *   2. openrouter - OpenRouter API (CORS-friendly, HK+JP, Text + Vision)
 *   3. dashscope  - Alibaba Cloud Model Studio / 阿里雲百煉 (Intl & CN, Text qwen-plus + Vision qwen-vl-plus)
 */

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
const DASHSCOPE_BASES = {
  intl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  cn: "https://dashscope.aliyuncs.com/compatible-mode/v1",
};

export const PROVIDERS = {
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    shortName: "Gemini",
    badgeHint: "日本本地 IP 免費直用・支援錄音＋餐牌",
    supportsAudio: true,
    supportsVision: true,
    keyPlaceholder: "AIza...",
    keyHelpUrl: "https://aistudio.google.com/apikey",
    keyHelpText: "前往 Google AI Studio 免費申請 Key ↗",
    defaultModel: "gemini-3.5-flash-lite",
    presetModels: [
      { id: "gemini-3.5-flash-lite", label: "gemini-3.5-flash-lite（推薦・超快免費額度高）" },
      { id: "gemini-3.8-flash", label: "gemini-3.8-flash（最新多模態）" },
      { id: "gemini-3-flash-preview", label: "gemini-3-flash-preview（新一代快速）" },
    ],
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter（推薦・香港/日本通用）",
    shortName: "OpenRouter",
    badgeHint: "香港＋日本＋GitHub Pages 零障礙直連",
    supportsAudio: false,
    supportsVision: true,
    keyPlaceholder: "sk-or-v1-...",
    keyHelpUrl: "https://openrouter.ai/keys",
    keyHelpText: "前往 OpenRouter 建立 API Key ↗",
    defaultModel: "openrouter/free",
    presetModels: [
      { id: "openrouter/free", label: "openrouter/free（免費自動路由・免信用卡）" },
      { id: "qwen/qwen2.5-vl-72b-instruct", label: "qwen/qwen2.5-vl-72b-instruct（千問視覺・文字+餐牌）" },
      { id: "qwen/qwen3-vl-8b-instruct", label: "qwen/qwen3-vl-8b-instruct（千問輕量視覺・超平）" },
      { id: "google/gemini-3.5-flash", label: "google/gemini-3.5-flash（經 OpenRouter 存取 Gemini）" },
      { id: "qwen/qwen-plus", label: "qwen/qwen-plus（千問文字）" },
    ],
  },
  dashscope: {
    id: "dashscope",
    name: "阿里雲百煉（通義千問 Qwen）",
    shortName: "阿里雲百煉",
    badgeHint: "文字自動用 qwen-plus・影餐牌自動轉 qwen-vl-plus",
    supportsAudio: false,
    supportsVision: true,
    keyPlaceholder: "sk-...",
    keyHelpUrl: "https://modelstudio.console.alibabacloud.com/",
    keyHelpText: "前往阿里雲百煉（國際版）建立 Key ↗",
    defaultModel: "qwen-plus",
    defaultVisionModel: "qwen-vl-plus",
    presetModels: [
      { id: "qwen-plus", label: "qwen-plus（推薦・廣東話/日文極準）" },
      { id: "qwen-turbo", label: "qwen-turbo（超快極平）" },
      { id: "qwen-max", label: "qwen-max（旗艦高準確度）" },
    ],
    presetVisionModels: [
      { id: "qwen-vl-plus", label: "qwen-vl-plus（推薦・日本餐牌解讀）" },
      { id: "qwen-vl-max", label: "qwen-vl-max（高精度視覺）" },
    ],
  },
};

export function providerSupportsAudio(provider) {
  return Boolean(PROVIDERS[provider]?.supportsAudio);
}

const TONE_MAP = {
  polite: "禮貌敬語（です／ます體，適合日本餐廳、商店、車站與陌生人對話）",
  casual: "輕鬆自然口語（適合朋友、居酒屋、親切交流）",
  "extra-polite": "非常客氣有禮嘅請求語氣（例如 恐れ入りますが、〜していただけますでしょうか）",
};

function extractJson(text) {
  if (!text) throw new Error("AI 冇回傳內容，請再試一次");
  const trimmed = String(text).trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (match) {
      try {
        return JSON.parse(match[1].trim());
      } catch {
        // continue
      }
    }
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start !== -1 && end !== -1) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error("回傳格式解析失敗，請再試一次或切換其他模型");
  }
}

/* ===========================
   Provider Low-Level Callers
=========================== */
async function callGeminiAPI({ apiKey, model, parts, systemInstruction, temperature = 0.25 }) {
  if (!apiKey) throw new Error("請先喺右上角設定填入你嘅 Google Gemini API Key");
  const cleanModel = (model || PROVIDERS.gemini.defaultModel).replace(/^models\//, "");
  const url = `${GEMINI_BASE}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = {
    system_instruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature,
      responseMimeType: "application/json",
    },
  };

  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error("無法連線至 Google Gemini API，請檢查網絡連線。");
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (/location is not supported/i.test(msg)) {
      throw new Error("目前網絡地區（例如香港 IP）暫未獲 Google Gemini API 支援；請去設定切換做「OpenRouter」，或等去到日本用本地網絡時再轉返 Gemini。");
    }
    if (res.status === 404) {
      throw new Error(`模型「${cleanModel}」目前唔可用，請去設定撳「測試 Key 並載入可用模型」揀返可用模型。(${msg})`);
    }
    if (res.status === 400 || res.status === 403) {
      throw new Error(`Gemini API Key 無效或權限不足：${msg}`);
    }
    if (res.status === 429) {
      throw new Error("API 請求太頻密或額度已滿，請稍等幾秒再試。");
    }
    throw new Error(`Gemini API 錯誤：${msg}`);
  }

  const candidateText = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || "")
    .join("")
    .trim();

  return extractJson(candidateText);
}

async function callOpenAICompatible({
  provider,
  baseUrl,
  apiKey,
  model,
  systemInstruction,
  userContent,
  temperature = 0.25,
  extraHeaders = {},
}) {
  if (!apiKey) {
    throw new Error(`請先喺右上角設定填入你嘅 ${PROVIDERS[provider]?.shortName || "AI"} API Key`);
  }

  const url = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
    ...extraHeaders,
  };

  const payload = {
    model,
    temperature,
    messages: [
      { role: "system", content: systemInstruction },
      { role: "user", content: userContent },
    ],
  };

  // Only pass response_format for text calls on models that cleanly support json_object;
  // some vision/free router models reject response_format, so rely on strict JSON prompt + extractJson().
  if (typeof userContent === "string" && provider === "dashscope") {
    payload.response_format = { type: "json_object" };
  }

  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
  } catch {
    if (provider === "dashscope") {
      throw new Error(
        "瀏覽器無法直接連線阿里雲百煉（通常係瀏覽器跨網域 CORS 限制）。如喺 GitHub Pages 手機使用，建議切換去「OpenRouter」（支援免後端直連，同樣用到千問 Qwen 模型！）。"
      );
    }
    throw new Error(`無法連線至 ${PROVIDERS[provider]?.shortName || "AI"} API，請檢查網絡連線。`);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || data?.message || `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) {
      throw new Error(`API Key 無效或權限不足：${msg}`);
    }
    if (res.status === 402) {
      throw new Error(`帳戶餘額不足：${msg}（OpenRouter 可揀免費模型 openrouter/free 或充值）`);
    }
    if (res.status === 404) {
      throw new Error(`模型「${model}」唔存在或已下架，請去設定重新載入可用模型。(${msg})`);
    }
    if (res.status === 429) {
      throw new Error("請求太頻密或免費額度暫滿，請稍等幾秒再試。");
    }
    throw new Error(`${PROVIDERS[provider]?.shortName || "AI"} 錯誤：${msg}`);
  }

  const msgContent = data?.choices?.[0]?.message?.content;
  const text = Array.isArray(msgContent)
    ? msgContent.map((c) => c.text || "").join("")
    : msgContent || "";

  return extractJson(text);
}

/* ===========================
   Model Discovery & Key Testing
=========================== */
export async function testAndFetchModels({ provider = "gemini", apiKey, dashscopeRegion = "intl" }) {
  if (!apiKey) throw new Error("請先輸入 API Key");

  if (provider === "gemini") {
    const url = `${GEMINI_BASE}/models?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `驗證失敗 (HTTP ${res.status})`);
    }

    const models = (data.models || [])
      .filter(
        (m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes("generateContent") &&
          /gemini/i.test(m.name) &&
          !/embedding|imagen|veo|tts|aqa/i.test(m.name)
      )
      .map((m) => ({
        id: m.name.replace(/^models\//, ""),
        label: m.name.replace(/^models\//, ""),
      }));

    models.sort((a, b) => {
      const score = (id) => {
        let s = 0;
        if (/flash/i.test(id)) s += 100;
        if (/3\.5-flash-lite/i.test(id)) s += 90;
        if (/3\.8-flash|3\.7-flash|3\.6-flash/i.test(id)) s += 80;
        if (/lite/i.test(id)) s += 15;
        if (/2\.5|2\.0|1\.5/.test(id)) s -= 60;
        if (/exp|preview/i.test(id)) s -= 5;
        return s;
      };
      return score(b.id) - score(a.id);
    });

    return { models, note: `已載入 ${models.length} 個 Gemini 模型` };
  }

  if (provider === "openrouter") {
    // 1) Verify key via /auth/key
    const authRes = await fetch(`${OPENROUTER_BASE}/auth/key`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const authData = await authRes.json().catch(() => ({}));
    if (!authRes.ok) {
      throw new Error(authData?.error?.message || `OpenRouter Key 驗證失敗 (HTTP ${authRes.status})`);
    }

    // 2) Fetch live models list
    const listRes = await fetch(`${OPENROUTER_BASE}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const listData = await listRes.json().catch(() => ({}));
    const rawModels = Array.isArray(listData.data) ? listData.data : [];

    const preferred = rawModels
      .filter((m) => {
        const id = m.id || "";
        const isFree = id.endsWith(":free") || id === "openrouter/free";
        const isPopular = /^(qwen\/|google\/gemini|openai\/gpt-4o-mini|anthropic\/claude-3)/i.test(id);
        return isFree || isPopular;
      })
      .map((m) => {
        const id = m.id;
        const isFree = id.endsWith(":free") || id === "openrouter/free";
        const mods = m.architecture?.input_modalities || [];
        const hasVision = mods.includes("image") || /vl|vision|gemini|gpt-4o/i.test(id);
        const tags = [isFree ? "免費" : "", hasVision ? "睇圖" : ""].filter(Boolean).join("·");
        return {
          id,
          label: tags ? `${id} [${tags}]` : id,
          score:
            (id === "openrouter/free" ? 200 : 0) +
            (isFree && hasVision ? 160 : 0) +
            (isFree ? 100 : 0) +
            (hasVision ? 60 : 0) +
            (/qwen.*vl|gemini.*flash/i.test(id) ? 50 : 0) +
            (/qwen|gemini/i.test(id) ? 20 : 0),
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 60);

    const models = preferred.length ? preferred : PROVIDERS.openrouter.presetModels;
    const isFreeTier = authData?.data?.is_free_tier;
    return {
      models,
      note: `OpenRouter Key 有效${isFreeTier ? "（免費層）" : ""}，已載入 ${models.length} 個熱門／免費模型`,
    };
  }

  if (provider === "dashscope") {
    const baseUrl = DASHSCOPE_BASES[dashscopeRegion] || DASHSCOPE_BASES.intl;
    try {
      const res = await fetch(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error?.message || data?.message || `驗證失敗 (HTTP ${res.status})`);
      }
      const fetched = (data.data || [])
        .map((m) => m.id)
        .filter((id) => /^qwen/i.test(id) && !/vl|audio|omni|ocr/i.test(id))
        .slice(0, 25)
        .map((id) => ({ id, label: id }));

      const models = fetched.length ? fetched : PROVIDERS.dashscope.presetModels;
      return {
        models,
        note: `阿里雲百煉（${dashscopeRegion === "cn" ? "中國大陸版" : "國際版"}）連線成功！`,
      };
    } catch (err) {
      if (err instanceof TypeError) {
        throw new Error(
          "瀏覽器被阿里雲百煉 CORS 跨網域政策擋住，無法直接由靜態網頁測試。建議改選「OpenRouter」（支援瀏覽器直連並內置千問 Qwen 模型）。"
        );
      }
      throw err;
    }
  }

  throw new Error("未知嘅 AI 服務商");
}

/* ===========================
   Prompts & High-Level Translation APIs
=========================== */
const TRANSLATION_SYSTEM_PROMPT = `你係一位精通「香港地道廣東話口語」同「日本旅遊實戰日語」嘅即時傳譯專家。

嚴格規則：
1. 廣東話 → 日文：
   - 準確理解香港口語同飲食購物術語（例如：走冰=氷抜き、走蔥=ネギ抜き、埋單=お会計、唔該=すみません、有冇位=席は空いていますか、幾錢=いくらですか、碌卡=クレジットカード、打包=持ち帰り、免稅=免税、唔食牛/豬=牛肉/豚肉が食べられません）。
   - 翻譯出自然、地道、日本人一聽就明嘅日文，唔好生硬直譯。
2. 日文 → 廣東話：
   - 必須用自然地道嘅香港廣東話口語輸出（使用「係、唔、嘅、咗、啲、佢、冇、邊度、幾錢」等），絕對唔好用生硬書面語或普通話詞彙。
3. 讀音標註：
   - 無論翻譯方向係邊邊，只要句中涉及日文（原文或者譯文），都必須提供該日文句子嘅完整平假名（hiragana，唔好留任何漢字，數字用讀音寫出）同埋清晰易讀嘅羅馬音（romaji，詞之間用空格分隔）。
4. 必須只輸出嚴格 JSON，唔好加任何額外解釋或 Markdown 以外嘅文字，格式如下：
{
  "detectedLang": "yue 或 ja",
  "sourceText": "整理後嘅原文",
  "targetText": "地道翻譯結果",
  "hiragana": "日文句嘅純平假名讀音（方便香港人照讀）",
  "romaji": "日文句嘅羅馬音（例如 sumimasen, okaikei onegaishimasu）",
  "cantoneseNote": "一句簡短嘅廣東話實用小貼士（如禮儀、點餐補充；如無特別需要可留空字串）",
  "alternatives": [
    { "text": "另一種更簡短或常用嘅日文/廣東話講法", "romaji": "若是日文請附羅馬音，否則留空" }
  ]
}`;

const CAMERA_MENU_PROMPT = `你係香港人去日本旅行嘅隨身餐牌及日文圖片解讀專家。
請分析圖片入面嘅日文內容，並用自然地道嘅香港廣東話解說，必須只輸出嚴格 JSON：
{
  "summary": "用 1-2 句香港廣東話總結張相係咩（例如：呢張係居酒屋串燒餐牌，價錢全部未包稅／呢個係車站轉車指示）",
  "items": [
    {
      "japanese": "圖片中嘅日文原文（菜名或項目）",
      "hiragana": "日文平假名讀音",
      "cantonese": "地道香港廣東話譯名",
      "price": "價錢（如 ¥980；冇寫就留空字串）",
      "description": "簡短廣東話說明（食材、做法、口味或注意事項）",
      "warnings": ["如有以下致敏或飲食禁忌才加入，例如：含牛肉、含豬肉、生食、辣、甲殼類、含酒精"],
      "orderJapanese": "如果想叫呢款菜，點樣用日文同店員講（例如：これを一つお願いします；若是路牌模式可留空）",
      "orderRomaji": "點餐日文句嘅羅馬音（如無則留空）"
    }
  ]
}
規則：
- 餐牌模式最多列出最清晰重要嘅 15 項菜式，翻譯必須貼合香港人習慣（例如：玉子燒、豚骨拉麵、明太子、唐揚炸雞、牛舌、生啤）。
- 路牌／告示模式請將重要條文、注意事項、價錢、時間逐項整理到 items。`;

export async function translateText({
  provider = "gemini",
  apiKey,
  model,
  dashscopeRegion = "intl",
  text,
  direction,
  tone = "polite",
}) {
  const dirInstruction =
    direction === "yue-to-ja"
      ? `請將以下「香港廣東話」翻譯成「日文」。語氣要求：${TONE_MAP[tone] || TONE_MAP.polite}。`
      : direction === "ja-to-yue"
      ? "請將以下「日文」翻譯成自然地道嘅「香港廣東話口語」，同時提供原日文嘅 hiragana 同 romaji。"
      : `請自動偵測以下內容係廣東話定日文，並互譯成另一種語言。如譯成日文，語氣要求：${TONE_MAP[tone] || TONE_MAP.polite}。`;

  const prompt = `${dirInstruction}\n\n內容：\n${text}`;

  if (provider === "gemini") {
    return callGeminiAPI({
      apiKey,
      model,
      systemInstruction: TRANSLATION_SYSTEM_PROMPT,
      parts: [{ text: prompt }],
    });
  }

  if (provider === "openrouter") {
    return callOpenAICompatible({
      provider: "openrouter",
      baseUrl: OPENROUTER_BASE,
      apiKey,
      model: model || PROVIDERS.openrouter.defaultModel,
      systemInstruction: TRANSLATION_SYSTEM_PROMPT,
      userContent: prompt,
      extraHeaders: {
        "HTTP-Referer": window.location.origin,
        "X-Title": "YueJP Cantonese-Japanese Travel Translator",
      },
    });
  }

  if (provider === "dashscope") {
    const baseUrl = DASHSCOPE_BASES[dashscopeRegion] || DASHSCOPE_BASES.intl;
    return callOpenAICompatible({
      provider: "dashscope",
      baseUrl,
      apiKey,
      model: model || PROVIDERS.dashscope.defaultModel,
      systemInstruction: TRANSLATION_SYSTEM_PROMPT,
      userContent: prompt,
    });
  }

  throw new Error("未支援嘅 AI 服務商");
}

export async function translateAudio({
  provider = "gemini",
  apiKey,
  model,
  base64Audio,
  mimeType,
  direction,
  tone = "polite",
}) {
  if (provider !== "gemini") {
    throw new Error("目前揀選嘅服務商唔支援原生錄音檔直譯，請使用「即時語音」模式或轉用 Google Gemini。");
  }

  const dirInstruction =
    direction === "yue-to-ja"
      ? `呢段錄音係使用者講嘅「香港廣東話」。請準確轉寫原文（用香港廣東話寫出），並即時翻譯成地道日文。語氣要求：${TONE_MAP[tone] || TONE_MAP.polite}。`
      : `呢段錄音係日本人講嘅「日文」。請準確轉寫日文原文，並翻譯成自然地道嘅「香港廣東話口語」，同時附上原日文嘅 hiragana 同 romaji。`;

  return callGeminiAPI({
    apiKey,
    model,
    systemInstruction: TRANSLATION_SYSTEM_PROMPT,
    parts: [
      {
        inline_data: {
          mime_type: mimeType || "audio/webm",
          data: base64Audio,
        },
      },
      {
        text: `${dirInstruction}\n如果錄音聽唔清楚或完全冇人聲，請喺 sourceText 寫「（聽唔清楚，請再講一次）」並於 targetText 留空。`,
      },
    ],
  });
}

export async function translateImage({
  provider = "gemini",
  apiKey,
  model,
  visionModel,
  dashscopeRegion = "intl",
  base64Image,
  mimeType = "image/jpeg",
  mode = "menu",
  hint = "",
}) {
  const modePrompt =
    mode === "menu"
      ? "目前模式：【日本餐牌解讀】。請幫我翻譯餐牌上嘅菜式、價錢、食材特點、飲食禁忌提示，同埋每樣菜嘅日文點餐句。"
      : "目前模式：【路牌／告示／商品標籤翻譯】。請用廣東話清楚翻譯圖中所有重要資訊、規則、時間或成分說明。";

  const extra = hint ? `\n使用者特別問題或要求：${hint}` : "";
  const textPrompt = `${modePrompt}${extra}`;

  if (provider === "gemini") {
    return callGeminiAPI({
      apiKey,
      model,
      systemInstruction: CAMERA_MENU_PROMPT,
      parts: [
        {
          inline_data: {
            mime_type: mimeType,
            data: base64Image,
          },
        },
        { text: textPrompt },
      ],
      temperature: 0.2,
    });
  }

  const dataUri = `data:${mimeType};base64,${base64Image}`;
  const multimodalContent = [
    { type: "image_url", image_url: { url: dataUri } },
    { type: "text", text: textPrompt },
  ];

  if (provider === "openrouter") {
    // If user selected a non-vision model on OpenRouter, allow optional visionModel or use selected model
    const chosenModel = visionModel || model || "qwen/qwen2.5-vl-72b-instruct";
    return callOpenAICompatible({
      provider: "openrouter",
      baseUrl: OPENROUTER_BASE,
      apiKey,
      model: chosenModel,
      systemInstruction: CAMERA_MENU_PROMPT,
      userContent: multimodalContent,
      temperature: 0.2,
      extraHeaders: {
        "HTTP-Referer": window.location.origin,
        "X-Title": "YueJP Cantonese-Japanese Travel Translator",
      },
    });
  }

  if (provider === "dashscope") {
    const baseUrl = DASHSCOPE_BASES[dashscopeRegion] || DASHSCOPE_BASES.intl;
    // Automatically use qwen-vl-plus (or user's chosen vision model) for menu photos!
    const vlModel = visionModel || PROVIDERS.dashscope.defaultVisionModel;
    return callOpenAICompatible({
      provider: "dashscope",
      baseUrl,
      apiKey,
      model: vlModel,
      systemInstruction: CAMERA_MENU_PROMPT,
      userContent: multimodalContent,
      temperature: 0.2,
    });
  }

  throw new Error("未支援嘅 AI 服務商");
}
