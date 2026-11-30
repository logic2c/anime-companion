(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});

  /**
   * 双模式语音输入控制器：
   * 1. webspeech：浏览器原生 Web Speech API（免费零配置，依赖浏览器语音服务）
   * 2. stt_api：前端能量检测（VAD）自动分段录音 + 后台 OpenAI 兼容 STT API（国内直连稳定）
   */
  class VoiceInputController {
    constructor(callbacks = {}) {
      this.onTranscript = callbacks.onTranscript || (() => {});
      this.onStatusChange = callbacks.onStatusChange || (() => {});
      this.onError = callbacks.onError || (() => {});

      this.active = false;
      this.settings = null;

      // Web Speech API 状态
      this.recognition = null;
      this.restartTimer = null;

      // VAD + MediaRecorder 状态
      this.mediaStream = null;
      this.audioCtx = null;
      this.analyser = null;
      this.vadTimer = null;
      this.recorder = null;
      this.audioChunks = [];
      this.isRecordingUtterance = false;
      this.silenceStartAt = 0;
      this.speechStartAt = 0;
    }

    async start(voiceSettings) {
      this.stop();
      this.settings = voiceSettings || {};
      this.active = true;

      if (this.settings.mode === "stt_api") {
        await this._startVadRecorder();
      } else {
        this._startWebSpeech();
      }
    }

    stop() {
      this.active = false;
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      if (this.recognition) {
        try {
          this.recognition.onend = null;
          this.recognition.stop();
        } catch {}
        this.recognition = null;
      }
      this._stopVadRecorder();
      this.onStatusChange("idle", "语音已关闭");
    }

    _startWebSpeech() {
      const SpeechRecognition =
        window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognition) {
        this.active = false;
        this.onError("当前浏览器不支持原生 Web Speech API，请在设置中切换为「STT 接口模式」。");
        this.onStatusChange("error", "不支持原生语音");
        return;
      }

      const rec = new SpeechRecognition();
      rec.lang = this.settings.lang || "zh-CN";
      rec.continuous = true;
      rec.interimResults = false;

      rec.onstart = () => {
        this.onStatusChange("listening", "正在聆听...");
      };

      rec.onresult = (event) => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          if (res.isFinal) {
            const text = (res[0]?.transcript || "").trim();
            if (text.length >= 2) {
              this.onTranscript(text);
            }
          }
        }
      };

      rec.onerror = (event) => {
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          this.active = false;
          this.onError("麦克风权限被拒绝，请在浏览器地址栏允许当前页面使用麦克风。");
          this.onStatusChange("error", "无麦克风权限");
        } else if (event.error === "network") {
          this.onError(
            "浏览器原生语音服务连接失败（国内直连常见），建议在设置页切换为「STT API 模式」。"
          );
          this.onStatusChange("error", "原生语音网络失败");
          this.active = false;
        }
      };

      rec.onend = () => {
        if (this.active) {
          this.restartTimer = setTimeout(() => {
            if (this.active) {
              try {
                rec.start();
              } catch {}
            }
          }, 400);
        }
      };

      this.recognition = rec;
      try {
        rec.start();
      } catch (err) {
        this.active = false;
        this.onError(`启动语音识别失败：${err.message}`);
      }
    }

    async _startVadRecorder() {
      try {
        this.mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
      } catch (err) {
        this.active = false;
        this.onError(`无法打开麦克风：${err.message}`);
        this.onStatusChange("error", "麦克风打开失败");
        return;
      }

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx();
      const source = this.audioCtx.createMediaStreamSource(this.mediaStream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 1024;
      source.connect(this.analyser);

      const dataArray = new Float32Array(this.analyser.fftSize);
      const threshold = Number(this.settings.vadThreshold) || 0.025;
      const silenceMs = Number(this.settings.vadSilenceMs) || 1100;

      this.onStatusChange("listening", "正在聆听（VAD）...");

      this.vadTimer = setInterval(() => {
        if (!this.active || !this.analyser) return;
        this.analyser.getFloatTimeDomainData(dataArray);
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
          sum += dataArray[i] * dataArray[i];
        }
        const rms = Math.sqrt(sum / dataArray.length);
        const now = Date.now();

        if (rms >= threshold) {
          this.silenceStartAt = 0;
          if (!this.isRecordingUtterance) {
            this._beginUtterance();
          }
        } else if (this.isRecordingUtterance) {
          if (!this.silenceStartAt) {
            this.silenceStartAt = now;
          } else if (now - this.silenceStartAt >= silenceMs) {
            this._finishUtterance();
          }
        }

        // 单段最长 15 秒，防止环境噪音一直录
        if (this.isRecordingUtterance && now - this.speechStartAt > 15000) {
          this._finishUtterance();
        }
      }, 120);
    }

    _beginUtterance() {
      if (!this.mediaStream) return;
      this.audioChunks = [];
      this.isRecordingUtterance = true;
      this.speechStartAt = Date.now();
      this.silenceStartAt = 0;
      this.onStatusChange("recording", "正在听你说话...");

      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";

      this.recorder = new MediaRecorder(this.mediaStream, { mimeType });
      this.recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.audioChunks.push(e.data);
      };
      this.recorder.onstop = async () => {
        const duration = Date.now() - this.speechStartAt;
        if (duration < 450 || this.audioChunks.length === 0) {
          if (this.active) this.onStatusChange("listening", "正在聆听（VAD）...");
          return;
        }
        const blob = new Blob(this.audioChunks, { type: mimeType });
        await this._sendBlobToStt(blob, mimeType);
      };
      this.recorder.start();
    }

    _finishUtterance() {
      this.isRecordingUtterance = false;
      if (this.recorder && this.recorder.state !== "inactive") {
        try {
          this.recorder.stop();
        } catch {}
      }
    }

    async _sendBlobToStt(blob, mimeType) {
      this.onStatusChange("transcribing", "识别语音中...");
      try {
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const result = String(reader.result || "");
            const idx = result.indexOf(",");
            resolve(idx >= 0 ? result.slice(idx + 1) : result);
          };
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });

        const resp = await chrome.runtime.sendMessage({
          type: "STT_TRANSCRIBE",
          payload: {
            voice: this.settings,
            audioBase64: base64,
            mimeType
          }
        });

        if (resp && resp.ok && resp.text) {
          this.onTranscript(resp.text);
        } else if (resp && !resp.ok) {
          this.onError(resp.error || "语音识别失败");
        }
      } catch (err) {
        this.onError(`语音上传失败：${err.message}`);
      } finally {
        if (this.active) {
          this.onStatusChange("listening", "正在聆听（VAD）...");
        }
      }
    }

    _stopVadRecorder() {
      if (this.vadTimer) {
        clearInterval(this.vadTimer);
        this.vadTimer = null;
      }
      this.isRecordingUtterance = false;
      if (this.recorder && this.recorder.state !== "inactive") {
        try {
          this.recorder.onstop = null;
          this.recorder.stop();
        } catch {}
      }
      this.recorder = null;
      if (this.audioCtx) {
        try {
          this.audioCtx.close();
        } catch {}
        this.audioCtx = null;
      }
      if (this.mediaStream) {
        this.mediaStream.getTracks().forEach((t) => t.stop());
        this.mediaStream = null;
      }
    }
  }

  AC.VoiceInputController = VoiceInputController;
})(typeof globalThis !== "undefined" ? globalThis : this);
