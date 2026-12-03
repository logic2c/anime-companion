import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { EpisodeMemory } = require("../src/shared/memory.js");

test("EpisodeMemory retains opening clues even after 90 notes and 150 subtitles (ISS-3a)", () => {
  const mem = new EpisodeMemory();
  mem.addStoryNote("开场主角与师兄立下誓言：绝不对同伴拔刀", "01:30", 90);
  mem.addSubtitle("记住我们的誓言，绝不对同伴拔刀", "01:32", 92);

  for (let i = 1; i <= 90; i++) {
    mem.addStoryNote(`剧情节点 ${i}`, `05:00`, 120 + i * 10);
  }
  for (let j = 1; j <= 150; j++) {
    mem.addSubtitle(`普通台词 ${j}`, `06:00`, 130 + j * 5);
  }

  const slice = mem.buildContextSlice(1200, "他为什么刚才不拔刀？");
  assert.match(slice.earlyArc, /誓言/);
  assert.ok(slice.recalledClues.some((c) => c.includes("拔刀")));

  // 严格时间线边界：揭晓前 1 秒回看绝不泄露未来台词（ISS-4b）
  mem.addSubtitle("下一秒才揭晓的凶手真相", "20:01", 1201);
  const beforeReveal = mem.buildContextSlice(1200, "凶手是谁？");
  assert.ok(!beforeReveal.recentSubtitles.some((s) => s.includes("凶手真相")));
  assert.ok(!beforeReveal.recalledClues.some((c) => c.includes("凶手真相")));
});

test("EpisodeMemory filters out future timeline notes and subtitles when user seeks backward", () => {
  const mem = new EpisodeMemory();
  mem.addStoryNote("开局进入赌场", "02:00", 120);
  mem.addSubtitle("欢迎来到沼泽", "02:05", 125);
  mem.addStoryNote("最终揭晓老板作弊机关", "18:00", 1080);
  mem.addSubtitle("原来底层磁铁一直开着", "18:10", 1090);
  mem.addHistory("assistant", "卧槽原来是磁铁作弊！", "18:12", 1092);

  // 用户从第 18 分钟拖回第 5 分钟（300 秒）
  const rewound = mem.buildContextSlice(300, "这里怎么回事？");
  assert.equal(rewound.recentStory.length, 1);
  assert.equal(rewound.recentStory[0].text, "开局进入赌场");
  assert.equal(rewound.recentSubtitles.length, 1);
  assert.match(rewound.recentSubtitles[0], /欢迎来到沼泽/);
  assert.equal(rewound.recentHistory.length, 0);
});

test("EpisodeMemory tracks monotonically increasing subtitle seq for static-frame dialogue detection", () => {
  const mem = new EpisodeMemory();
  assert.equal(mem.getLatestSubtitleSeq(), 0);
  const seq1 = mem.addSubtitle("第一句关键台词", "03:00", 180);
  assert.equal(seq1, 1);
  // 相同台词去重，seq 不增加
  const dup = mem.addSubtitle("第一句关键台词", "03:01", 181);
  assert.equal(dup, 0);
  assert.equal(mem.getLatestSubtitleSeq(), 1);
  // 新台词 seq 递增
  const seq2 = mem.addSubtitle("第二句揭示动机的台词", "03:04", 184);
  assert.equal(seq2, 2);
});

test("EpisodeMemory orders subtitles by media time so rewinding does not crowd out current scene", () => {
  const mem = new EpisodeMemory();
  mem.addSubtitle("第10分钟的关键对话", "10:00", 600);
  // 模拟用户倒带重看第1分钟后写入多条旧台词，再跳回第10分钟
  for (let i = 1; i <= 6; i++) {
    mem.addSubtitle(`重看第1分钟台词 ${i}`, `01:0${i}`, 60 + i);
  }
  const slice = mem.buildContextSlice(605);
  assert.ok(
    slice.recentSubtitles[slice.recentSubtitles.length - 1].includes("第10分钟的关键对话"),
    "Latest subtitle at 10:05 should be the 10:00 dialogue, not 01:06"
  );
});
