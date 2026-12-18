/**
 * Google Gemini API Client for Authentic Hong Kong Cantonese <-> Japanese Travel Translation
 * Supports Text, Native Multimodal Audio (Cantonese/Japanese), and Menu/Sign Vision.
 */

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

export const PRESET_GEMINI_MODELS = [
  { id: "gemini-3.5-flash-lite", label: "gemini-3.5-flash-lite（推薦・超快免費額度高）" },
  { id: "gemini-3.8-flash", label: "gemini-3.8-flash（最新多模態）" },
  { id: "gemini-3-flash-preview", label: "gemini-3-flash-preview（新一代快速）" },
];

const TONE_MAP = {
  polite: "禮貌敬語（です／ます體，適合日本餐廳、商店、車站與陌生人對話）",
  casual: "輕鬆自然口語（適合朋友、居酒屋、親切交流）",
  "extra-polite": "非常客氣有禮嘅請求語氣（例如 恐れ入りますが、〜していただけますでしょうか）",
};

function extractJson(text) {
  if (!text) throw new Error("Gemini 冇回傳內容，請再試一次");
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
    throw new Error("回傳格式解析失敗，請再試一次");
  }
}

async function callGemini({ apiKey, model, parts, systemInstruction, temperature = 0.25 }) {
  if (!apiKey) {
    throw new Error("請先喺右上角設定填入你嘅 Google Gemini API Key");
  }
  const cleanModel = (model || DEFAULT_GEMINI_MODEL).replace(/^models\//, "");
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
      throw new Error("目前網絡地區（例如香港 IP）暫未獲 Google Gemini API 支援；抵達日本使用日本本地網絡／酒店 Wi-Fi 即可正常免費使用。");
    }
    if (res.status === 404) {
      throw new Error(`模型「${cleanModel}」目前唔可用，請去設定撳「測試 Key 並載入可用模型」揀返可用模型。(${msg})`);
    }
    if (res.status === 400 || res.status === 403) {
      throw new Error(`API Key 無效或權限不足：${msg}`);
    }
    if (res.status === 429) {
      throw new Error("呢個模型今日／每分鐘免費額度暫滿，請稍等幾秒再試，或去設定切換另一個 Gemini Flash 模型。");
    }
    throw new Error(`Gemini API 錯誤：${msg}`);
  }

  const candidateText = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || "")
    .join("")
    .trim();

  return extractJson(candidateText);
}

/**
 * Fetch available generateContent Gemini models for the user's API key
 */
export async function fetchAvailableModels(apiKey) {
  if (!apiKey) throw new Error("請先輸入 Gemini API Key");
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

  return models;
}

