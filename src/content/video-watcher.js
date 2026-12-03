(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});

  const BURST_KEYWORDS = /卧槽|我草|草|哈哈|笑死|高能|名场面|泪目|燃起来|帅炸|反转|刀|离谱|神回|完蛋|好险|nb|牛逼/i;
  const NOISE_DANMAKU = /^(前排|打卡|签到|来了|第一|沙发|202\d|有人吗|报数|\d+)$/;

  function formatSeconds(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "";
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  class VideoWatcher {
    constructor(callbacks = {}) {
      this.onHighEnergy = callbacks.onHighEnergy || (() => {});

      this.canvas = document.createElement("canvas");
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
      this.gridCanvas = document.createElement("canvas");
      this.gridCtx = this.gridCanvas.getContext("2d");

      this.thumbCanvas = document.createElement("canvas");
      this.thumbCanvas.width = 32;
      this.thumbCanvas.height = 18;
      this.thumbCtx = this.thumbCanvas.getContext("2d", { willReadFrequently: true });

      this.lastSignature = null;
      this.lastKeyframeTs = 0;

      // 智能关键帧缓冲（最多保留最近 6 帧）
      this.frameRing = []; // { dataUrl, timeText, ts, diff }
      // 最近 6 秒内的运动强度滑窗，用于识别激烈打戏 / 快切
      this.motionWindow = []; // { ts, diff }

      this.subtitleBuffer = [];
      this.danmakuBuffer = [];
      this.recentDanmakuHits = []; // { ts, isHot }
      this.lastSceneTag = "normal_plot";

      this.samplerTimer = null;
      this.domTimer = null;
    }

    /**
     * 启动高频轻量巡检：
     * - 每 1 秒做一次极轻量 32x18 帧差分析，自动挑切镜关键帧 & 感知打戏节奏
     * - 每 1.5 秒扫一次字幕与弹幕，过滤水弹幕并检测弹幕高能爆发
     */
    startBackgroundSampling() {
      this.stopBackgroundSampling();
      this.samplerTimer = setInterval(() => {
        this._tickVisualRadar();
      }, 1000);
      this.domTimer = setInterval(() => {
        this._sampleSubtitlesAndDanmaku();
      }, 1500);
    }

    stopBackgroundSampling() {
      if (this.samplerTimer) {
        clearInterval(this.samplerTimer);
        this.samplerTimer = null;
      }
      if (this.domTimer) {
        clearInterval(this.domTimer);
        this.domTimer = null;
      }
    }

    resetForNewVideo() {
      this.frameRing = [];
      this.motionWindow = [];
      this.subtitleBuffer = [];
      this.danmakuBuffer = [];
      this.recentDanmakuHits = [];
      this.lastSignature = null;
      this.lastKeyframeTs = 0;
      this.lastSceneTag = "normal_plot";
    }

    findMainVideo() {
      const videos = Array.from(document.querySelectorAll("video"));
      let best = null;
      let bestArea = 0;

      for (const v of videos) {
        const rect = v.getBoundingClientRect();
        if (rect.width < 120 || rect.height < 80) continue;
        if (v.readyState < 2) continue;
        const area = rect.width * rect.height;
        if (area > bestArea) {
          bestArea = area;
          best = v;
        }
      }
      return best;
    }

    getPageDescription() {
      const selectors = [
        ".desc-info-text",
        ".mediainfo_mediaDesc__jjzYM",
        'meta[name="description"]'
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const txt = (el.getAttribute("content") || el.textContent || "")
          .replace(/\s+/g, " ")
          .trim();
        if (txt.length >= 8) {
          return txt.slice(0, 140);
        }
      }
      return "";
    }

    /**
     * 综合近几秒的画面运动强度与弹幕爆发，判断当前场景模式：
     * - action_intense: 激烈打戏 / 快速切镜
     * - danmaku_burst: 弹幕突然暴涨或密集情绪词
     * - normal_plot: 正常剧情推进
     */
    getSceneTag() {
      const now = Date.now();
      this.motionWindow = this.motionWindow.filter((m) => now - m.ts <= 6000);
      this.recentDanmakuHits = this.recentDanmakuHits.filter((d) => now - d.ts <= 6000);

      const hotDanmakuCount = this.recentDanmakuHits.filter((d) => d.isHot).length;
      if (hotDanmakuCount >= 3 || this.recentDanmakuHits.length >= 7) {
        this.lastSceneTag = "danmaku_burst";
        return "danmaku_burst";
      }

      if (this.motionWindow.length >= 3) {
        const highCuts = this.motionWindow.filter((m) => m.diff >= 0.14).length;
        const avgDiff =
          this.motionWindow.reduce((sum, m) => sum + m.diff, 0) / this.motionWindow.length;
        if (highCuts >= 2 || avgDiff >= 0.13) {
          this.lastSceneTag = "action_intense";
          return "action_intense";
        }
      }

      this.lastSceneTag = "normal_plot";
      return "normal_plot";
    }

    getContextInfo() {
      const video = this.findMainVideo();
      const pageTitle = (document.title || "")
        .replace(/_哔哩哔哩_bilibili$/i, "")
        .trim()
        .slice(0, 120);
      const pageDescription = this.getPageDescription();
      const sceneTag = this.getSceneTag();

      if (!video) {
        return {
          hasVideo: false,
          isPlaying: false,
          pageTitle,
          pageDescription,
          videoTimeText: "",
          sceneTag,
          recentSubtitles: this.subtitleBuffer.slice(-6),
          recentDanmaku: this.danmakuBuffer.slice(-8)
        };
      }

      const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
      return {
        hasVideo: true,
        isPlaying,
        pageTitle,
        pageDescription,
        videoTimeText: formatSeconds(video.currentTime),
        sceneTag,
        recentSubtitles: this.subtitleBuffer.slice(-6),
        recentDanmaku: this.danmakuBuffer.slice(-8),
        video
      };
    }

    /**
     * 抓取当前帧并与近期关键帧拼成 2x2 高清四格（1024x576，每格 512x288）
     * 单格清晰度远超旧版 3x1，硬字幕更清晰，且只消耗 1 张图
     */
    async captureFrame(options = {}) {
      const useStoryboard = options.storyboard !== false;
      const singleMaxWidth = options.maxWidth || 768;
      const quality = options.quality || 0.8;
      const video = this.findMainVideo();

      let current = null;
      if (video && video.videoWidth > 0 && video.videoHeight > 0) {
        current = this._captureFromVideoElement(video, singleMaxWidth, quality, true);
      }
      if (!current) {
        current = await this._captureFromVisibleTab(video, singleMaxWidth, quality);
      }
      if (!current || !current.dataUrl) {
        return { dataUrl: null, diffScore: 1, source: "none", frameCount: 0 };
      }

      const now = Date.now();
      const timeText = video ? formatSeconds(video.currentTime) : "";

      // 取最近 22 秒内挑出的最多 3 个历史关键帧 + 此刻最新帧 => 拼成 2x2 四格
      const recentValid = this.frameRing.filter(
        (f) => now - f.ts >= 1500 && now - f.ts <= 22000
      );

      if (useStoryboard && recentValid.length >= 1) {
        const picked = this._pickEvenly(recentValid, 3);
        const framesToStitch = picked.concat([
          { dataUrl: current.dataUrl, timeText, ts: now }
        ]);
        const stitched = await this._stitchGrid(framesToStitch, quality);
        if (stitched) {
          return {
            dataUrl: stitched,
            diffScore: current.diffScore,
            source: current.source,
            frameCount: framesToStitch.length
          };
        }
      }

      return {
        dataUrl: current.dataUrl,
        diffScore: current.diffScore,
        source: current.source,
        frameCount: 1
      };
    }

    _pickEvenly(arr, maxCount) {
      if (arr.length <= maxCount) return arr.slice();
      const result = [];
      for (let i = 0; i < maxCount; i++) {
        const idx = Math.floor((i * (arr.length - 1)) / Math.max(1, maxCount - 1));
        result.push(arr[idx]);
      }
      return result;
    }

    _tickVisualRadar() {
      const video = this.findMainVideo();
      if (!video || video.paused || video.ended || video.readyState < 2) return;

      // 只画 32x18 缩略图测帧差，几乎 0 CPU
      const diff = this._measureVideoDiff(video);
      if (diff === null) return;

      const now = Date.now();
      this.motionWindow.push({ ts: now, diff });
      if (this.motionWindow.length > 10) this.motionWindow.shift();

      const sinceLastKey = now - this.lastKeyframeTs;
      // 明显切镜（diff >= 0.11）或保底每 3.5 秒留一帧关键帧（防止漏台词）
      const shouldStoreKeyframe =
        (diff >= 0.11 && sinceLastKey >= 1500) || sinceLastKey >= 3500;

      if (shouldStoreKeyframe) {
        const shot = this._captureFromVideoElement(video, 512, 0.76, false);
        if (shot && shot.dataUrl) {
          this.lastKeyframeTs = now;
          this.frameRing.push({
            dataUrl: shot.dataUrl,
            timeText: formatSeconds(video.currentTime),
            ts: now,
            diff
          });
          if (this.frameRing.length > 8) {
            this.frameRing = this.frameRing.slice(-8);
          }
        }
      }

      // 实时检测高能打戏，主动通知控制器提前唤醒
      const tag = this.getSceneTag();
      if (tag === "action_intense") {
        this.onHighEnergy("action_intense");
      }
    }

    _measureVideoDiff(video) {
      try {
        this.thumbCtx.drawImage(video, 0, 0, 32, 18);
        const data = this.thumbCtx.getImageData(0, 0, 32, 18).data;
        const signature = new Uint8Array(32 * 18);
        for (let i = 0, j = 0; i < data.length; i += 4, j++) {
          signature[j] = (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10;
        }
        if (!this.lastSignature) {
          this.lastSignature = signature;
          return 0.2;
        }
        let sumDiff = 0;
        for (let i = 0; i < signature.length; i++) {
          sumDiff += Math.abs(signature[i] - this.lastSignature[i]);
        }
        this.lastSignature = signature;
        return sumDiff / (signature.length * 255);
      } catch {
        return null;
      }
    }

    _sampleSubtitlesAndDanmaku() {
      const subSelectors = [
        ".bpx-player-subtitle-panel-text",
        ".bilibili-player-video-subtitle",
        ".ytp-caption-segment",
        ".vjs-text-track-cue"
      ];
      for (const sel of subSelectors) {
        const nodes = document.querySelectorAll(sel);
        if (nodes.length > 0) {
          const text = Array.from(nodes)
            .map((n) => (n.textContent || "").trim())
            .filter(Boolean)
            .join(" ")
            .slice(0, 100);
          if (text) this._pushUnique(this.subtitleBuffer, text, 10);
          break;
        }
      }

      const video = this.findMainVideo();
      if (video && video.textTracks) {
        for (let i = 0; i < video.textTracks.length; i++) {
          const track = video.textTracks[i];
          if (track.mode === "showing" && track.activeCues && track.activeCues.length > 0) {
            const cueText = Array.from(track.activeCues)
              .map((c) => (c.text || "").replace(/<[^>]+>/g, "").trim())
              .filter(Boolean)
              .join(" ")
              .slice(0, 100);
            if (cueText) this._pushUnique(this.subtitleBuffer, cueText, 10);
          }
        }
      }

      const dmSelectors = [
        ".bili-danmaku-x-dm",
        ".b-danmaku",
        ".bilibili-player-video-danmaku .b-danmaku"
      ];
      const now = Date.now();
      let newlyAdded = 0;
      let hotAdded = 0;

      for (const sel of dmSelectors) {
        const nodes = document.querySelectorAll(sel);
        if (nodes.length === 0) continue;
        for (const n of nodes) {
          const rect = n.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const txt = (n.textContent || "").trim();
          if (txt.length < 2 || txt.length > 30 || NOISE_DANMAKU.test(txt)) continue;
          if (!this.danmakuBuffer.includes(txt)) {
            this._pushUnique(this.danmakuBuffer, txt, 14);
            const isHot = BURST_KEYWORDS.test(txt);
            this.recentDanmakuHits.push({ ts: now, isHot });
            newlyAdded++;
            if (isHot) hotAdded++;
            if (newlyAdded >= 6) break;
          }
        }
        break;
      }

      if (hotAdded >= 2 || this.getSceneTag() === "danmaku_burst") {
        this.onHighEnergy("danmaku_burst");
      }
    }

    _pushUnique(arr, text, maxLen) {
      if (!text || arr[arr.length - 1] === text) return;
      if (arr.includes(text)) return;
      arr.push(text);
      if (arr.length > maxLen) {
        arr.splice(0, arr.length - maxLen);
      }
    }

    /**
     * 拼成 2x2 清晰网格（2张时横向 2x1，3~4张时 2x2 网格）
     * 每格 512px 宽，清晰呈现硬字幕和人物微表情
     */
    async _stitchGrid(frames, quality) {
      try {
        const imgs = await Promise.all(
          frames.map(
            (f) =>
              new Promise((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve({ img, timeText: f.timeText });
                img.onerror = reject;
                img.src = f.dataUrl;
              })
          )
        );

        const count = imgs.length;
        const cols = 2;
        const rows = count <= 2 ? 1 : 2;
        const cellW = 512;
        const aspect = imgs[0].img.height / Math.max(1, imgs[0].img.width);
        const cellH = Math.max(160, Math.min(340, Math.round(cellW * aspect)));
        const gap = 4;

        this.gridCanvas.width = cellW * cols + gap * (cols - 1);
        this.gridCanvas.height = cellH * rows + gap * (rows - 1);
        this.gridCtx.fillStyle = "#0e0e14";
        this.gridCtx.fillRect(0, 0, this.gridCanvas.width, this.gridCanvas.height);

        imgs.forEach((item, idx) => {
          const r = Math.floor(idx / cols);
          const c = idx % cols;
          const x = c * (cellW + gap);
          const y = r * (cellH + gap);
          this.gridCtx.drawImage(item.img, x, y, cellW, cellH);

          const tag = item.timeText ? `#${idx + 1} ${item.timeText}` : `#${idx + 1}`;
          this.gridCtx.fillStyle = "rgba(0, 0, 0, 0.65)";
          this.gridCtx.fillRect(x + 6, y + 6, 82, 22);
          this.gridCtx.fillStyle = "#ffffff";
          this.gridCtx.font = "bold 13px sans-serif";
          this.gridCtx.fillText(tag, x + 12, y + 21);
        });

        return this.gridCanvas.toDataURL("image/jpeg", quality);
      } catch {
        return null;
      }
    }

    _captureFromVideoElement(video, maxWidth, quality, updateDiff = true) {
      try {
        const scale = Math.min(1, maxWidth / video.videoWidth);
        const w = Math.max(64, Math.round(video.videoWidth * scale));
        const h = Math.max(36, Math.round(video.videoHeight * scale));
        this.canvas.width = w;
        this.canvas.height = h;
        this.ctx.drawImage(video, 0, 0, w, h);

        const diffScore = updateDiff ? this._computeDiffFromCanvas(this.canvas) : 1;
        const dataUrl = this.canvas.toDataURL("image/jpeg", quality);
        return { dataUrl, diffScore, source: "video" };
      } catch {
        return null;
      }
    }

    async _captureFromVisibleTab(video, maxWidth, quality) {
      const resp = await chrome.runtime.sendMessage({ type: "CAPTURE_TAB" });
      if (!resp || !resp.ok || !resp.dataUrl) {
        return { dataUrl: null, diffScore: 1, source: "none" };
      }

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = resp.dataUrl;
      });

      const dpr = window.devicePixelRatio || 1;
      let sx = 0;
      let sy = 0;
      let sw = img.width;
      let sh = img.height;

      if (video) {
        const rect = video.getBoundingClientRect();
        if (rect.width > 100 && rect.height > 80) {
          sx = Math.max(0, Math.round(rect.left * dpr));
          sy = Math.max(0, Math.round(rect.top * dpr));
          sw = Math.min(img.width - sx, Math.round(rect.width * dpr));
          sh = Math.min(img.height - sy, Math.round(rect.height * dpr));
        }
      }

      const scale = Math.min(1, maxWidth / Math.max(1, sw));
      const w = Math.max(64, Math.round(sw * scale));
      const h = Math.max(36, Math.round(sh * scale));

      this.canvas.width = w;
      this.canvas.height = h;
      this.ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);

      const diffScore = this._computeDiffFromCanvas(this.canvas);
      const dataUrl = this.canvas.toDataURL("image/jpeg", quality);
      return { dataUrl, diffScore, source: "tab" };
    }

    _computeDiffFromCanvas(sourceCanvas) {
      try {
        this.thumbCtx.drawImage(sourceCanvas, 0, 0, 32, 18);
        const data = this.thumbCtx.getImageData(0, 0, 32, 18).data;
        const signature = new Uint8Array(32 * 18);
        for (let i = 0, j = 0; i < data.length; i += 4, j++) {
          signature[j] = (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10;
        }
        if (!this.lastSignature) {
          this.lastSignature = signature;
          return 1;
        }
        let sumDiff = 0;
        for (let i = 0; i < signature.length; i++) {
          sumDiff += Math.abs(signature[i] - this.lastSignature[i]);
        }
        this.lastSignature = signature;
        return sumDiff / (signature.length * 255);
      } catch {
        return 1;
      }
    }
  }

  AC.VideoWatcher = VideoWatcher;
})(typeof globalThis !== "undefined" ? globalThis : this);
