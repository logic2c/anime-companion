import { requestMultimodalLLM } from "./llm-client.js";
import { transcribeAudio } from "./stt-client.js";
import {
  signInWithChatGpt,
  signOutChatGpt,
  getPublicAuthSummary,
  fetchChatGptModels
} from "./chatgpt-auth.js";

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === "LLM_CHAT") {
    requestMultimodalLLM(message.payload)
      .then((rawText) => sendResponse({ ok: true, rawText }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message.type === "STT_TRANSCRIBE") {
    transcribeAudio(message.payload)
      .then((text) => sendResponse({ ok: true, text }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message.type === "CAPTURE_TAB") {
    const windowId = sender?.tab?.windowId;
    chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 60 }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({
          ok: false,
          error: chrome.runtime.lastError?.message || "截屏失败"
        });
        return;
      }
      sendResponse({ ok: true, dataUrl });
    });
    return true;
  }

  if (message.type === "TEST_LLM") {
    requestMultimodalLLM({
      llm: message.payload.llm,
      systemPrompt: "你是一个连接测试助手，请简短回复“连接成功”。",
      userText: "测试连接",
      imageDataUrl: null
    })
      .then((rawText) => sendResponse({ ok: true, rawText }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message.type === "CHATGPT_SIGN_IN") {
    signInWithChatGpt()
      .then((summary) => sendResponse({ ok: true, summary }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message.type === "CHATGPT_SIGN_OUT") {
    signOutChatGpt()
      .then(() => getPublicAuthSummary())
      .then((summary) => sendResponse({ ok: true, summary }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message.type === "CHATGPT_AUTH_STATUS") {
    getPublicAuthSummary()
      .then((summary) => sendResponse({ ok: true, summary }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message.type === "CHATGPT_LIST_MODELS") {
    fetchChatGptModels()
      .then((models) => sendResponse({ ok: true, models }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  return false;
});
