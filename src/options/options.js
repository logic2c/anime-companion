(async function () {
  const AC = window.AnimeCompanion;
  const $ = (id) => document.getElementById(id);

  const LLM_PRESETS = {
    chatgpt_oauth: {
      provider: "chatgpt_oauth",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5-mini"
    },
    zhipu: {
      provider: "openai",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-4v-flash"
    },
    gemini: {
      provider: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-3.8-flash"
    },
    siliconflow: {
      provider: "openai",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "Qwen/Qwen3-VL-8B-Instruct"
    },
    openai: {
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5-mini"
    }
  };

  let currentSettings = await AC.getSettings();
  let customImagesDraft = { ...(currentSettings.avatar.customImages || {}) };

  // 填充人设预设下拉框
  const personaSelect = $("persona-preset");
  AC.PERSONA_PRESETS.forEach((p) => {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    personaSelect.appendChild(opt);
  });
  const customOpt = document.createElement("option");
  customOpt.value = "custom";
  customOpt.textContent = "自定义人设";
  personaSelect.appendChild(customOpt);

  function fillForm(s) {
    $("llm-provider").value = s.llm.provider;
    $("llm-base-url").value = s.llm.baseUrl;
    $("llm-api-key").value = s.llm.apiKey;
    $("llm-model").value = s.llm.model;
    $("llm-max-tokens").value = s.llm.maxTokens;
    $("llm-temperature").value = s.llm.temperature;

    $("persona-preset").value = s.prompt.personaPreset || "custom";
    $("persona-prompt").value = s.prompt.personaPrompt;
    $("prompt-chattiness").value = s.prompt.chattiness;
    $("watch-interval").value = s.prompt.watchIntervalSec;
    $("cooldown-sec").value = s.prompt.cooldownSec;
    $("behavior-rules").value = s.prompt.behaviorRules;

    $("voice-mode").value = s.voice.mode;
    $("voice-lang").value = s.voice.lang;
    $("stt-base-url").value = s.voice.sttBaseUrl;
    $("stt-api-key").value = s.voice.sttApiKey;
    $("stt-model").value = s.voice.sttModel;
    $("vad-threshold").value = s.voice.vadThreshold;
    $("vad-silence").value = s.voice.vadSilenceMs;

    $("avatar-name").value = s.avatar.name;
    $("avatar-scale").value = s.avatar.scale;
    $("bubble-duration").value = s.avatar.bubbleDurationMs;

    toggleProviderVisibility();
    toggleSttVisibility();
    renderAvatarGrid();
    refreshChatGptAuthUI();
  }

  function toggleProviderVisibility() {
    const isOAuth = $("llm-provider").value === "chatgpt_oauth";
    $("chatgpt-oauth-panel").style.display = isOAuth ? "flex" : "none";
    $("api-key-config-group").style.display = isOAuth ? "none" : "block";
  }

  async function refreshChatGptAuthUI() {
    const statusEl = $("chatgpt-auth-status");
    const resp = await chrome.runtime.sendMessage({ type: "CHATGPT_AUTH_STATUS" }).catch(() => null);
    if (!resp || !resp.ok || !resp.summary?.signedIn) {
      statusEl.textContent = "未登录（点击右侧按钮授权，登录时请勾选「允许使用 ChatGPT 套餐」）";
      statusEl.style.color = "#a8a8c2";
      return;
    }
    const { userEmail, userName, hasDirectScope } = resp.summary;
    const who = userEmail || userName || "ChatGPT 账号";
    if (hasDirectScope) {
      statusEl.textContent = `已登录：${who}（已获得 ChatGPT 套餐额度授权 ✓）`;
      statusEl.style.color = "#8ce99a";
    } else {
      statusEl.textContent = `已登录：${who}（未检测到套餐额度权限，请重新登录并勾选「允许使用 ChatGPT 套餐」）`;
      statusEl.style.color = "#ffd43b";
    }
  }

  async function loadChatGptModels() {
    const selectEl = $("chatgpt-model-select");
    const statusEl = $("chatgpt-auth-status");
    selectEl.innerHTML = '<option value="">正在拉取账号可用模型...</option>';
    const resp = await chrome.runtime.sendMessage({ type: "CHATGPT_LIST_MODELS" }).catch(() => null);
    if (!resp || !resp.ok) {
      selectEl.innerHTML = '<option value="">拉取失败，请确认已登录并授权</option>';
      statusEl.textContent = `拉取模型失败：${resp?.error || "未知错误"}`;
      statusEl.style.color = "#ff8787";
      return;
    }
    const models = resp.models || [];
    if (models.length === 0) {
      selectEl.innerHTML = '<option value="">未返回可用模型列表，可直接在上方手动填写模型名</option>';
      return;
    }
    selectEl.innerHTML = '<option value="">-- 请选择模型 --</option>';
    models.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.slug;
      opt.textContent = `${m.displayName} (${m.slug})`;
      selectEl.appendChild(opt);
    });
    const currentModel = $("llm-model").value.trim();
    if (models.some((m) => m.slug === currentModel)) {
      selectEl.value = currentModel;
    } else if (models[0]) {
      selectEl.value = models[0].slug;
      $("llm-model").value = models[0].slug;
    }
  }

  function toggleSttVisibility() {
    $("stt-config-group").style.display =
      $("voice-mode").value === "stt_api" ? "block" : "none";
  }

  const DEFAULT_ROBIN_MAP = {
    neutral: "assets/robin/idle.png",
    happy: "assets/robin/cheer.png",
    surprised: "assets/robin/jump.png",
    speechless: "assets/robin/sit.png",
    touched: "assets/robin/sing.png",
    thinking: "assets/robin/wave.png"
  };

  function renderAvatarGrid() {
    const grid = $("avatar-grid");
    grid.innerHTML = "";
    AC.EMOTIONS.forEach((emo) => {
      const card = document.createElement("div");
      card.className = "avatar-item";

      const defaultRel = DEFAULT_ROBIN_MAP[emo.id] || `assets/avatars/${emo.id}.svg`;
      const img = document.createElement("img");
      img.src =
        customImagesDraft[emo.id] ||
        chrome.runtime.getURL(defaultRel);
      img.alt = emo.label;

      const label = document.createElement("div");
      label.className = "label";
      label.textContent = `${emo.label} (${emo.id})`;

      const fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.accept = "image/*";
      fileInput.style.display = "none";
      fileInput.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const dataUrl = await compressAvatarImage(file, 360);
        customImagesDraft[emo.id] = dataUrl;
        img.src = dataUrl;
      });

      const btnRow = document.createElement("div");
      btnRow.className = "mini-btns";

      const uploadBtn = document.createElement("button");
      uploadBtn.type = "button";
      uploadBtn.textContent = "上传替换";
      uploadBtn.addEventListener("click", () => fileInput.click());

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.textContent = "恢复默认";
      resetBtn.addEventListener("click", () => {
        customImagesDraft[emo.id] = "";
        img.src = chrome.runtime.getURL(defaultRel);
      });

      btnRow.append(uploadBtn, resetBtn);
      card.append(img, label, btnRow, fileInput);
      grid.appendChild(card);
    });
  }

  function compressAvatarImage(file, maxSide) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const image = new Image();
        image.onload = () => {
          const ratio = Math.min(1, maxSide / Math.max(image.width, image.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(image.width * ratio);
          canvas.height = Math.round(image.height * ratio);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/png"));
        };
        image.onerror = reject;
        image.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function collectForm() {
    return {
      llm: {
        provider: $("llm-provider").value,
        baseUrl: $("llm-base-url").value.trim(),
        apiKey: $("llm-api-key").value.trim(),
        model: $("llm-model").value.trim(),
        maxTokens: Number($("llm-max-tokens").value) || 140,
        temperature: Number($("llm-temperature").value) || 0.75
      },
      prompt: {
        personaPreset: $("persona-preset").value,
        personaPrompt: $("persona-prompt").value.trim(),
        behaviorRules: $("behavior-rules").value.trim() || AC.DEFAULT_BEHAVIOR_RULES,
        chattiness: $("prompt-chattiness").value,
        watchIntervalSec: Number($("watch-interval").value) || 25,
        cooldownSec: Number($("cooldown-sec").value) || 45
      },
      voice: {
        mode: $("voice-mode").value,
        lang: $("voice-lang").value.trim() || "zh-CN",
        sttBaseUrl: $("stt-base-url").value.trim(),
        sttApiKey: $("stt-api-key").value.trim(),
        sttModel: $("stt-model").value.trim(),
        vadThreshold: Number($("vad-threshold").value) || 0.025,
        vadSilenceMs: Number($("vad-silence").value) || 1100
      },
      avatar: {
        name: $("avatar-name").value.trim() || "番搭子",
        scale: Number($("avatar-scale").value) || 1,
        bubbleDurationMs: Number($("bubble-duration").value) || 7500,
        customImages: customImagesDraft
      }
    };
  }

  // 一键填入 LLM 预设
  document.querySelectorAll("[data-llm-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = LLM_PRESETS[btn.dataset.llmPreset];
      if (!preset) return;
      $("llm-provider").value = preset.provider;
      $("llm-base-url").value = preset.baseUrl;
      $("llm-model").value = preset.model;
      toggleProviderVisibility();
      if (preset.provider === "chatgpt_oauth") {
        refreshChatGptAuthUI();
      }
    });
  });

  $("llm-provider").addEventListener("change", () => {
    toggleProviderVisibility();
    if ($("llm-provider").value === "chatgpt_oauth") {
      refreshChatGptAuthUI();
    }
  });

  $("btn-chatgpt-signin").addEventListener("click", async () => {
    const statusEl = $("chatgpt-auth-status");
    statusEl.textContent = "已打开 OpenAI 官方登录页，请在浏览器新标签页中完成登录并勾选套餐权限...";
    statusEl.style.color = "#d0ebff";
    const resp = await chrome.runtime.sendMessage({ type: "CHATGPT_SIGN_IN" }).catch((e) => ({
      ok: false,
      error: e.message
    }));
    if (resp && resp.ok) {
      await refreshChatGptAuthUI();
      await loadChatGptModels();
    } else {
      statusEl.textContent = `登录失败：${resp?.error || "未知错误"}`;
      statusEl.style.color = "#ff8787";
    }
  });

  $("btn-chatgpt-models").addEventListener("click", () => {
    loadChatGptModels();
  });

  $("btn-chatgpt-signout").addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "CHATGPT_SIGN_OUT" }).catch(() => null);
    $("chatgpt-model-select").innerHTML = '<option value="">-- 登录后点击“刷新可用模型”加载 --</option>';
    await refreshChatGptAuthUI();
  });

  $("chatgpt-model-select").addEventListener("change", () => {
    const slug = $("chatgpt-model-select").value;
    if (slug) {
      $("llm-model").value = slug;
    }
  });

  personaSelect.addEventListener("change", () => {
    const found = AC.PERSONA_PRESETS.find((p) => p.id === personaSelect.value);
    if (found) {
      $("persona-prompt").value = found.prompt;
    }
  });

  $("persona-prompt").addEventListener("input", () => {
    personaSelect.value = "custom";
  });

  $("prompt-chattiness").addEventListener("change", () => {
    const profile = AC.CHATTINESS_PROFILES[$("prompt-chattiness").value];
    if (profile) {
      $("watch-interval").value = profile.intervalSec;
      $("cooldown-sec").value = profile.cooldownSec;
    }
  });

  $("voice-mode").addEventListener("change", toggleSttVisibility);

  $("btn-reset-rules").addEventListener("click", () => {
    $("behavior-rules").value = AC.DEFAULT_BEHAVIOR_RULES;
  });

  $("btn-save").addEventListener("click", async () => {
    const data = collectForm();
    currentSettings = await AC.saveSettings(data);
    const toast = $("save-toast");
    toast.textContent = "已保存 ✓";
    setTimeout(() => {
      toast.textContent = "";
    }, 2500);
  });

  $("btn-test-llm").addEventListener("click", async () => {
    const resultEl = $("test-result");
    resultEl.textContent = "正在测试连接...";
    resultEl.style.color = "#b8b8d0";
    const data = collectForm();
    const resp = await chrome.runtime.sendMessage({
      type: "TEST_LLM",
      payload: { llm: data.llm }
    });
    if (resp && resp.ok) {
      resultEl.textContent = `连接成功！模型回复：${resp.rawText.slice(0, 60)}`;
      resultEl.style.color = "#8ce99a";
    } else {
      resultEl.textContent = `连接失败：${resp?.error || "未知错误"}`;
      resultEl.style.color = "#ff8787";
    }
  });

  fillForm(currentSettings);
})();
