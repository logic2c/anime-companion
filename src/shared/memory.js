(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});

  function extractQueryTokens(query) {
    const clean = String(query || "")
      .replace(/[，。！？、,.!?;；:"'“”‘’()（）\[\]\s]+/g, " ")
      .trim();
    if (!clean) return [];
    const tokens = new Set();
    clean.split(" ").forEach((part) => {
      if (!part) return;
      if (/^[a-zA-Z0-9_-]{2,}$/.test(part)) {
        tokens.add(part.toLowerCase());
      } else if (part.length >= 2) {
        for (let i = 0; i < part.length - 1; i++) {
          const gram = part.slice(i, i + 2);
          if (!/^(什么|怎么|为什|刚才|这里|那个|这个|一下|意思|为什么)$/.test(gram)) {
            tokens.add(gram);
          }
        }
      }
    });
    return Array.from(tokens);
  }

  /**
   * 整集双层剧情记忆（EpisodeMemory）：
   * - archivedNotes：在近期笔记淘汰前永久归档本集关键事实（确保开场伏笔永不丢失）
   * - storyNotes：近期剧情事实（80条）
   * - subtitles：整集可按时间查询的字幕证据（最多 600 条，覆盖完整一集）
   * - 严格按 <= currentVideoTimeSec + 0.5 过滤，回看时绝不泄露未来线索
   */
  class EpisodeMemory {
    constructor() {
      this.reset();
    }

    reset() {
      this.archivedNotes = []; // 淘汰前归档的早期关键事实（本集内保留）
      this.storyNotes = []; // { text, videoTime, videoTimeSec, ts }
      this.subtitles = []; // { seq, text, videoTime, videoTimeSec, ts }
      this.history = []; // { role, text, videoTime, videoTimeSec, ts }
      this.subtitleSeq = 0;
    }

    addStoryNote(text, videoTime = "", videoTimeSec = null) {
      const clean = String(text || "").trim();
      if (!clean) return false;
      const last = this.storyNotes[this.storyNotes.length - 1];
      if (last && last.text === clean) return false;
      if (this.storyNotes.slice(-5).some((n) => n.text === clean)) return false;

      this.storyNotes.push({
        text: clean,
        videoTime,
        videoTimeSec: Number.isFinite(videoTimeSec) ? videoTimeSec : null,
        ts: Date.now()
      });

      // 超过 80 条时，先归档淘汰条目再裁剪，避免开场约定/动机丢失（ISS-3a）
      while (this.storyNotes.length > 80) {
        const evicted = this.storyNotes.shift();
        if (evicted && !this.archivedNotes.some((a) => a.text === evicted.text)) {
          this.archivedNotes.push(evicted);
          if (this.archivedNotes.length > 200) {
            this.archivedNotes.splice(20, 1); // 永远保留最早 20 条开场设定/伏笔
          }
        }
      }
      return true;
    }

    addSubtitle(text, videoTime = "", videoTimeSec = null) {
      const clean = String(text || "").trim();
      if (!clean) return 0;
      const last = this.subtitles[this.subtitles.length - 1];
      if (last && last.text === clean) return 0;
      if (this.subtitles.slice(-4).some((s) => s.text === clean)) return 0;

      this.subtitleSeq += 1;
      this.subtitles.push({
        seq: this.subtitleSeq,
        text: clean,
        videoTime,
        videoTimeSec: Number.isFinite(videoTimeSec) ? videoTimeSec : null,
        ts: Date.now()
      });
      // 600 条台词足够覆盖整集 24~45 分钟番剧，内存 < 40KB
      if (this.subtitles.length > 600) {
        this.subtitles.splice(40, 1); // 保留开场 40 句关键设定台词
      }
      return this.subtitleSeq;
    }

    addHistory(role, text, videoTime = "", videoTimeSec = null) {
      const clean = String(text || "").trim();
      if (!clean) return;
      this.history.push({
        role,
        text: clean,
        videoTime,
        videoTimeSec: Number.isFinite(videoTimeSec) ? videoTimeSec : null,
        ts: Date.now()
      });
      if (this.history.length > 24) {
        this.history = this.history.slice(-24);
      }
    }

    getLatestSubtitleSeq() {
      return this.subtitleSeq;
    }

    // 严格不晚于当前播放进度（仅留 0.5s 浮点误差，防止回看提前剧透下一句台词）
    _filterByTimeline(items, currentVideoTimeSec) {
      if (!Number.isFinite(currentVideoTimeSec)) return items.slice();
      return items.filter(
        (item) =>
          item.videoTimeSec === null || item.videoTimeSec <= currentVideoTimeSec + 0.5
      );
    }

    _sortByMediaTime(items) {
      return items.slice().sort((a, b) => {
        const ta = Number.isFinite(a.videoTimeSec) ? a.videoTimeSec : -1;
        const tb = Number.isFinite(b.videoTimeSec) ? b.videoTimeSec : -1;
        if (ta !== tb) return ta - tb;
        return (a.seq || a.ts || 0) - (b.seq || b.ts || 0);
      });
    }

    buildContextSlice(currentVideoTimeSec, userQuery = "") {
      const allNotes = [...this.archivedNotes, ...this.storyNotes];
      // 按媒体时间排序再取最近证据，避免倒带重看再跳回后旧时间字幕挤掉当前位置（ISS-4）
      const validNotes = this._sortByMediaTime(
        this._filterByTimeline(allNotes, currentVideoTimeSec)
      );
      const validSubs = this._sortByMediaTime(
        this._filterByTimeline(this.subtitles, currentVideoTimeSec)
      );
      const validHistory = this._filterByTimeline(this.history, currentVideoTimeSec);

      const recentStory = validNotes.slice(-8);
      const olderNotes = validNotes.slice(0, Math.max(0, validNotes.length - 8));

      let earlyArc = "";
      if (olderNotes.length > 0) {
        const selectedEarly =
          olderNotes.length <= 8
            ? olderNotes
            : [
                olderNotes[0],
                olderNotes[1],
                ...olderNotes.filter(
                  (_, i) => i >= 2 && i % Math.ceil((olderNotes.length - 2) / 6) === 0
                )
              ].slice(0, 8);
        earlyArc = selectedEarly
          .map((n) => (n.videoTime ? `[${n.videoTime}]${n.text}` : n.text))
          .join(" → ");
      }

      const recalledClues = [];
      if (userQuery && (olderNotes.length > 0 || validSubs.length > 5)) {
        const tokens = extractQueryTokens(userQuery);
        if (tokens.length > 0) {
          const candidates = [
            ...olderNotes.map((n) => ({ kind: "早期剧情", ...n })),
            ...validSubs
              .slice(0, Math.max(0, validSubs.length - 5))
              .map((s) => ({ kind: "早期台词", ...s }))
          ];
          const scored = candidates
            .map((c) => {
              const lower = c.text.toLowerCase();
              let score = 0;
              tokens.forEach((tk) => {
                if (lower.includes(tk)) score += 1;
              });
              return { ...c, score };
            })
            .filter((c) => c.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 4);

          scored.forEach((item) => {
            const tTag = item.videoTime ? `[${item.videoTime}] ` : "";
            recalledClues.push(`${tTag}(${item.kind}) ${item.text}`);
          });
        }
      }

      return {
        earlyArc,
        recentStory,
        recentSubtitles: validSubs
          .slice(-5)
          .map((s) => (s.videoTime ? `[${s.videoTime}] ${s.text}` : s.text)),
        recentHistory: validHistory.slice(-6),
        recalledClues
      };
    }
  }

  AC.EpisodeMemory = EpisodeMemory;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { EpisodeMemory, extractQueryTokens };
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
