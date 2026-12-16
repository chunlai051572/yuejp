/**
 * Speech Synthesis (TTS), Web Speech Recognition (Live), MediaRecorder (Gemini Audio),
 * and Image Compression helpers.
 */

let cachedVoices = [];

function loadVoices() {
  if (!("speechSynthesis" in window)) return [];
  cachedVoices = window.speechSynthesis.getVoices() || [];
  return cachedVoices;
}

if ("speechSynthesis" in window) {
  loadVoices();
  window.speechSynthesis.onvoiceschanged = loadVoices;
}

function pickVoice(langCode) {
  const voices = cachedVoices.length ? cachedVoices : loadVoices();
  if (!voices.length) return null;

  if (langCode === "ja") {
    return (
      voices.find((v) => /ja[-_]JP/i.test(v.lang) && /Google|Kyoko|Otoya|Nanami|Haruka|O-Ren/i.test(v.name)) ||
      voices.find((v) => /^ja/i.test(v.lang)) ||
      null
    );
  }

  // Hong Kong Cantonese
  return (
    voices.find((v) => /yue|zh[-_]HK/i.test(v.lang) && /Sinji|Sin-Ji|WanLung|HiuMaan|HiuGaai|Google/i.test(v.name)) ||
    voices.find((v) => /yue|zh[-_]HK/i.test(v.lang)) ||
    voices.find((v) => /zh[-_]TW/i.test(v.lang)) ||
    null
  );
}

export function stopSpeaking() {
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
}

export function speakText(text, lang = "ja", rate = 0.95) {
  if (!text || !("speechSynthesis" in window)) return false;
  window.speechSynthesis.cancel();

  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = lang === "ja" ? "ja-JP" : "zh-HK";
  utter.rate = rate;
  const voice = pickVoice(lang);
  if (voice) utter.voice = voice;

  window.speechSynthesis.speak(utter);
  return true;
}

export function isLiveSpeechSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

/**
 * Live browser SpeechRecognition (fast streaming transcript)
 */
export class LiveSpeechController {
  constructor() {
    this.recognition = null;
    this.active = false;
  }

  start({ lang = "yue", onInterim, onFinal, onError, onEnd }) {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      onError?.("此瀏覽器唔支援即時語音辨識，建議切換做「Gemini 錄音」模式");
      return false;
    }
    this.stop();

    const rec = new SpeechRec();
    rec.lang = lang === "ja" ? "ja-JP" : "zh-HK";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    let finalTranscript = "";

    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const chunk = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalTranscript += chunk;
        } else {
          interim += chunk;
        }
      }
      onInterim?.(finalTranscript + interim);
    };

    rec.onerror = (event) => {
      this.active = false;
      const errMap = {
        "not-allowed": "未獲麥克風權限，請喺瀏覽器允許使用咪高風",
        "no-speech": "聽唔到人聲，請靠近啲再講一次",
        network: "即時語音辨識需要網絡連線",
        aborted: "",
      };
      const msg = errMap[event.error] ?? `語音辨識錯誤 (${event.error})`;
      if (msg) onError?.(msg);
    };

    rec.onend = () => {
      const wasActive = this.active;
      this.active = false;
      if (wasActive && finalTranscript.trim()) {
        onFinal?.(finalTranscript.trim());
      }
      onEnd?.(finalTranscript.trim());
    };

    this.recognition = rec;
    this.active = true;
    rec.start();
    return true;
  }

  stop() {
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
  }
}

/**
 * MediaRecorder for Gemini Native Multimodal Audio Translation
 * (Much higher accuracy for Hong Kong Cantonese slang & accents!)
 */
export class AudioRecorderController {
  constructor() {
    this.mediaRecorder = null;
    this.stream = null;
    this.chunks = [];
    this.active = false;
    this.mimeType = "";
    this.autoStopTimer = null;
  }

  static pickMimeType() {
    if (typeof MediaRecorder === "undefined") return "";
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus",
    ];
    return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || "";
  }

  async start({ onComplete, onError, maxSeconds = 25 }) {
    if (!navigator.mediaDevices?.getUserMedia) {
      onError?.("瀏覽器唔支援錄音（手機需以 HTTPS 或 localhost 開啟先用到咪高風）");
      return false;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.mimeType = AudioRecorderController.pickMimeType();
      this.chunks = [];
      this.mediaRecorder = this.mimeType
        ? new MediaRecorder(this.stream, { mimeType: this.mimeType })
        : new MediaRecorder(this.stream);

      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.chunks.push(e.data);
      };

      this.mediaRecorder.onstop = async () => {
        clearTimeout(this.autoStopTimer);
        this.active = false;
        const tracks = this.stream?.getTracks() || [];
        tracks.forEach((t) => t.stop());
        this.stream = null;

        if (!this.chunks.length) {
          onError?.("未錄到聲音，請再試一次");
          return;
        }

        const rawType = (this.mediaRecorder?.mimeType || this.mimeType || "audio/webm").split(";")[0];
        const blob = new Blob(this.chunks, { type: rawType });
        try {
          const base64 = await blobToBase64(blob);
          onComplete?.({ base64, mimeType: rawType });
        } catch {
          onError?.("錄音處理失敗，請再試一次");
        }
      };

      this.active = true;
      this.mediaRecorder.start();

      this.autoStopTimer = setTimeout(() => {
        if (this.active) this.stop();
      }, maxSeconds * 1000);

      return true;
    } catch (err) {
      this.active = false;
      const msg =
        err?.name === "NotAllowedError"
          ? "未獲麥克風權限，請喺瀏覽器設定允許存取咪高風"
          : `無法啟動咪高風：${err?.message || err}`;
      onError?.(msg);
      return false;
    }
  }

  stop() {
    if (this.mediaRecorder && this.active) {
      try {
        this.mediaRecorder.stop();
      } catch {
        this.active = false;
      }
    }
  }
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Resize and compress photo before sending to Gemini (saves mobile roaming data)
 */
export function compressImageFile(file, maxDimension = 1280, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxDimension || height > maxDimension) {
        if (width >= height) {
          height = Math.round((height * maxDimension) / width);
          width = maxDimension;
        } else {
          width = Math.round((width * maxDimension) / height);
          height = maxDimension;
        }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      const base64 = dataUrl.split(",")[1];
      resolve({ base64, dataUrl, mimeType: "image/jpeg" });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("圖片讀取失敗"));
    };
    img.src = url;
  });
}
