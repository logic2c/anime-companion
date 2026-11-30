(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});
  const VALID_EMOTIONS = new Set([
    "neutral",
    "happy",
    "surprised",
    "speechless",
    "touched",
    "thinking"
  ]);

  // 输出协议层：完全由程序内置维护，与用户人设隔离
  function buildOutputProtocolLayer(triggerType) {
    const speakRule =
      triggerType === "user"
        ? "因为用户刚刚主动对你说话，speak 必须为 true，请直接自然回应用户。"
        : "如果当前画面平淡、没有明显槽点或和刚聊过的内容重复，请务必返回 speak: false 且 text 为空字符串。";

    return [
      "【输出格式协议（严格遵守）】",
      "你必须只输出一个合法 JSON 对象，不要附加任何 Markdown 代码块或多余说明，格式如下：",
      '{"speak": true, "emotion": "neutral", "text": "你的台词"}',
      "emotion 只能从以下 6 个值中选择一个：neutral, happy, surprised, speechless, touched, thinking。",
      speakRule
    ].join("\n");
  }

  /**
   * 分层组装 System Prompt：
   * Layer 1: 底层看番行为约束层（短句口语化、防小作文、不复述画面、防剧透）
   * Layer 2: 话痨/沉默节奏层（根据 chattiness 动态注入）
   * Layer 3: 用户自定义人设层（性格、口癖、称呼）
   * Layer 4: 结构化输出协议层（JSON 规范）
   */
  function buildSystemPrompt(settings, triggerType) {
    const promptCfg = (settings && settings.prompt) || {};
    const behaviorRules =
      (promptCfg.behaviorRules && promptCfg.behaviorRules.trim()) ||
      (AC.DEFAULT_BEHAVIOR_RULES || "");
    const chattinessKey = promptCfg.chattiness || "normal";
    const profile =
      (AC.CHATTINESS_PROFILES && AC.CHATTINESS_PROFILES[chattinessKey]) || {
        ruleHint: "普通画面保持沉默，高能或有趣瞬间简短吐槽一句。"
      };
    const persona =
      (promptCfg.personaPrompt && promptCfg.personaPrompt.trim()) ||
      "你是陪用户一起看番的好朋友，自然随性。";

    const sections = [
      "=== 1. 看番行为规范 ===",
      behaviorRules,
      "",
      "=== 2. 发言节奏偏好 ===",
      profile.ruleHint,
      "",
      "=== 3. 你的角色人设 ===",
      persona,
      "",
      "=== 4. 输出协议 ===",
      buildOutputProtocolLayer(triggerType)
    ];

    return sections.join("\n");
  }

  /**
   * 组装本次请求的动态上下文文本（配合视频截帧/连环画一起发送）
   */
  function buildUserTurnText(context) {
    const {
      triggerType = "watch", // "watch" | "user"
      userMessage = "",
      pageTitle = "",
      pageDescription = "",
      videoTimeText = "",
      frameCount = 1,
      recentSubtitles = [],
      recentDanmaku = [],
      recentHistory = []
    } = context || {};

    const lines = [];
    if (pageTitle) lines.push(`当前视频/番剧：${pageTitle}`);
    if (pageDescription) lines.push(`简介参考：${pageDescription}`);
    if (videoTimeText) lines.push(`当前进度：${videoTimeText}`);

    if (frameCount > 1) {
      lines.push(
        `附图说明：这是一张按时间从左到右排列的 ${frameCount} 格连续画面（#1 最早，#${frameCount} 是此刻最新画面），请注意动作和表情变化，以及画面底部的字幕文字。`
      );
    } else {
      lines.push("附图说明：这是此刻正在播放的视频画面，请注意人物表情、动作以及画面底部可能出现的字幕文字。");
    }

    if (recentSubtitles.length > 0) {
      lines.push(`刚捕获的网页字幕台词：${recentSubtitles.slice(-4).join(" / ")}`);
    }

    if (recentDanmaku.length > 0) {
      lines.push(`当前飘过的弹幕氛围：${recentDanmaku.slice(-6).join(" | ")}`);
    }

    if (recentHistory.length > 0) {
      lines.push("最近刚聊过的几句（避免重复吐槽同一件事）：");
      recentHistory.slice(-6).forEach((item) => {
        const who = item.role === "user" ? "用户" : "你";
        const tag = item.videoTime ? `[${item.videoTime}] ` : "";
        lines.push(`- ${tag}${who}：${item.text}`);
      });
    }

    if (triggerType === "user") {
      lines.push(`用户刚刚对你说：“${userMessage}”`);
      lines.push("请结合附图、字幕/弹幕上下文，用像真人朋友一样的简短口语直接回应用户。");
    } else {
      lines.push(
        "请看附图和上下文：如果这几秒有明显笑点、槽点、反转、高能或情绪点，抓一个具体细节随口说一句超短的话；如果只是普通平淡画面，务必返回 speak: false 保持沉默。"
      );
    }

    return lines.join("\n");
  }

  /**
   * 健壮解析模型返回：容忍 Markdown 代码块、前后废话与轻微格式偏移
   */
  function parseCompanionResponse(rawText, triggerType) {
    const fallback = {
      speak: false,
      emotion: "neutral",
      text: ""
    };

    if (!rawText || typeof rawText !== "string") {
      return fallback;
    }

    const cleaned = rawText
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    let parsed = null;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      const start = cleaned.indexOf("{");
      const end = cleaned.lastIndexOf("}");
      if (start !== -1 && end > start) {
        try {
          parsed = JSON.parse(cleaned.slice(start, end + 1));
        } catch {
          parsed = null;
        }
      }
    }

    if (parsed && typeof parsed === "object") {
      const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
      const emotion = VALID_EMOTIONS.has(parsed.emotion) ? parsed.emotion : "neutral";
      const explicitSpeak =
        typeof parsed.speak === "boolean" ? parsed.speak : Boolean(text);
      const speak = triggerType === "user" ? Boolean(text) : explicitSpeak && Boolean(text);
      return { speak, emotion, text: speak ? text : "" };
    }

    // 兜底：模型未按 JSON 输出时
    if (/\[?SILENT\]?|保持沉默|无话可说/i.test(cleaned) && triggerType !== "user") {
      return fallback;
    }

    const shortText = cleaned.replace(/\s+/g, " ").slice(0, 90);
    return {
      speak: Boolean(shortText),
      emotion: "neutral",
      text: shortText
    };
  }

  AC.buildSystemPrompt = buildSystemPrompt;
  AC.buildUserTurnText = buildUserTurnText;
  AC.parseCompanionResponse = parseCompanionResponse;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      buildSystemPrompt,
      buildUserTurnText,
      parseCompanionResponse
    };
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
