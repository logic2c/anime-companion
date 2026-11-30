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
      this.thumbCanvas = document.createElement("canvas");
      this.thumbCanvas.width = 32;
      this.thumbCanvas.height = 18;
      this.thumbCtx = this.thumbCanvas.getContext("2d", { willReadFrequently: true });
      this.lastSignature = null;
    }

    /**
     * 找到当前页面面积最大的可见 <video> 元素
     */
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

    getContextInfo() {
      const video = this.findMainVideo();
      const pageTitle = (document.title || "").trim().slice(0, 120);
      if (!video) {
        return {
          hasVideo: false,
          isPlaying: false,
          pageTitle,
          videoTimeText: ""
        };
      }
      const isPlaying = !video.paused && !video.ended && video.readyState >= 2;
      return {
        hasVideo: true,
        isPlaying,
        pageTitle,
        videoTimeText: formatSeconds(video.currentTime),
        video
      };
    }

    /**
     * 截取低分辨率画面（宽 <= 512px）
     * 优先直接从 <video> 绘制；遇跨域污染时自动通过后台 captureVisibleTab 兜底并裁剪视频区域
     */
    async captureFrame(options = {}) {
      const maxWidth = options.maxWidth || 512;
      const quality = options.quality || 0.65;
      const video = this.findMainVideo();

      if (video && video.videoWidth > 0 && video.videoHeight > 0) {
        const direct = this._captureFromVideoElement(video, maxWidth, quality);
        if (direct) return direct;
      }

      return this._captureFromVisibleTab(video, maxWidth, quality);
    }

    _captureFromVideoElement(video, maxWidth, quality) {
      try {
        const scale = Math.min(1, maxWidth / video.videoWidth);
        const w = Math.max(64, Math.round(video.videoWidth * scale));
        const h = Math.max(36, Math.round(video.videoHeight * scale));
        this.canvas.width = w;
        this.canvas.height = h;
        this.ctx.drawImage(video, 0, 0, w, h);

        const diffScore = this._computeDiffFromCanvas(this.canvas);
        const dataUrl = this.canvas.toDataURL("image/jpeg", quality);
        return { dataUrl, diffScore, source: "video" };
      } catch {
        // 跨域 video 会抛出 SecurityError，自动走截屏兜底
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

    /**
     * 极轻量帧差检测（0~1），用来跳过完全静止的画面以省 API 费用
     */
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
