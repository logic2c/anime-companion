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
  assert.match(watchPrompt, /严禁把弹幕观众的猜测写入 story_note/);

  const actionPrompt = prompts.buildSystemPrompt(settings, "watch", "action_intense");
  assert.match(actionPrompt, /4~14 字/);

  const userPrompt = prompts.buildSystemPrompt(settings, "user", "action_intense");
  assert.match(userPrompt, /speak 必须为 true/);
  assert.doesNotMatch(userPrompt, /4~14 字/);
});

test("buildUserTurnText applies action short-exclamation rule ONLY to watch mode, not user questions", () => {
  const watchTxt = prompts.buildUserTurnText({
    triggerType: "watch",
    sceneTag: "action_intense",
    pageTitle: "鬼灭之刃",
    videoTimeText: "14:20",
    frameCount: 4,
    hasImage: true,
    earlyArc: "[02:10]炭治郎立下誓言保护妹妹",
    storyMemory: [{ videoTime: "10:00", text: "上弦鬼突然现身" }],
    recentSubtitles: ["[14:18] 火之神神乐！"],
    recentDanmaku: ["经费燃烧", "卧槽帅炸"]
  });
  assert.match(watchTxt, /极短促的真人感叹（4~14字）/);
  assert.match(watchTxt, /不可当剧情事实写入 story_note/);

  const userTxt = prompts.buildUserTurnText({
    triggerType: "user",
    sceneTag: "action_intense",
    userMessage: "他为什么刚才收手不砍了？",
    pageTitle: "鬼灭之刃",
    videoTimeText: "14:20",
    hasImage: false,
    recalledClues: ["[02:10] (剧情笔记) 炭治郎立下誓言不伤无辜人类"]
  });
  assert.doesNotMatch(userTxt, /极短促的真人感叹（4~14字）/);
  assert.match(userTxt, /【当前背景】视频此刻正在激烈打戏/);
  assert.match(userTxt, /与当前提问相关的早期线索证据/);
  assert.match(userTxt, /当前未附带视频截图/);
});

test("parseCompanionResponse safely handles fenced JSON, broken JSON, and long action replies", () => {
  const raw =
    '```json\n{"speak": true, "emotion": "surprised", "text": "卧槽这波反转太狠了！", "story_note": "黑衣人临阵反水帮了开司"}\n```';
  const res = prompts.parseCompanionResponse(raw, "watch", "normal_plot");
  assert.deepEqual(res, {
    valid: true,
    speak: true,
    emotion: "surprised",
    text: "卧槽这波反转太狠了！",
    storyNote: "黑衣人临阵反水帮了开司"
  });

  // 合法静默与无效损坏 JSON 明确区分（ISS-6）
  const validSilent = prompts.parseCompanionResponse(
    '{"speak": false, "emotion": "neutral", "text": "", "story_note": ""}',
    "watch",
    "normal_plot"
  );
  assert.equal(validSilent.valid, true);
  assert.equal(validSilent.speak, false);

  // 截断损坏的 JSON：提取合法 text，绝不泄露原始花括号
  const broken = '{"speak": true, "emotion": "happy", "text": "笑死这波预判到了';
  const brokenRes = prompts.parseCompanionResponse(broken, "watch", "normal_plot");
  assert.equal(brokenRes.valid, true);
  assert.equal(brokenRes.speak, true);
  assert.equal(brokenRes.emotion, "happy");
  assert.equal(brokenRes.text, "笑死这波预判到了");

  // 完全损坏无法提取 text 的 JSON：标记 valid: false，安全静默不消耗观察重试机会
  const garbageJson = '{"speak": true, "emotion": "neutral", "story_note": "截断了';
  const garbageRes = prompts.parseCompanionResponse(garbageJson, "watch", "normal_plot");
  assert.equal(garbageRes.valid, false);
  assert.equal(garbageRes.speak, false);
  assert.equal(garbageRes.text, "");

  // 打戏自动模式下过长演讲会被兜底截成第一句短感叹
  const longAction = JSON.stringify({
    speak: true,
    emotion: "surprised",
    text: "卧槽这波躲开了！而且你看他反手借力打力的动作设计非常讲究，充分体现了前期伏笔的回收和角色成长。",
    story_note: "主角反手化解杀招"
  });
  const clamped = prompts.parseCompanionResponse(longAction, "watch", "action_intense");
  assert.equal(clamped.speak, true);
  assert.ok(clamped.text.length <= 22, `Expected short action text, got: ${clamped.text}`);
  assert.equal(clamped.storyNote, "主角反手化解杀招");

  // 弹幕高能爆发（danmaku_burst）同样执行短句兜底（ISS-6a）
  const clampedBurst = prompts.parseCompanionResponse(longAction, "watch", "danmaku_burst");
  assert.equal(clampedBurst.speak, true);
  assert.ok(clampedBurst.text.length <= 22, `Expected short burst text, got: ${clampedBurst.text}`);

  // 用户提问模式下不截断正常解释
  const userLong = JSON.stringify({
    speak: true,
    emotion: "neutral",
    text: "因为他第2分钟立过誓言绝不伤害被控制的人类，所以刚才发现对面是人类后故意收手了。"
  });
  const userRes = prompts.parseCompanionResponse(userLong, "user", "action_intense");
  assert.match(userRes.text, /故意收手了/);
});
