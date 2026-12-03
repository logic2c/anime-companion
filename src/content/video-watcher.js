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
      this.onSubtitle = callbacks.onSubtitle || (() => {});
      this.onTimelineSeek = callbacks.onTimelineSeek || (() => {});
      this.onMediaChange = callbacks.onMediaChange || (() => {});

      this.canvas = document.createElement("canvas");
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
      this.gridCanvas = document.createElement("canvas");
      this.gridCtx = this.gridCanvas.getContext("2d");

      this.thumbCanvas = document.createElement("canvas");
      this.thumbCanvas.width = 32;
      this.thumbCanvas.height = 18;
      this.thumbCtx = this.thumbCanvas.getContext("2d", { willReadFrequently: true });

      // 隔离雷达画布，避免跨域视频污染后影响可见标签截图签名提取（ISS-2）
      this.radarCanvas = document.createElement("canvas");
      this.radarCanvas.width = 32;
      this.radarCanvas.height = 18;
      this.radarCtx = this.radarCanvas.getContext("2d", { willReadFrequently: true });

      this.lastRadarSignature = null;
      this.lastObservedSignature = null;
      this.lastKeyframeTs = 0;

      this.frameRing = []; // { dataUrl, timeText, videoTimeSec, ts, diff }
      this.motionWindow = []; // { ts, diff }

      this.danmakuBuffer = [];
      this.recentDanmakuHits = []; // { ts, isHot }
      this.lastSceneTag = "normal_plot";

      // 剧集身份与视口可见性解耦（修复 ISS-4a：滚出视口/短暂缓冲绝不误判换集）
      this.boundVideo = null;
      this.confirmedEpisodeKey = "";
      this.lastVideoTimeSec = null;
      this._onSeekHandler = () => this._handleSeekEvent();
      this._onEmptiedHandler = () => this._checkEpisodeSwitch();

      this.samplerTimer = null;
      this.domTimer = null;
    }

    startBackgroundSampling() {
      this.stopBackgroundSampling();
      this._attachVideoListeners(this.findAnyEpisodeVideo());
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
      this._detachVideoListeners();
    }

    clearTransientBuffers() {
      this.frameRing = [];
      this.motionWindow = [];
      // 关键修复（ISS-4b）：跳播时同步清空弹幕缓冲，避免回看携带未来弹幕
      this.danmakuBuffer = [];
      this.recentDanmakuHits = [];
      this.lastRadarSignature = null;
      this.lastObservedSignature = null;
      this.lastKeyframeTs = 0;
      this.lastSceneTag = "normal_plot";
    }

    resetForNewVideo() {
      this.clearTransientBuffers();
      this.lastVideoTimeSec = null;
    }

    _attachVideoListeners(video) {
      if (this.boundVideo === video) return;
      this._detachVideoListeners();
      if (!video) return;
      this.boundVideo = video;
      video.addEventListener("seeking", this._onSeekHandler);
      video.addEventListener("seeked", this._onSeekHandler);
      video.addEventListener("emptied", this._onEmptiedHandler);
      video.addEventListener("loadedmetadata", this._onEmptiedHandler);
    }

    _detachVideoListeners() {
      if (!this.boundVideo) return;
      this.boundVideo.removeEventListener("seeking", this._onSeekHandler);
      this.boundVideo.removeEventListener("seeked", this._onSeekHandler);
      this.boundVideo.removeEventListener("emptied", this._onEmptiedHandler);
      this.boundVideo.removeEventListener("loadedmetadata", this._onEmptiedHandler);
      this.boundVideo = null;
    }

    _handleSeekEvent() {
      const video = this.boundVideo || this.findAnyEpisodeVideo();
      const curTime = video && Number.isFinite(video.currentTime) ? video.currentTime : null;
      this.clearTransientBuffers();
      this.lastVideoTimeSec = curTime;
      this.onTimelineSeek(curTime);
    }

    /**
     * 查找页面中的主视频节点（不要求当前在视口内、也不要求 readyState>=2），专门用于稳定追踪剧集身份
     */
    findAnyEpisodeVideo() {
      const videos = Array.from(document.querySelectorAll("video"));
      let best = null;
      let bestArea = 0;
      for (const v of videos) {
        const rect = v.getBoundingClientRect();
        const w = rect.width || v.videoWidth || 0;
        const h = rect.height || v.videoHeight || 0;
        if (w < 120 || h < 80) continue;
        const area = w * h;
        if (area > bestArea) {
          bestArea = area;
          best = v;
        }
      }
      return best;
    }

    /**
     * 稳定的剧集标识（修复 ISS-5）：
     * - 有明确视频/番剧路径（如 B站 /video/BV...、/bangumi/play/ep...）时，仅以标准化 URL（路径+选集参数）为准，
     *   同集切换清晰度导致 blob: currentSrc 变化时绝不清空整集剧情记忆！
     * - 仅在无具体路径的根页面才回退使用 currentSrc
     */
    _computeStableEpisodeKey(video) {
      let urlBase = "";
      let hasSpecificPath = false;
      try {
        const u = new URL(location.href);
        const epParam =
          u.searchParams.get("p") ||
          u.searchParams.get("ep") ||
          u.searchParams.get("episode") ||
          u.searchParams.get("v") ||
          "";
        hasSpecificPath = u.pathname.length > 1 || Boolean(epParam);
        urlBase = `${u.origin}${u.pathname}${epParam ? `?ep=${epParam}` : ""}`;
      } catch {
        urlBase = location.href.split("#")[0];
      }

      if (hasSpecificPath) {
        return `${urlBase}::page`;
      }

      const src = video ? (video.currentSrc || video.src || "") : "";
      if (!src && this.confirmedEpisodeKey && this.confirmedEpisodeKey.startsWith(`${urlBase}::`)) {
        return this.confirmedEpisodeKey;
      }
      return `${urlBase}::${src}`;
    }

    _checkEpisodeSwitch(video = this.findAnyEpisodeVideo()) {
      // 页面暂时找不到任何视频节点（如滚动加载中），保留已确认剧集记忆（ISS-4a）
      if (!video && this.confirmedEpisodeKey) {
        let curUrlBase = "";
        try {
          const u = new URL(location.href);
          const epParam = u.searchParams.get("p") || u.searchParams.get("ep") || u.searchParams.get("episode") || "";
          curUrlBase = `${u.origin}${u.pathname}${epParam ? `?ep=${epParam}` : ""}`;
        } catch {
          curUrlBase = location.href.split("#")[0];
        }
        if (this.confirmedEpisodeKey.startsWith(`${curUrlBase}::`)) {
          return false;
        }
      }

      const nextKey = this._computeStableEpisodeKey(video);
      if (this.confirmedEpisodeKey && nextKey !== this.confirmedEpisodeKey) {
        this.confirmedEpisodeKey = nextKey;
        this.resetForNewVideo();
        this.onMediaChange(nextKey);
        return true;
      }
      if (!this.confirmedEpisodeKey && nextKey) {
        this.confirmedEpisodeKey = nextKey;
      }
      return false;
    }

    /**
     * 仅返回当前在视口内且可绘制的主视频，用于安全截屏与画面观察
     */
    findMainVideo() {
      const videos = Array.from(document.querySelectorAll("video"));
      let best = null;
      let bestArea = 0;

      for (const v of videos) {
        const rect = v.getBoundingClientRect();
        if (rect.width < 120 || rect.height < 80) continue;
        if (
          rect.bottom <= 0 ||
          rect.right <= 0 ||
          rect.top >= window.innerHeight ||
          rect.left >= window.innerWidth
        ) {
          continue;
        }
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
      const episodeVideo = this.findAnyEpisodeVideo();
      this._attachVideoListeners(episodeVideo);
      this._checkEpisodeSwitch(episodeVideo);

      const visibleVideo = this.findMainVideo();
      const refVideo = visibleVideo || episodeVideo;

      const pageTitle = (document.title || "")
        .replace(/_哔哩哔哩_bilibili$/i, "")
        .trim()
        .slice(0, 120);
      const pageDescription = this.getPageDescription();
      const sceneTag = this.getSceneTag();

      if (!refVideo) {
        return {
          hasVideo: false,
          hasVisibleVideo: false,
          isPlaying: false,
          pageTitle,
          pageDescription,
          videoTimeText: "",
          videoTimeSec: null,
          sceneTag,
          recentDanmaku: this.danmakuBuffer.slice(-8)
        };
      }

      const isPlaying = !refVideo.paused && !refVideo.ended && refVideo.readyState >= 2;
      const videoTimeSec = Number.isFinite(refVideo.currentTime) ? refVideo.currentTime : null;
      return {
        hasVideo: Boolean(visibleVideo),
        hasVisibleVideo: Boolean(visibleVideo),
        isPlaying,
        pageTitle,
        pageDescription,
        videoTimeText: formatSeconds(videoTimeSec),
        videoTimeSec,
        sceneTag,
        recentDanmaku: this.danmakuBuffer.slice(-8),
        video: visibleVideo
      };
    }

    /**
     * 抓取当前帧并与近期同时间线关键帧拼成 2x2 高清四格
     * 返回 signature 快照，由调用方在模型成功响应后再调用 commitObservedSignature(sig)
     */
    async captureFrame(options = {}) {
      const useStoryboard = options.storyboard !== false;
      const singleMaxWidth = options.maxWidth || 768;
      const quality = options.quality || 0.8;
      const video = this.findMainVideo();

      if (!video) {
        return { dataUrl: null, diffScore: 0, source: "none", frameCount: 0, signature: null };
      }

      let current = null;
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        current = this._captureFromVideoElement(video, singleMaxWidth, quality, true);
      }
      if (!current) {
        current = await this._captureFromVisibleTab(video, singleMaxWidth, quality);
      }
      if (!current || !current.dataUrl) {
        return { dataUrl: null, diffScore: 0, source: "none", frameCount: 0, signature: null };
      }

      const curTimeSec = Number.isFinite(video.currentTime) ? video.currentTime : null;
      const timeText = formatSeconds(curTimeSec);

      const recentValid = this.frameRing.filter((f) => {
        if (curTimeSec !== null && Number.isFinite(f.videoTimeSec)) {
          const delta = curTimeSec - f.videoTimeSec;
          return delta >= 0.8 && delta <= 24;
        }
        const wallDelta = Date.now() - f.ts;
        return wallDelta >= 1200 && wallDelta <= 22000;
      });

      if (useStoryboard && recentValid.length >= 1) {
        const picked = this._pickEvenly(recentValid, 3);
        const framesToStitch = picked.concat([
          { dataUrl: current.dataUrl, timeText, videoTimeSec: curTimeSec, ts: Date.now() }
        ]);
        const stitched = await this._stitchGrid(framesToStitch, quality);
        if (stitched) {
          return {
            dataUrl: stitched,
            diffScore: current.diffScore,
            source: current.source,
            frameCount: framesToStitch.length,
            signature: current.signature || null
          };
        }
      }

      return {
        dataUrl: current.dataUrl,
        diffScore: current.diffScore,
        source: current.source,
        frameCount: 1,
        signature: current.signature || null
      };
    }

    commitObservedSignature(sig) {
      if (sig) {
        this.lastObservedSignature = sig;
      }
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
      const episodeVideo = this.findAnyEpisodeVideo();
      this._attachVideoListeners(episodeVideo);
      if (this._checkEpisodeSwitch(episodeVideo)) return;

      const video = this.findMainVideo();
      if (!video || video.paused || video.ended || video.readyState < 2) return;

      const curTimeSec = Number.isFinite(video.currentTime) ? video.currentTime : null;
      if (
        curTimeSec !== null &&
        this.lastVideoTimeSec !== null &&
        (curTimeSec < this.lastVideoTimeSec - 1.5 || curTimeSec - this.lastVideoTimeSec > 4.5)
      ) {
        this.clearTransientBuffers();
        this.lastVideoTimeSec = curTimeSec;
        this.onTimelineSeek(curTimeSec);
        return;
      }
      this.lastVideoTimeSec = curTimeSec;

      const diff = this._measureRadarDiff(video);
      if (diff === null) return;

      const now = Date.now();
      this.motionWindow.push({ ts: now, diff });
      if (this.motionWindow.length > 10) this.motionWindow.shift();

      const sinceLastKey = now - this.lastKeyframeTs;
      const shouldStoreKeyframe =
        (diff >= 0.11 && sinceLastKey >= 1500) || sinceLastKey >= 3500;

      if (shouldStoreKeyframe) {
        const shot = this._captureFromVideoElement(video, 512, 0.76, false);
        if (shot && shot.dataUrl) {
          this.lastKeyframeTs = now;
          this.frameRing.push({
            dataUrl: shot.dataUrl,
            timeText: formatSeconds(curTimeSec),
            videoTimeSec: curTimeSec,
            ts: now,
            diff
          });
          if (this.frameRing.length > 8) {
            this.frameRing = this.frameRing.slice(-8);
          }
        }
      }

      const tag = this.getSceneTag();
      if (tag === "action_intense") {
        this.onHighEnergy("action_intense", curTimeSec);
      }
    }

    _extractSignature(source, useRadarCanvas = false) {
      const ctx = useRadarCanvas ? this.radarCtx : this.thumbCtx;
      ctx.drawImage(source, 0, 0, 32, 18);
      const data = ctx.getImageData(0, 0, 32, 18).data;
      const sig = new Uint8Array(32 * 18);
      for (let i = 0, j = 0; i < data.length; i += 4, j++) {
        sig[j] = (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10;
      }
      return sig;
    }

    _resetRadarCanvas() {
      this.radarCanvas = document.createElement("canvas");
      this.radarCanvas.width = 32;
      this.radarCanvas.height = 18;
      this.radarCtx = this.radarCanvas.getContext("2d", { willReadFrequently: true });
    }

    _diffSignatures(a, b) {
      if (!a || !b || a.length !== b.length) return 1;
      let sum = 0;
      for (let i = 0; i < a.length; i++) {
        sum += Math.abs(a[i] - b[i]);
      }
      return sum / (a.length * 255);
    }

    _measureRadarDiff(video) {
      try {
        const sig = this._extractSignature(video, true);
        // 关键修复（ISS-9）：首帧仅建立基线，不把初始 diff=1 塞进运动窗口误判打戏
        if (!this.lastRadarSignature) {
          this.lastRadarSignature = sig;
          return null;
        }
        const diff = this._diffSignatures(sig, this.lastRadarSignature);
        this.lastRadarSignature = sig;
        return diff;
      } catch {
        this._resetRadarCanvas();
        return null;
      }
    }

    _sampleSubtitlesAndDanmaku() {
      const video = this.findAnyEpisodeVideo();
      const curTimeSec = video && Number.isFinite(video.currentTime) ? video.currentTime : null;
      const timeText = formatSeconds(curTimeSec);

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
          if (text) this.onSubtitle(text, timeText, curTimeSec);
          break;
        }
      }

      if (video && video.textTracks) {
        for (let i = 0; i < video.textTracks.length; i++) {
          const track = video.textTracks[i];
          if (track.mode === "showing" && track.activeCues && track.activeCues.length > 0) {
            const cueText = Array.from(track.activeCues)
              .map((c) => (c.text || "").replace(/<[^>]+>/g, "").trim())
              .filter(Boolean)
              .join(" ")
              .slice(0, 100);
            if (cueText) this.onSubtitle(cueText, timeText, curTimeSec);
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
        this.onHighEnergy("danmaku_burst", curTimeSec);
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

    _captureFromVideoElement(video, maxWidth, quality, compareObserved = true) {
      try {
        const scale = Math.min(1, maxWidth / video.videoWidth);
        const w = Math.max(64, Math.round(video.videoWidth * scale));
        const h = Math.max(36, Math.round(video.videoHeight * scale));
        this.canvas.width = w;
        this.canvas.height = h;
        this.ctx.drawImage(video, 0, 0, w, h);

        let diffScore = 1;
        let signature = null;
        if (compareObserved) {
          signature = this._extractSignature(this.canvas);
          diffScore = this._diffSignatures(signature, this.lastObservedSignature);
        }
        const dataUrl = this.canvas.toDataURL("image/jpeg", quality);
        return { dataUrl, diffScore, source: "video", signature };
      } catch {
        return null;
      }
    }

    async _captureFromVisibleTab(video, maxWidth, quality) {
      if (!video || document.visibilityState !== "visible") {
        return { dataUrl: null, diffScore: 0, source: "none", signature: null };
      }
      const startEpisodeKey = this.confirmedEpisodeKey;
      const rectBefore = video.getBoundingClientRect();
      const visLeft = Math.max(0, rectBefore.left);
      const visTop = Math.max(0, rectBefore.top);
      const visRight = Math.min(window.innerWidth, rectBefore.right);
      const visBottom = Math.min(window.innerHeight, rectBefore.bottom);
      const visW = visRight - visLeft;
      const visH = visBottom - visTop;

      if (visW < 120 || visH < 80) {
        return { dataUrl: null, diffScore: 0, source: "none", signature: null };
      }

      const resp = await chrome.runtime.sendMessage({ type: "CAPTURE_TAB" });
      if (!resp || !resp.ok || !resp.dataUrl) {
        return { dataUrl: null, diffScore: 0, source: "none", signature: null };
      }

      // 关键修复（ISS-7a）：异步收到截屏后复核页面可见性、视频身份与位置，防止切标签页/滚屏误裁
      if (document.visibilityState !== "visible") {
        return { dataUrl: null, diffScore: 0, source: "none", signature: null };
      }
      if (this.findMainVideo() !== video || this.confirmedEpisodeKey !== startEpisodeKey) {
        return { dataUrl: null, diffScore: 0, source: "none", signature: null };
      }
      const rectAfter = video.getBoundingClientRect();
      if (
        Math.abs(rectAfter.left - rectBefore.left) > 24 ||
        Math.abs(rectAfter.top - rectBefore.top) > 24 ||
        Math.abs(rectAfter.width - rectBefore.width) > 24 ||
        Math.abs(rectAfter.height - rectBefore.height) > 24
      ) {
        return { dataUrl: null, diffScore: 0, source: "none", signature: null };
      }

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = resp.dataUrl;
      });

      const dpr = window.devicePixelRatio || 1;
      const sx = Math.max(0, Math.round(visLeft * dpr));
      const sy = Math.max(0, Math.round(visTop * dpr));
      const sw = Math.min(img.width - sx, Math.round(visW * dpr));
      const sh = Math.min(img.height - sy, Math.round(visH * dpr));
      if (sw < 64 || sh < 36) {
        return { dataUrl: null, diffScore: 0, source: "none", signature: null };
      }

      const scale = Math.min(1, maxWidth / sw);
      const w = Math.max(64, Math.round(sw * scale));
      const h = Math.max(36, Math.round(sh * scale));

      this.canvas.width = w;
      this.canvas.height = h;
      this.ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);

      const signature = this._extractSignature(this.canvas);
      const diffScore = this._diffSignatures(signature, this.lastObservedSignature);
      const dataUrl = this.canvas.toDataURL("image/jpeg", quality);
      return { dataUrl, diffScore, source: "tab", signature };
    }
  }

  AC.VideoWatcher = VideoWatcher;
})(typeof globalThis !== "undefined" ? globalThis : this);
