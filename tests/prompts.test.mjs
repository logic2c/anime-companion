import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const defaults = require("../src/shared/defaults.js");
const prompts = require("../src/shared/prompts.js");

test("buildSystemPrompt separates behavior rules, chattiness, persona, and protocol", () => {
  const settings = defaults.deepMerge(defaults.DEFAULT_SETTINGS, {
    prompt: {
      personaPrompt: "你是一只傲娇小猫娘，喜欢叫我主人。",
      chattiness: "quiet"
    }
  });

  const watchPrompt = prompts.buildSystemPrompt(settings, "watch", "normal_plot");
  assert.match(watchPrompt, /1\. 看番行为规范/);
  assert.match(watchPrompt, /2\. 发言节奏偏好/);
  assert.match(watchPrompt, /3\. 你的角色人设/);
  assert.match(watchPrompt, /傲娇小猫娘/);
  assert.match(watchPrompt, /4\. 输出协议/);
  assert.match(watchPrompt, /story_note/);

  const actionPrompt = prompts.buildSystemPrompt(settings, "watch", "action_intense");
  assert.match(actionPrompt, /4~14 字/);

  const userPrompt = prompts.buildSystemPrompt(settings, "user", "normal_plot");
  assert.match(userPrompt, /speak 必须为 true/);
});

test("parseCompanionResponse parses fenced JSON, story_note, and enforces valid emotion", () => {
  const raw =
    '```json\n{"speak": true, "emotion": "surprised", "text": "卧槽这波反转太狠了！", "story_note": "黑衣人临阵反水帮了开司"}\n```';
  const res = prompts.parseCompanionResponse(raw, "watch");
  assert.deepEqual(res, {
    speak: true,
    emotion: "surprised",
    text: "卧槽这波反转太狠了！",
    storyNote: "黑衣人临阵反水帮了开司"
  });

  const badEmotion = '{"speak": true, "emotion": "angry_unknown", "text": "笑死"}';
  const res2 = prompts.parseCompanionResponse(badEmotion, "watch");
  assert.equal(res2.emotion, "neutral");
  assert.equal(res2.speak, true);
  assert.equal(res2.storyNote, "");
});

test("parseCompanionResponse handles silent and plain text fallbacks", () => {
  const silentRes = prompts.parseCompanionResponse(
    '{"speak": false, "emotion": "neutral", "text": "", "story_note": "新角色出场"}',
    "watch"
  );
  assert.deepEqual(silentRes, {
    speak: false,
    emotion: "neutral",
    text: "",
    storyNote: "新角色出场"
  });

  const silentMarker = prompts.parseCompanionResponse("[SILENT]", "watch");
  assert.equal(silentMarker.speak, false);

  const plainUserReply = prompts.parseCompanionResponse("男主这段确实太憨了哈哈", "user");
  assert.equal(plainUserReply.speak, true);
  assert.equal(plainUserReply.text, "男主这段确实太憨了哈哈");
});

test("buildUserTurnText includes 2x2 grid note, storyMemory, sceneTag, subtitles, and danmaku", () => {
  const txt = prompts.buildUserTurnText({
    triggerType: "watch",
    sceneTag: "action_intense",
    pageTitle: "葬送的芙莉莲 第1集",
    pageDescription: "勇者一行人打倒魔王之后的故事",
    videoTimeText: "04:20",
    frameCount: 4,
    storyMemory: [{ videoTime: "01:10", text: "勇者小队凯旋回城，约定五十年后再看流星雨" }],
    recentSubtitles: ["十年不过转瞬即逝"],
    recentDanmaku: ["泪目", "神回预定"],
    recentHistory: [{ role: "assistant", text: "开场BGM就起鸡皮疙瘩了", videoTime: "01:15" }]
  });

  assert.match(txt, /4 格关键帧网格/);
  assert.match(txt, /本集已发生的剧情脉络/);
  assert.match(txt, /五十年后再看流星雨/);
  assert.match(txt, /激烈打戏/);
  assert.match(txt, /十年不过转瞬即逝/);
  assert.match(txt, /泪目 \| 神回预定/);
  assert.match(txt, /\[01:15\]/);
});
