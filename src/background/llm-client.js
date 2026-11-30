/**
 * 通用多模态 LLM API 客户端
 * 支持：
 * 1. OpenAI 兼容格式（OpenAI / 智谱 GLM-4V / 硅基流动 / 通义千问 / OpenRouter / 自建中转）
 * 2. Google Gemini 原生格式（Google AI Studio 免费层 / 付费层）
 */

function stripDataUrlPrefix(dataUrl) {
  if (!dataUrl || typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

function normalizeOpenAiEndpoint(baseUrl) {
  const cleaned = (baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, "");
  if (cleaned.endsWith("/chat/completions")) {
    return cleaned;
  }
  return `${cleaned}/chat/completions`;
}

function normalizeGeminiEndpoint(baseUrl, model, apiKey) {
  const cleaned = (
    baseUrl || "https://generativelanguage.googleapis.com/v1beta"
  )
    .trim()
    .replace(/\/+$/, "");
  const cleanModel = (model || "gemini-2.5-flash").replace(/^models\//, "");
  return `${cleaned}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
}

async function callOpenAiCompatible({ llm, systemPrompt, userText, imageDataUrl }) {
  const endpoint = normalizeOpenAiEndpoint(llm.baseUrl);
  const userContent = [{ type: "text", text: userText }];

  if (imageDataUrl) {
    userContent.push({
      type: "image_url",
      image_url: {
        url: imageDataUrl,
        detail: "low"
      }
    });
  }

  const body = {
    model: llm.model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent }
    ],
    max_tokens: Number(llm.maxTokens) || 140,
    temperature: typeof llm.temperature === "number" ? llm.temperature : 0.75
  };

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${llm.apiKey}`
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`OpenAI 兼容接口错误 (${res.status}): ${errText.slice(0, 260)}`);
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("");
  }
  return "";
}

async function callGeminiNative({ llm, systemPrompt, userText, imageDataUrl }) {
  const endpoint = normalizeGeminiEndpoint(llm.baseUrl, llm.model, llm.apiKey);
  const parts = [{ text: userText }];

  const parsedImg = stripDataUrlPrefix(imageDataUrl);
  if (parsedImg) {
    parts.push({
      inline_data: {
        mime_type: parsedImg.mimeType,
        data: parsedImg.base64
      }
    });
  }

  const body = {
    system_instruction: {
      parts: [{ text: systemPrompt }]
    },
    contents: [
      {
        role: "user",
        parts
      }
    ],
    generationConfig: {
      maxOutputTokens: Number(llm.maxTokens) || 160,
      temperature: typeof llm.temperature === "number" ? llm.temperature : 0.75
    }
  };

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Gemini 接口错误 (${res.status}): ${errText.slice(0, 260)}`);
  }

  const data = await res.json();
  const candidateParts = data?.candidates?.[0]?.content?.parts || [];
  return candidateParts.map((p) => p.text || "").join("");
}

export async function requestMultimodalLLM({ llm, systemPrompt, userText, imageDataUrl }) {
  if (!llm || !llm.apiKey || !llm.apiKey.trim()) {
    throw new Error("尚未配置 API Key，请先在插件设置页填写。");
  }
  if (!llm.model || !llm.model.trim()) {
    throw new Error("尚未配置模型名称（Model），请先在插件设置页填写。");
  }

  if (llm.provider === "gemini") {
    return callGeminiNative({ llm, systemPrompt, userText, imageDataUrl });
  }
  return callOpenAiCompatible({ llm, systemPrompt, userText, imageDataUrl });
}
