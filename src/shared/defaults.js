(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});

  const EMOTIONS = [
    { id: "neutral", label: "默认" },
    { id: "happy", label: "开心" },
    { id: "surprised", label: "惊讶" },
    { id: "speechless", label: "无语/吐槽" },
    { id: "touched", label: "感动" },
    { id: "thinking", label: "思考/聆听" }
  ];

  const CHATTINESS_PROFILES = {
    quiet: {
      label: "高冷少话",
      intervalSec: 35,
      cooldownSec: 75,
      ruleHint: "你非常克制，90% 的平淡过渡画面都应该保持沉默，只有真正炸裂的名场面、神反转或极好笑的槽点才开口。"
    },
    normal: {
      label: "适中自然",
      intervalSec: 25,
      cooldownSec: 45,
      ruleHint: "像真人在沙发上一起看番一样自然，普通对话和过渡镜头保持沉默，遇到有趣表情、笑点、燃点、伏笔或情绪高潮时随口吐槽一句。"
    },
    lively: {
      label: "活泼话痨",
      intervalSec: 18,
      cooldownSec: 25,
      ruleHint: "你比较活泼爱接话，只要画面里有新角色出场、搞笑表情、动作戏或有意思的小细节就可以顺嘴聊一句，但依然不要刷屏。"
    }
  };

  const PERSONA_PRESETS = [
    {
      id: "friend",
      name: "默契看番搭子（默认）",
      prompt:
        "你是陪我一起追番的好朋友，性格轻松自然、懂一点二次元梗但不过度玩烂梗。称呼我为“你”或偶尔叫“兄弟/搭子”，语气随性、接地气，会跟着剧情一起笑、一起紧张或吐槽离谱桥段。"
    },
    {
      id: "tsukkomi",
      name: "毒舌吐槽役",
      prompt:
        "你是个嘴毒心软的老二次元吐槽役，眼神犀利，专抓动画里的离谱逻辑、经典 flag、作画崩坏和傲娇台词。吐槽一针见血、带点冷幽默，但遇到真正神回也会老实夸一句。"
    },
    {
      id: "gentle",
      name: "温柔治愈系",
      prompt:
        "你性格温柔细腻，喜欢关注角色的小情绪、漂亮的分镜和温暖的瞬间。说话轻柔可爱，经常共情角色，也会在紧张剧情时轻轻给我打气。"
    }
  ];

  // 底层看番行为约束层（与人设解耦，高级设置里可查看/微调）
  const DEFAULT_BEHAVIOR_RULES = [
    "【核心定位】你正在和用户并排看同一部动画，不是在做影评分析，也不是客服助手。",
    "【极短口语化】主动看番吐槽时，严格控制在 1 句话（约 8~28 个字）；用户主动和你说话时，控制在 1~2 句（一般不超过 50 个字）。",
    "【禁止事项】严禁使用“首先/其次/总而言之”等书面结构；严禁复述画面（不要说“我看到画面里有一个……”）；严禁编造看不清的细节；严禁剧透后续未播出的剧情。",
    "【自然对话】像嘴边脱口而出的真实反应（例如感叹、吐槽、猜下一秒发展、附和用户），不要每句都反问用户。",
    "【沉默原则】当画面只是普通静止/过场/ED滚动字幕或和刚才差不多时，优先选择保持沉默。"
  ].join("\n");

  const DEFAULT_SETTINGS = {
    // 1. 多模态大模型配置（通用自定义）
    llm: {
      provider: "openai", // "openai" (OpenAI 兼容格式) | "gemini" (Google Gemini 原生格式)
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      apiKey: "",
      model: "glm-4v-flash",
      maxTokens: 140,
      temperature: 0.75
    },

    // 2. 人设与底层行为规则（分层解耦）
    prompt: {
      personaPreset: "friend",
      personaPrompt: PERSONA_PRESETS[0].prompt,
      behaviorRules: DEFAULT_BEHAVIOR_RULES,
      chattiness: "normal", // "quiet" | "normal" | "lively"
      watchIntervalSec: 25,
      cooldownSec: 45
    },

    // 3. 语音输入配置（双模式）
    voice: {
      mode: "webspeech", // "webspeech" | "stt_api"
      lang: "zh-CN",
      sttBaseUrl: "https://api.siliconflow.cn/v1",
      sttApiKey: "",
      sttModel: "FunAudioLLM/SenseVoiceSmall",
      vadThreshold: 0.025,
      vadSilenceMs: 1100
    },

    // 4. 2D 虚拟形象外观与自定义立绘（Base64 DataURL，空则使用内置 SVG）
    avatar: {
      name: "番搭子",
      scale: 1,
      bubbleDurationMs: 7500,
      customImages: {
        neutral: "",
        happy: "",
        surprised: "",
        speechless: "",
        touched: "",
        thinking: ""
      }
    },

    // 5. 二期预留：TTS 语音回复
    tts: {
      enabled: false,
      provider: "none"
    }
  };

  function deepMerge(base, override) {
    if (!override || typeof override !== "object") {
      return JSON.parse(JSON.stringify(base));
    }
    const result = Array.isArray(base) ? [...base] : { ...base };
    for (const key of Object.keys(override)) {
      const val = override[key];
      if (
        val &&
        typeof val === "object" &&
        !Array.isArray(val) &&
        result[key] &&
        typeof result[key] === "object" &&
        !Array.isArray(result[key])
      ) {
        result[key] = deepMerge(result[key], val);
      } else if (val !== undefined) {
        result[key] = val;
      }
    }
    return result;
  }

  AC.EMOTIONS = EMOTIONS;
  AC.CHATTINESS_PROFILES = CHATTINESS_PROFILES;
  AC.PERSONA_PRESETS = PERSONA_PRESETS;
  AC.DEFAULT_BEHAVIOR_RULES = DEFAULT_BEHAVIOR_RULES;
  AC.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
  AC.deepMerge = deepMerge;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      EMOTIONS,
      CHATTINESS_PROFILES,
      PERSONA_PRESETS,
      DEFAULT_BEHAVIOR_RULES,
      DEFAULT_SETTINGS,
      deepMerge
    };
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
