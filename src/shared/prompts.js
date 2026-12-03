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
  function buildOutputProtocolLayer(triggerType, sceneTag) {
    let speakRule = "";
    if (triggerType === "user") {
      speakRule =
        "因为用户刚刚主动对你说话，speak 必须为 true，请直接自然回应用户（如果用户在问剧情或没看懂，请认真讲清楚）。";
    } else if (sceneTag === "action_intense" || sceneTag === "danmaku_burst") {
      speakRule =
        "当前正处于高能/打戏/弹幕爆发时刻，请优先开口（speak: true），用 4~14 字发出像真人一样的短促感叹，绝不长篇大论。";
    } else {
      speakRule =
        "只要有新台词、人物情绪变化、剧情推进或槽点，请自然开口（speak: true）；只有画面完全静止/过场/片尾或与刚聊过的内容高度重复时才返回 speak: false。";
    }

    return [
      "【输出格式协议（严格遵守）】",
      "你必须只输出一个合法 JSON 对象，不要附加任何 Markdown 代码块或多余说明：",
      '{"speak": true, "emotion": "neutral", "text": "你的台词", "story_note": ""}',
      "- emotion 只能从以下 6 个值中选择：neutral, happy, surprised, speechless, touched, thinking。",
      "- story_note（可选，不超过 24 字）：仅当画面/台词出现了新的剧情推进、关键人物、设定或伏笔时，用一句简短客观笔记记录下来，帮助你自己记住整集完整剧情；没有新进展时留空字符串。",
      `- ${speakRule}`
    ].join("\n");
  }

  /**
   * 分层组装 System Prompt：
   * Layer 1: 底层看番行为约束层（禁机械复述、按场景自适应长短、去 AI 味）
   * Layer 2: 发言节奏层
   * Layer 3: 用户自定义人设层
   * Layer 4: 结构化输出与剧情笔记协议层
   */
  function buildSystemPrompt(settings, triggerType, sceneTag = "normal_plot") {
    const promptCfg = (settings && settings.prompt) || {};
    const behaviorRules =
      (promptCfg.behaviorRules && promptCfg.behaviorRules.trim()) ||
      (AC.DEFAULT_BEHAVIOR_RULES || "");
    const chattinessKey = promptCfg.chattiness || "normal";
    const profile =
      (AC.CHATTINESS_PROFILES && AC.CHATTINESS_PROFILES[chattinessKey]) || {
        ruleHint: "像真朋友一起追番一样自然反应，有剧情推进或槽点就随口聊一句。"
      };
    const persona =
      (promptCfg.personaPrompt && promptCfg.personaPrompt.trim()) ||
      "你是陪用户一起看番、聪明幽默的好朋友。";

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
      buildOutputProtocolLayer(triggerType, sceneTag)
    ];

    return sections.join("\n");
  }

  /**
   * 组装本次请求的动态上下文文本（剧情脉络 + 场景雷达 + 2x2 关键帧说明 + 字幕/弹幕 + 对话滑窗）
   */
  function buildUserTurnText(context) {
    const {
      triggerType = "watch", // "watch" | "user"
      sceneTag = "normal_plot", // "action_intense" | "danmaku_burst" | "normal_plot"
      userMessage = "",
      pageTitle = "",
      pageDescription = "",
      videoTimeText = "",
      frameCount = 1,
      recentSubtitles = [],
      recentDanmaku = [],
      storyMemory = [],
      recentHistory = []
    } = context || {};

    const lines = [];
    if (pageTitle) lines.push(`当前视频/番剧：${pageTitle}`);
    if (pageDescription) lines.push(`简介参考：${pageDescription}`);
    if (videoTimeText) lines.push(`当前进度：${videoTimeText}`);

    if (storyMemory.length > 0) {
      lines.push("【本集已发生的剧情脉络（请结合前文理解当前画面）】");
      storyMemory.slice(-10).forEach((note) => {
        const tag = note.videoTime ? `[${note.videoTime}] ` : "";
        lines.push(`- ${tag}${note.text}`);
      });
    }

    if (frameCount > 1) {
      lines.push(
        `附图说明：这是一张按时间先后顺序排列的 ${frameCount} 格关键帧网格（#1 最早，#${frameCount} 是此刻最新画面），请观察人物动作变化、表情反差和画面底部的字幕台词。`
      );
    } else {
      lines.push("附图说明：这是此刻正在播放的视频画面，请注意人物表情、动作和底部字幕文字。");
    }

    if (sceneTag === "action_intense") {
      lines.push("【场景信号：激烈打戏 / 快速切镜中】请不要发表长篇演讲，用极短促的真人感叹（4~14字）回应这波对抗/动作即可！");
    } else if (sceneTag === "danmaku_burst") {
      lines.push("【场景信号：弹幕高能爆发】观众反应非常热烈，请抓住笑点、反转或名场面自然接梗！");
    }

    if (recentSubtitles.length > 0) {
      lines.push(`刚捕获的网页字幕台词：${recentSubtitles.slice(-5).join(" / ")}`);
    }

    if (recentDanmaku.length > 0) {
      lines.push(`当前飘过的有效弹幕：${recentDanmaku.slice(-7).join(" | ")}`);
    }

    if (recentHistory.length > 0) {
      lines.push("最近刚聊过的几句（不要复读相同的吐槽）：");
      recentHistory.slice(-6).forEach((item) => {
        const who = item.role === "user" ? "用户" : "你";
        const tag = item.videoTime ? `[${item.videoTime}] ` : "";
        lines.push(`- ${tag}${who}：${item.text}`);
      });
    }

    if (triggerType === "user") {
      lines.push(`用户刚刚对你说：“${userMessage}”`);
      lines.push(
        "请结合本集剧情脉络、附图和字幕直接回应用户。如果用户只是随口聊就轻快接话；如果用户问剧情或表示没看懂，请清晰自然地帮用户讲明白前因后果。"
      );
    } else {
      lines.push(
        "请结合本集剧情脉络和附图，像聪明朋友一样给出自然的反应（吐槽、感叹、推理或联系前文伏笔，严禁机械复述画面）；如有新剧情进展顺手记一句 story_note。"
      );
    }

    return lines.join("\n");
  }

  /**
   * 健壮解析模型返回：提取 speak, emotion, text, storyNote
   */
  function parseCompanionResponse(rawText, triggerType) {
    const fallback = {
      speak: false,
      emotion: "neutral",
      text: "",
      storyNote: ""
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
      const storyNote =
        typeof parsed.story_note === "string" ? parsed.story_note.trim().slice(0, 60) : "";
      const explicitSpeak =
        typeof parsed.speak === "boolean" ? parsed.speak : Boolean(text);
      const speak = triggerType === "user" ? Boolean(text) : explicitSpeak && Boolean(text);
      return { speak, emotion, text: speak ? text : "", storyNote };
    }

    if (/\[?SILENT\]?|保持沉默|无话可说/i.test(cleaned) && triggerType !== "user") {
      return fallback;
    }

    const shortText = cleaned.replace(/\s+/g, " ").slice(0, 180);
    return {
      speak: Boolean(shortText),
      emotion: "neutral",
      text: shortText,
      storyNote: ""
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
