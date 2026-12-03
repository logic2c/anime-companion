import { getValidChatGptAccessToken } from "./chatgpt-auth.js";

/**
 * 通用多模态 LLM API 客户端
 * - 支持 chatgpt_oauth (Responses API SSE)、openai 兼容、gemini 原生
 * - 端到端 AbortController 超时：覆盖连接、响应头、正文读取与 SSE 流解析全过程（修复 ISS-5a）
 */

const DEFAULT_TIMEOUT_MS = 25000;

async function runWithAbortTimeout(timeoutMs, fn) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fn(controller.signal);
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`模型请求超时（>${Math.round(timeoutMs / 1000)}秒），已自动取消。`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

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
  const cleanModel = (model || "gemini-3.8-flash").replace(/^models\//, "");
  return `${cleaned}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
}

async function parseResponsesSseStream(response, signal) {
  if (!response.body) {
    const json = await response.json().catch(() => null);
    return extractOutputTextFromResponseObj(json);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let deltaText = "";
  let completedText = "";

  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (signal?.aborted) {
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        let evt = null;
        try {
          evt = JSON.parse(payload);
        } catch {
          continue;
        }

        if (evt.type === "response.output_text.delta" && typeof evt.delta === "string") {
          deltaText += evt.delta;
        } else if (
          evt.type === "response.output_text.done" &&
          typeof evt.text === "string" &&
          !deltaText
        ) {
          completedText = evt.text;
        } else if (evt.type === "response.completed" && evt.response) {
          const extracted = extractOutputTextFromResponseObj(evt.response);
          if (extracted) completedText = extracted;
        } else if (evt.type === "error" || evt.type === "response.failed") {
          const msg =
            evt.error?.message ||
            evt.response?.error?.message ||
            "Responses API 流式返回失败";
          throw new Error(msg);
        }
      }
    }
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }

  return (deltaText || completedText || "").trim();
}

function extractOutputTextFromResponseObj(respObj) {
  if (!respObj || typeof respObj !== "object") return "";
  if (typeof respObj.output_text === "string" && respObj.output_text.trim()) {
    return respObj.output_text.trim();
  }
  const output = Array.isArray(respObj.output) ? respObj.output : [];
  const chunks = [];
  for (const item of output) {
    if (item?.type === "message" && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (
          (part?.type === "output_text" || part?.type === "text") &&
          typeof part.text === "string"
        ) {
          chunks.push(part.text);
        }
      }
    }
  }
  return chunks.join("").trim();
}

async function callChatGptResponses({ llm, systemPrompt, userText, imageDataUrl, timeoutMs }) {
  const content = [{ type: "input_text", text: userText }];

  if (imageDataUrl) {
    content.push({
      type: "input_image",
      image_url: imageDataUrl
    });
  }

  const body = {
    model: llm.model,
    instructions: systemPrompt,
    store: false,
    stream: true,
    input: [
      {
        role: "user",
        content
      }
    ]
  };

  if (Number(llm.maxTokens) > 0) {
    body.max_output_tokens = Number(llm.maxTokens);
  }

  // 统一截止时间覆盖 OAuth 刷新 + 连接 + SSE 流全过程（ISS-8）
  return runWithAbortTimeout(timeoutMs || DEFAULT_TIMEOUT_MS, async (signal) => {
    const accessToken = await getValidChatGptAccessToken(signal);
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify(body),
      signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`ChatGPT Responses API 错误 (${res.status}): ${errText.slice(0, 260)}`);
    }

    return parseResponsesSseStream(res, signal);
  });
}

async function callOpenAiCompatible({ llm, systemPrompt, userText, imageDataUrl, timeoutMs }) {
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
    max_tokens: Number(llm.maxTokens) || 240,
    temperature: typeof llm.temperature === "number" ? llm.temperature : 0.75
  };

  return runWithAbortTimeout(timeoutMs || DEFAULT_TIMEOUT_MS, async (signal) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${llm.apiKey}`
      },
      body: JSON.stringify(body),
      signal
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
  });
}

async function callGeminiNative({ llm, systemPrompt, userText, imageDataUrl, timeoutMs }) {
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
      maxOutputTokens: Number(llm.maxTokens) || 260,
      temperature: typeof llm.temperature === "number" ? llm.temperature : 0.75
    }
  };

  return runWithAbortTimeout(timeoutMs || DEFAULT_TIMEOUT_MS, async (signal) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body),
      signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Gemini 接口错误 (${res.status}): ${errText.slice(0, 260)}`);
    }

    const data = await res.json();
    const candidateParts = data?.candidates?.[0]?.content?.parts || [];
    return candidateParts.map((p) => p.text || "").join("");
  });
}

export async function requestMultimodalLLM({
  llm,
  systemPrompt,
  userText,
  imageDataUrl,
  timeoutMs
}) {
  if (!llm || !llm.model || !llm.model.trim()) {
    throw new Error("尚未配置模型名称（Model），请先在插件设置页选择或填写。");
  }

  if (llm.provider === "chatgpt_oauth") {
    return callChatGptResponses({ llm, systemPrompt, userText, imageDataUrl, timeoutMs });
  }

  if (!llm.apiKey || !llm.apiKey.trim()) {
    throw new Error("尚未配置 API Key，请先在插件设置页填写，或改用「使用 ChatGPT 登录」。");
  }

  if (llm.provider === "gemini") {
    return callGeminiNative({ llm, systemPrompt, userText, imageDataUrl, timeoutMs });
  }
  return callOpenAiCompatible({ llm, systemPrompt, userText, imageDataUrl, timeoutMs });
}

export { runWithAbortTimeout, parseResponsesSseStream };
