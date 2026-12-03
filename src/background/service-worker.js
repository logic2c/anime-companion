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
    const senderTab = sender?.tab;
    if (!senderTab || !senderTab.active || senderTab.windowId === undefined) {
      sendResponse({ ok: false, error: "当前标签页不是前台活动标签，已跳过截屏" });
      return false;
    }
    const windowId = senderTab.windowId;
    const expectedTabId = senderTab.id;

    // 截图期间监听标签激活事件，彻底杜绝 A->B->A 瞬切误截隐私页（ISS-7）
    let switchedDuringCapture = false;
    const onTabActivated = (activeInfo) => {
      if (activeInfo.windowId === windowId && activeInfo.tabId !== expectedTabId) {
        switchedDuringCapture = true;
      }
    };
    chrome.tabs.onActivated.addListener(onTabActivated);

    const finishCapture = (payload) => {
      chrome.tabs.onActivated.removeListener(onTabActivated);
      sendResponse(payload);
    };

    chrome.tabs.query({ active: true, windowId }, (tabs) => {
      const activeTab = tabs && tabs[0];
      if (switchedDuringCapture || !activeTab || activeTab.id !== expectedTabId) {
        finishCapture({ ok: false, error: "活动标签已切换，已取消截屏" });
        return;
      }
      chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 65 }, (dataUrl) => {
        if (chrome.runtime.lastError || !dataUrl) {
          finishCapture({
            ok: false,
            error: chrome.runtime.lastError?.message || "截屏失败"
          });
          return;
        }
        chrome.tabs.query({ active: true, windowId }, (afterTabs) => {
          const afterTab = afterTabs && afterTabs[0];
          if (switchedDuringCapture || !afterTab || afterTab.id !== expectedTabId) {
            finishCapture({ ok: false, error: "截屏期间标签已切换，已丢弃截图" });
            return;
          }
          finishCapture({ ok: true, dataUrl, tabId: expectedTabId });
        });
      });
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
