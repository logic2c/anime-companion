(async function () {
  const AC = window.AnimeCompanion;
  const btnToggle = document.getElementById("btn-toggle");
  const btnWatch = document.getElementById("btn-watch");
  const btnVoice = document.getElementById("btn-voice");
  const btnPeek = document.getElementById("btn-peek");
  const btnOptions = document.getElementById("btn-options");
  const apiBadge = document.getElementById("api-badge");
  const hint = document.getElementById("hint");

  btnOptions.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  const settings = await AC.getSettings();
  if (settings.llm.provider === "chatgpt_oauth") {
    const authResp = await chrome.runtime.sendMessage({ type: "CHATGPT_AUTH_STATUS" }).catch(() => null);
    if (authResp?.ok && authResp.summary?.signedIn) {
      apiBadge.textContent = `ChatGPT 套餐 · ${settings.llm.model}`;
      apiBadge.className = "badge ok";
    } else {
      apiBadge.textContent = "ChatGPT 未登录（点右上角设置）";
      apiBadge.className = "badge warn";
    }
  } else if (settings.llm.apiKey) {
    apiBadge.textContent = `已配置 · ${settings.llm.model}`;
    apiBadge.className = "badge ok";
  } else {
    apiBadge.textContent = "未配置 API Key（点右上角设置）";
    apiBadge.className = "badge warn";
  }

  async function getActiveTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0] || null;
  }

  async function sendToTab(message) {
    const tab = await getActiveTab();
    if (!tab || !tab.id) {
      hint.textContent = "未找到当前标签页。";
      return null;
    }
    try {
      return await chrome.tabs.sendMessage(tab.id, message);
    } catch {
      hint.textContent = "当前页面暂不支持注入（如浏览器设置页），请在视频网页打开并刷新后再试。";
      return null;
    }
  }

  function renderState(state) {
    if (!state) return;
    btnToggle.textContent = state.enabled ? "隐藏知更鸟" : "唤出知更鸟";
    btnToggle.classList.toggle("active", Boolean(state.enabled));

    btnWatch.disabled = !state.enabled;
    btnVoice.disabled = !state.enabled;
    btnWatch.textContent = state.watching ? "👁 自动看番：开" : "👁 自动看番：关";
    btnWatch.classList.toggle("on", Boolean(state.watching));

    btnVoice.textContent = state.listening ? "🎙 语音聆听：开" : "🎙 语音聆听：关";
    btnVoice.classList.toggle("on", Boolean(state.listening));
  }

  const initialState = await sendToTab({ type: "AC_GET_STATE" });
  renderState(initialState);

  btnToggle.addEventListener("click", async () => {
    const next = await sendToTab({ type: "AC_TOGGLE_COMPANION" });
    renderState(next);
  });

  btnWatch.addEventListener("click", async () => {
    const next = await sendToTab({ type: "AC_TOGGLE_WATCH" });
    renderState(next);
  });

  btnVoice.addEventListener("click", async () => {
    const next = await sendToTab({ type: "AC_TOGGLE_VOICE" });
    renderState(next);
  });

  btnPeek.addEventListener("click", async () => {
    await sendToTab({ type: "AC_PEEK_NOW" });
    window.close();
  });
})();