const TRANSLATION_SYSTEM_PROMPT = `你係一位精通「香港地道廣東話口語」同「日本旅遊實戰日語」嘅即時傳譯專家。

嚴格規則：
1. 廣東話 → 日文：
   - 準確理解香港口語同飲食購物術語（例如：走冰=氷抜き、走蔥=ネギ抜き、埋單=お会計、唔該=すみません、有冇位=席は空いていますか、幾錢=いくらですか、碌卡=クレジットカード、打包=持ち帰り、免稅=免税、唔食牛/豬=牛肉/豚肉が食べられません）。
   - 翻譯出自然、地道、日本人一聽就明嘅日文，唔好生硬直譯。
2. 日文 → 廣東話：
   - 必須用自然地道嘅香港廣東話口語輸出（使用「係、唔、嘅、咗、啲、佢、冇、邊度、幾錢」等），絕對唔好用生硬書面語或普通話詞彙。
3. 讀音標註：
   - 無論翻譯方向係邊邊，只要句中涉及日文（原文或者譯文），都必須提供該日文句子嘅完整平假名（hiragana，唔好留任何漢字，數字用讀音寫出）同埋清晰易讀嘅羅馬音（romaji，詞之間用空格分隔）。
4. 必須只輸出嚴格 JSON，格式如下：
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

const CAMERA_AUTO_PROMPT = `你係香港人去日本旅行嘅隨身日文圖片解讀專家（同時精通日本餐牌、路牌、車站告示、店舖規則及藥妝商品標籤）。
請先自動判斷圖片屬於「餐牌／飲食」定「路牌／告示／商品標籤」，再用自然地道嘅香港廣東話解說，只輸出嚴格 JSON：
{
  "detectedType": "menu 或 sign",
  "summary": "用 1-2 句香港廣東話總結張相係咩（例如：呢張係居酒屋串燒餐牌，價錢全部未包稅／呢個係車站轉車指示／呢盒係感冒藥成分說明）",
  "items": [
    {
      "japanese": "圖片中嘅日文原文（菜名、條文或重點項目）",
      "hiragana": "日文平假名讀音",
      "cantonese": "地道香港廣東話譯名或重點翻譯",
      "price": "價錢（如 ¥980；冇寫就留空字串）",
      "description": "簡短廣東話說明（如係餐牌寫食材口味；如係告示或商品寫用法、時間、規則或注意事項）",
      "warnings": ["如有飲食禁忌、致敏物或重要警示才加入，例如：含牛肉、含豬肉、生食、辣、甲殼類、含酒精、禁止攝影、只收現金"],
      "orderJapanese": "只有當圖片係餐牌／食物時才填寫點餐日文句（例如：これを一つお願いします）；路牌、告示或商品標籤請留空字串",
      "orderRomaji": "點餐日文句嘅羅馬音（如無則留空字串）"
    }
  ]
}
規則：
- 如係餐牌：最多列出最清晰重要嘅 15 項菜式，翻譯必須貼合香港人習慣（例如：玉子燒、豚骨拉麵、明太子、唐揚炸雞、牛舌、生啤），並附點餐日文句。
- 如係路牌／告示／商品標籤：請將最重要嘅指示、規則、營業時間、價錢或成分用法逐項整理到 items。`;

export async function translateText({ apiKey, model, text, direction, tone = "polite" }) {
  const dirInstruction =
    direction === "yue-to-ja"
      ? `請將以下「香港廣東話」翻譯成「日文」。語氣要求：${TONE_MAP[tone] || TONE_MAP.polite}。`
      : direction === "ja-to-yue"
      ? "請將以下「日文」翻譯成自然地道嘅「香港廣東話口語」，同時提供原日文嘅 hiragana 同 romaji。"
      : `請自動偵測以下內容係廣東話定日文，並互譯成另一種語言。如譯成日文，語氣要求：${TONE_MAP[tone] || TONE_MAP.polite}。`;

  return callGemini({
    apiKey,
    model,
    systemInstruction: TRANSLATION_SYSTEM_PROMPT,
    parts: [{ text: `${dirInstruction}\n\n內容：\n${text}` }],
  });
}

export async function transcribeAudio({ apiKey, model, base64Audio, mimeType, lang = "yue" }) {
  const sys =
    lang === "ja"
      ? '你係精準嘅日語語音轉寫助手。請準確轉寫錄音中嘅日文，只輸出嚴格 JSON：{"text": "轉寫出嚟嘅日文（聽唔清就留空字串）"}'
      : '你係精準嘅香港廣東話口語語音轉寫助手。請用自然香港廣東話口語（例如：唔該、走冰、有冇位、幾錢）準確轉寫錄音內容，只輸出嚴格 JSON：{"text": "轉寫出嚟嘅廣東話（聽唔清就留空字串）"}';

  return callGemini({
    apiKey,
    model,
    systemInstruction: sys,
    parts: [
      {
        inline_data: {
          mime_type: mimeType || "audio/webm",
          data: base64Audio,
        },
      },
      { text: "請準確轉寫呢段錄音文字。" },
    ],
    temperature: 0.1,
  });
}

export async function translateAudio({ apiKey, model, base64Audio, mimeType, direction, tone = "polite" }) {
  const dirInstruction =
    direction === "yue-to-ja"
      ? `呢段錄音係使用者講嘅「香港廣東話」。請準確轉寫原文（用香港廣東話寫出），並即時翻譯成地道日文。語氣要求：${TONE_MAP[tone] || TONE_MAP.polite}。`
      : `呢段錄音係日本人講嘅「日文」。請準確轉寫日文原文，並翻譯成自然地道嘅「香港廣東話口語」，同時附上原日文嘅 hiragana 同 romaji。`;

  return callGemini({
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

export async function translateImage({ apiKey, model, base64Image, mimeType = "image/jpeg", hint = "" }) {
  const extra = hint ? `\n使用者特別問題或要求：${hint}` : "";

  return callGemini({
    apiKey,
    model,
    systemInstruction: CAMERA_AUTO_PROMPT,
    parts: [
      {
        inline_data: {
          mime_type: mimeType,
          data: base64Image,
        },
      },
      { text: `請自動識別呢張相係日本餐牌、路牌、告示定商品標籤，並用香港廣東話詳細解讀。${extra}` },
    ],
    temperature: 0.2,
  });
}
