(async function () {
  const AC = window.AnimeCompanion;
  const $ = (id) => document.getElementById(id);

  const LLM_PRESETS = {
    zhipu: {
      provider: "openai",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-4v-flash"
    },
    gemini: {
      provider: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash"
    },
    siliconflow: {
      provider: "openai",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "Qwen/Qwen2.5-VL-7B-Instruct"
    },
    openai: {
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini"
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

    toggleSttVisibility();
    renderAvatarGrid();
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
    });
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
