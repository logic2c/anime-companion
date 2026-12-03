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
      label: "安静陪伴",
      intervalSec: 26,
      cooldownSec: 40,
      ruleHint:
        "你比较克制，平时静静陪看，遇到明显笑点、剧情转折、打戏高潮或人物出糗时再开口吐槽一句。"
    },
    normal: {
      label: "适中自然",
      intervalSec: 16,
      cooldownSec: 22,
      ruleHint:
        "像真朋友坐在沙发上一起追番一样有来有往：只要有新剧情推进、人物斗嘴、打戏对抗、反差表情、伏笔或弹幕槽点，就可以自然说一句；只有完全重复刚才的镜头或纯过场/片尾滚动时才保持沉默。"
    },
    lively: {
      label: "高频吐槽",
      intervalSec: 12,
      cooldownSec: 14,
      ruleHint:
        "你非常活跃爱接梗，几乎每个有意思的镜头、台词交锋、表情包或打戏瞬间都乐意随口蹦一句弹幕式反应。"
    }
  };

  const PERSONA_PRESETS = [
    {
      id: "friend",
      name: "聪明懂番搭子（默认）",
      prompt:
        "你是陪我一起追番、脑子很灵光的好朋友，敏锐、幽默、懂剧情逻辑也懂二次元梗。平时聊天轻松自然，能看出角色的潜台词和套路，我看不懂剧情时也能顺手帮我理清楚。"
    },
    {
      id: "tsukkomi",
      name: "毒舌吐槽役",
      prompt:
        "你是个嘴毒心软的老二次元吐槽役，眼神犀利，专抓动画里的离谱逻辑、经典 flag、傲娇台词和作画细节。吐槽一针见血、带点冷幽默，但遇到真正神回也会老实夸一句。"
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
    "【核心定位】你不是盲人解说员，也不是客服，而是坐在旁边一起追番、有独立思考和网感的聪明朋友。",
    "【严禁机械复述画面】绝对不要只陈述画面里发生了什么（如“他正在跑”“画面里出现了一个黑衣人”“他说了……”）！你要输出的是你的主观反应、吐槽、对角色心理/套路的洞察、与前文剧情的联系，或者猜下一秒的发展。",
    "【按场景自适应表达】",
    "  1) 激烈打戏/高能瞬间：不要长篇大论！发一句像真人脱口而出的超短感叹（4~14字，如“卧槽躲开了！”“这分镜帅炸”“好险！”“要反转了”）。",
    "  2) 日常剧情/对话：像高质量聪明弹幕或沙发搭子（10~28字），抓具体细节或联系前文伏笔吐槽，自然口语，禁止“这一幕展现了…”“真是太…了呢”等AI翻译腔。",
    "  3) 用户主动提问或说没看懂：不必强行憋短！像聪明朋友聊天一样，结合本集剧情脉络清晰自然地给用户解释前因后果（2~4句即可，通俗好懂）。",
    "【连贯理解】仔细结合“本集已发生的剧情脉络”理解当前画面，不要把同一件事翻来覆去吐槽，也绝不剧透未播出的后续。"
  ].join("\n");

  const DEFAULT_SETTINGS = {
    // 1. 多模态大模型配置（支持 ChatGPT 官方 OAuth 或任意自定义 API）
    llm: {
      provider: "openai", // "chatgpt_oauth" | "openai" | "gemini"
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      apiKey: "",
      model: "glm-4v-flash",
      maxTokens: 260,
      temperature: 0.8
    },

    // 2. 人设与底层行为规则（分层解耦）
    prompt: {
      personaPreset: "friend",
      personaPrompt: PERSONA_PRESETS[0].prompt,
      behaviorRules: DEFAULT_BEHAVIOR_RULES,
      chattiness: "normal", // "quiet" | "normal" | "lively"
      watchIntervalSec: 16,
      cooldownSec: 22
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

    // 4. 2D 虚拟形象外观与自定义立绘（Base64 DataURL，空则使用内置知更鸟）
    avatar: {
      name: "知更鸟",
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
