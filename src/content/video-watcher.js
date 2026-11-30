(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});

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
    constructor() {
      this.canvas = document.createElement("canvas");
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
      this.stripCanvas = document.createElement("canvas");
      this.stripCtx = this.stripCanvas.getContext("2d");

      this.thumbCanvas = document.createElement("canvas");
      this.thumbCanvas.width = 32;
      this.thumbCanvas.height = 18;
      this.thumbCtx = this.thumbCanvas.getContext("2d", { willReadFrequently: true });

      this.lastSignature = null;
      // 本地静默帧缓冲（用于拼连环画，不消耗 API）
      this.frameRing = []; // { dataUrl, timeText, ts, width, height }
      this.subtitleBuffer = []; // 最近台词
      this.danmakuBuffer = []; // 最近弹幕
      this.samplerTimer = null;
      this.domTimer = null;
    }

    /**
     * 启动静默采样（每 5 秒缓存一帧本地缩略图 + 每 2 秒扫一次字幕/弹幕 DOM）
     */
    startBackgroundSampling() {
      this.stopBackgroundSampling();
      this.samplerTimer = setInterval(() => {
        this._sampleSilentFrame();
      }, 5000);
      this.domTimer = setInterval(() => {
        this._sampleSubtitlesAndDanmaku();
      }, 2000);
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
        ".desc-info-text", // B站简介
        ".mediainfo_mediaDesc__jjzYM", // B站番剧简介
        'meta[name="description"]'
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const txt = (el.getAttribute("content") || el.textContent || "").replace(/\s+/g, " ").trim();
        if (txt.length >= 8) {
          return txt.slice(0, 120);
        }
      }
      return "";
    }

    getContextInfo() {
      const video = this.findMainVideo();
      const pageTitle = (document.title || "")
        .replace(/_哔哩哔哩_bilibili$/i, "")
        .trim()
        .slice(0, 120);
      const pageDescription = this.getPageDescription();

      if (!video) {
        return {
          hasVideo: false,
          isPlaying: false,
          pageTitle,
          pageDescription,
          videoTimeText: "",
          recentSubtitles: this.subtitleBuffer.slice(-5),
          recentDanmaku: this.danmakuBuffer.slice(-6)
        };
      }

      const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
      return {
        hasVideo: true,
        isPlaying,
        pageTitle,
        pageDescription,
        videoTimeText: formatSeconds(video.currentTime),
        recentSubtitles: this.subtitleBuffer.slice(-5),
        recentDanmaku: this.danmakuBuffer.slice(-6),
        video
      };
    }

    /**
     * 抓取单帧或自动拼成「最近 2~3 帧连续剧情连环画」
     * 既不增加多图 API 费用，又能让模型看清动作变化与底部硬字幕
     */
    async captureFrame(options = {}) {
      const useStoryboard = options.storyboard !== false;
      const singleMaxWidth = options.maxWidth || 768;
      const quality = options.quality || 0.78;
      const video = this.findMainVideo();

      let current = null;
      if (video && video.videoWidth > 0 && video.videoHeight > 0) {
        current = this._captureFromVideoElement(video, singleMaxWidth, quality);
      }
      if (!current) {
        current = await this._captureFromVisibleTab(video, singleMaxWidth, quality);
      }
      if (!current || !current.dataUrl) {
        return { dataUrl: null, diffScore: 1, source: "none", frameCount: 0 };
      }

      const now = Date.now();
      const timeText = video ? formatSeconds(video.currentTime) : "";

      // 如果有近 20 秒内的历史帧，拼成横向连环画
      const recentValid = this.frameRing.filter(
        (f) => now - f.ts >= 2500 && now - f.ts <= 22000
      );

      if (useStoryboard && recentValid.length >= 1) {
        const framesToStitch = recentValid.slice(-2).concat([
          {
            dataUrl: current.dataUrl,
            timeText,
            ts: now
          }
        ]);
        const stitched = await this._stitchStoryboard(framesToStitch, quality);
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

    _sampleSilentFrame() {
      const video = this.findMainVideo();
      if (!video || video.paused || video.ended || video.readyState < 2) return;
      // 仅使用轻量 direct video capture 做缓存，避免后台高频截屏
      const shot = this._captureFromVideoElement(video, 420, 0.7, false);
      if (!shot || !shot.dataUrl) return;
      this.frameRing.push({
        dataUrl: shot.dataUrl,
        timeText: formatSeconds(video.currentTime),
        ts: Date.now()
      });
      if (this.frameRing.length > 4) {
        this.frameRing = this.frameRing.slice(-4);
      }
    }

    _sampleSubtitlesAndDanmaku() {
      // 1. 嗅探网页外挂字幕（B 站 + 常见 HTML5 TextTrack）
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
            .slice(0, 90);
          if (text) this._pushUnique(this.subtitleBuffer, text, 8);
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
              .slice(0, 90);
            if (cueText) this._pushUnique(this.subtitleBuffer, cueText, 8);
          }
        }
      }

      // 2. 嗅探当前飘过的弹幕（B 站新旧播放器）
      const dmSelectors = [
        ".bili-danmaku-x-dm",
        ".b-danmaku",
        ".bilibili-player-video-danmaku .b-danmaku"
      ];
      for (const sel of dmSelectors) {
        const nodes = document.querySelectorAll(sel);
        if (nodes.length === 0) continue;
        let picked = 0;
        for (const n of nodes) {
          const rect = n.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const txt = (n.textContent || "").trim();
          if (txt.length >= 2 && txt.length <= 28) {
            this._pushUnique(this.danmakuBuffer, txt, 10);
            picked++;
            if (picked >= 4) break;
          }
        }
        break;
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

    async _stitchStoryboard(frames, quality) {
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
        const cellW = count === 2 ? 480 : 380;
        const aspect = imgs[0].img.height / Math.max(1, imgs[0].img.width);
        const cellH = Math.max(120, Math.round(cellW * aspect));
        const gap = 4;

        this.stripCanvas.width = cellW * count + gap * (count - 1);
        this.stripCanvas.height = cellH;
        this.stripCtx.fillStyle = "#111";
        this.stripCtx.fillRect(0, 0, this.stripCanvas.width, this.stripCanvas.height);

        imgs.forEach((item, idx) => {
          const x = idx * (cellW + gap);
          this.stripCtx.drawImage(item.img, x, 0, cellW, cellH);

          // 左上角打上极简序号与时间戳，帮模型理解时间先后顺序
          const tag = item.timeText ? `#${idx + 1} ${item.timeText}` : `#${idx + 1}`;
          this.stripCtx.fillStyle = "rgba(0,0,0,0.62)";
          this.stripCtx.fillRect(x + 6, 6, 76, 20);
          this.stripCtx.fillStyle = "#fff";
          this.stripCtx.font = "bold 12px sans-serif";
          this.stripCtx.fillText(tag, x + 11, 20);
        });

        return this.stripCanvas.toDataURL("image/jpeg", quality);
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
