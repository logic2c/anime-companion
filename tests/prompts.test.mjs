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

  const watchPrompt = prompts.buildSystemPrompt(settings, "watch");
  assert.match(watchPrompt, /1\. 看番行为规范/);
  assert.match(watchPrompt, /2\. 发言节奏偏好/);
  assert.match(watchPrompt, /3\. 你的角色人设/);
  assert.match(watchPrompt, /傲娇小猫娘/);
  assert.match(watchPrompt, /4\. 输出协议/);
  assert.match(watchPrompt, /speak: false/);

  const userPrompt = prompts.buildSystemPrompt(settings, "user");
  assert.match(userPrompt, /speak 必须为 true/);
});

test("parseCompanionResponse parses fenced JSON and enforces valid emotion", () => {
  const raw = '```json\n{"speak": true, "emotion": "surprised", "text": "卧槽这波反转太狠了吧！"}\n```';
  const res = prompts.parseCompanionResponse(raw, "watch");
  assert.deepEqual(res, {
    speak: true,
    emotion: "surprised",
    text: "卧槽这波反转太狠了吧！"
  });

  const badEmotion = '{"speak": true, "emotion": "angry_unknown", "text": "笑死"}';
  const res2 = prompts.parseCompanionResponse(badEmotion, "watch");
  assert.equal(res2.emotion, "neutral");
  assert.equal(res2.speak, true);
});

test("parseCompanionResponse handles silent and plain text fallbacks", () => {
  const silentRes = prompts.parseCompanionResponse('{"speak": false, "emotion": "neutral", "text": ""}', "watch");
  assert.deepEqual(silentRes, { speak: false, emotion: "neutral", text: "" });

  const silentMarker = prompts.parseCompanionResponse("[SILENT]", "watch");
  assert.equal(silentMarker.speak, false);

  const plainUserReply = prompts.parseCompanionResponse("男主这段确实太憨了哈哈", "user");
  assert.equal(plainUserReply.speak, true);
  assert.equal(plainUserReply.text, "男主这段确实太憨了哈哈");
});

test("buildUserTurnText includes storyboard note, subtitles, and danmaku context", () => {
  const txt = prompts.buildUserTurnText({
    triggerType: "watch",
    pageTitle: "葬送的芙莉莲 第1集",
    pageDescription: "勇者一行人打倒魔王之后的故事",
    videoTimeText: "04:20",
    frameCount: 3,
    recentSubtitles: ["十年不过转瞬即逝"],
    recentDanmaku: ["泪目", "神回预定"],
    recentHistory: [{ role: "assistant", text: "开场BGM就起鸡皮疙瘩了", videoTime: "01:15" }]
  });

  assert.match(txt, /3 格连续画面/);
  assert.match(txt, /十年不过转瞬即逝/);
  assert.match(txt, /泪目 \| 神回预定/);
  assert.match(txt, /\[01:15\]/);
});
