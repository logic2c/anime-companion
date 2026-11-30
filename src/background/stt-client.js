/**
 * 通用语音转文字（STT）API 客户端
 * 兼容 OpenAI `/v1/audio/transcriptions` 标准
 * 适用于：硅基流动（SenseVoiceSmall）、Groq（whisper-large-v3-turbo）、OpenAI Whisper、自建中转
 */

function normalizeSttEndpoint(baseUrl) {
  const cleaned = (baseUrl || "https://api.siliconflow.cn/v1")
    .trim()
    .replace(/\/+$/, "");
  if (cleaned.endsWith("/audio/transcriptions")) {
    return cleaned;
  }
  return `${cleaned}/audio/transcriptions`;
}

function base64ToBlob(base64, mimeType) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || "audio/webm" });
}

export async function transcribeAudio({ voice, audioBase64, mimeType }) {
  if (!voice || !voice.sttApiKey || !voice.sttApiKey.trim()) {
    throw new Error("尚未配置语音识别（STT）API Key，请在设置页填写或切换为浏览器原生语音识别。");
  }

  const endpoint = normalizeSttEndpoint(voice.sttBaseUrl);
  const blob = base64ToBlob(audioBase64, mimeType);
  const ext = (mimeType || "").includes("ogg") ? "ogg" : "webm";

  const formData = new FormData();
  formData.append("file", blob, `speech.${ext}`);
  formData.append("model", voice.sttModel || "FunAudioLLM/SenseVoiceSmall");
  if (voice.lang) {
    formData.append("language", voice.lang.split("-")[0]);
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${voice.sttApiKey.trim()}`
    },
    body: formData
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`语音识别接口错误 (${res.status}): ${errText.slice(0, 220)}`);
  }

  const data = await res.json();
  return (data?.text || "").trim();
}
