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

  function buildOutputProtocolLayer(triggerType, sceneTag) {
    let speakRule = "";
    if (triggerType === "user") {
      speakRule =
        "因为用户刚刚主动对你说话，speak 必须为 true，请直接自然回应用户（如果用户在问剧情或没看懂，请认真结合前文线索讲清楚；如果缺少确凿前文证据，请坦诚说“目前信息还不够确定”，绝不编造）。";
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
      "- story_note（可选，不超过 24 字）：仅当画面或字幕台词中出现了【已确认的新剧情事实/人物关系/动机/关键伏笔】时记一句客观笔记；严禁把弹幕观众的猜测写入 story_note；没有新事实则留空字符串。",
      `- ${speakRule}`
    ].join("\n");
  }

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

  function buildUserTurnText(context) {
    const {
      triggerType = "watch", // "watch" | "user"
      sceneTag = "normal_plot", // "action_intense" | "danmaku_burst" | "normal_plot"
      userMessage = "",
      pageTitle = "",
      pageDescription = "",
      videoTimeText = "",
      frameCount = 1,
      hasImage = true,
      earlyArc = "",
      storyMemory = [],
      recalledClues = [],
      recentSubtitles = [],
      recentDanmaku = [],
      recentHistory = []
    } = context || {};

    const lines = [];
    if (pageTitle) lines.push(`当前视频/番剧：${pageTitle}`);
    if (pageDescription) lines.push(`简介参考：${pageDescription}`);
    if (videoTimeText) lines.push(`当前进度：${videoTimeText}`);

    if (earlyArc) {
      lines.push(`【本集前半段脉络摘要（事实参考）】${earlyArc}`);
    }

    if (storyMemory.length > 0) {
      lines.push("【本集近期剧情事实（请结合前文理解当前画面）】");
      storyMemory.slice(-8).forEach((note) => {
        const tag = note.videoTime ? `[${note.videoTime}] ` : "";
        lines.push(`- ${tag}${note.text}`);
      });
    }

    if (recalledClues.length > 0) {
      lines.push("【与当前提问相关的早期线索证据】");
      recalledClues.forEach((clue) => lines.push(`- ${clue}`));
    }

    if (hasImage) {
      if (frameCount > 1) {
        lines.push(
          `附图说明：这是一张按时间先后顺序排列的 ${frameCount} 格关键帧网格（#1 最早，#${frameCount} 是此刻最新画面），请观察人物动作变化、表情反差和画面底部的字幕台词。`
        );
      } else {
        lines.push("附图说明：这是此刻正在播放的视频画面，请注意人物表情、动作和底部字幕文字。");
      }
    } else {
      lines.push("说明：当前未附带视频截图，请基于已有剧情脉络、字幕与对话上下文回复。");
    }

    // 关键修复（ISS-6）：仅对自动看番注入短促感叹指令；用户主动提问时只把场景当作背景信息
    if (triggerType === "watch") {
      if (sceneTag === "action_intense") {
        lines.push(
          "【场景信号：激烈打戏 / 快速切镜中】请不要发表长篇演讲，用极短促的真人感叹（4~14字）回应这波对抗/动作即可！"
        );
      } else if (sceneTag === "danmaku_burst") {
        lines.push(
          "【场景信号：弹幕高能爆发】观众反应非常热烈，请抓住笑点、反转或名场面自然接梗（4~16字）！"
        );
      }
    } else if (sceneTag === "action_intense") {
      lines.push("【当前背景】视频此刻正在激烈打戏/快切中。");
    } else if (sceneTag === "danmaku_burst") {
      lines.push("【当前背景】视频此刻弹幕反应热烈。");
    }

    if (recentSubtitles.length > 0) {
      lines.push(`【已确认网页字幕台词】${recentSubtitles.slice(-5).join(" / ")}`);
    }

    if (recentDanmaku.length > 0) {
      lines.push(
        `【观众弹幕氛围（仅供感受梗与情绪，属于观众猜测，不可当剧情事实写入 story_note）】${recentDanmaku
          .slice(-7)
          .join(" | ")}`
      );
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
        "请结合本集剧情事实、早期线索、附图与字幕直接回应用户。如果用户只是随口聊就轻快接话；如果用户问剧情或表示没看懂，请清晰自然地讲明白前因后果；如前文证据不足请如实说明不确定。"
      );
    } else {
      lines.push(
        "请结合本集剧情脉络和附图，像聪明朋友一样给出自然的反应（吐槽、感叹、推理或联系前文伏笔，严禁机械复述画面）；如有已确认的新剧情事实顺手记一句 story_note。"
      );
    }

    return lines.join("\n");
  }

  function clampActionText(text) {
    const clean = String(text || "").trim();
    if (clean.length <= 22) return clean;
    // 打戏模式下过长发言截取第一句短感叹，防止变成小作文
    const firstSentence = clean.split(/[。！？!?\n]/).find((s) => s.trim().length >= 2);
    if (firstSentence && firstSentence.trim().length <= 22) {
      return firstSentence.trim() + "！";
    }
    return clean.slice(0, 20);
  }

  function extractFromBrokenJson(cleaned) {
    const speakMatch = cleaned.match(/"speak"\s*:\s*(true|false)/i);
    const emoMatch = cleaned.match(/"emotion"\s*:\s*"([a-z_]+)"/i);
    const textMatch = cleaned.match(/"text"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/);
    const noteMatch = cleaned.match(/"story_note"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/);

    if (!speakMatch && !textMatch) return null;

    const unescape = (s) =>
      String(s || "")
        .replace(/\\n/g, " ")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .trim();

    return {
      speak: speakMatch ? speakMatch[1].toLowerCase() === "true" : undefined,
      emotion: emoMatch ? emoMatch[1] : "neutral",
      text: textMatch ? unescape(textMatch[1]) : "",
      story_note: noteMatch ? unescape(noteMatch[1]) : ""
    };
  }

  /**
   * 健壮解析模型返回：
   * - 容忍 Markdown 代码块与前后杂文
   * - 安全处理截断/损坏的 JSON，绝不把原始 JSON 字符弹给用户
   * - 按触发类型与场景做长度兜底（保护打戏短感叹）
   */
  function parseCompanionResponse(rawText, triggerType = "watch", sceneTag = "normal_plot") {
    const invalidFallback = {
      valid: false,
      speak: false,
      emotion: "neutral",
      text: "",
      storyNote: ""
    };

    if (!rawText || typeof rawText !== "string") {
      return invalidFallback;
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
      if (!parsed && cleaned.includes("{")) {
        parsed = extractFromBrokenJson(cleaned);
      }
    }

    if (parsed && typeof parsed === "object") {
      let text = typeof parsed.text === "string" ? parsed.text.trim() : "";
      const emotion = VALID_EMOTIONS.has(parsed.emotion) ? parsed.emotion : "neutral";
      const storyNote =
        typeof parsed.story_note === "string" ? parsed.story_note.trim().slice(0, 60) : "";
      const explicitSpeak =
        typeof parsed.speak === "boolean" ? parsed.speak : Boolean(text);
      const speak = triggerType === "user" ? Boolean(text) : explicitSpeak && Boolean(text);

      // 明确区分有效发言、有效静默与无效响应（ISS-6）
      const isValidSilent = parsed.speak === false && triggerType !== "user";
      const isValid = speak || isValidSilent;

      if (speak && triggerType === "watch" && (sceneTag === "action_intense" || sceneTag === "danmaku_burst")) {
        text = clampActionText(text);
      }

      return { valid: isValid, speak, emotion, text: speak ? text : "", storyNote };
    }

    // 防止损坏的结构化 JSON 原文泄露到弹幕气泡，且标记 valid: false 保留重试机会
    if (/^\s*\{/.test(cleaned) || /"speak"\s*:|"story_note"\s*:/.test(cleaned)) {
      return invalidFallback;
    }

    if (/\[?SILENT\]?|保持沉默|无话可说/i.test(cleaned) && triggerType !== "user") {
      return { valid: true, speak: false, emotion: "neutral", text: "", storyNote: "" };
    }

    let plainText = cleaned.replace(/\s+/g, " ").trim();
    if (
      triggerType === "watch" &&
      (sceneTag === "action_intense" || sceneTag === "danmaku_burst")
    ) {
      plainText = clampActionText(plainText);
    } else if (triggerType === "watch") {
      plainText = plainText.slice(0, 60);
    } else {
      plainText = plainText.slice(0, 260);
    }

    return {
      valid: Boolean(plainText),
      speak: Boolean(plainText),
      emotion: "neutral",
      text: plainText,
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
