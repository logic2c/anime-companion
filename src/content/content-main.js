(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});

  class CompanionController {
    constructor() {
      this.settings = null;
      this.watcher = new AC.VideoWatcher({
        onHighEnergy: (sceneTag) => this.handleHighEnergyTrigger(sceneTag)
      });
      this.ui = new AC.AvatarUI({
        onToggleWatch: () => this.toggleWatching(),
        onToggleVoice: () => this.toggleVoice(),
        onPeekNow: () => this.triggerWatchTick(true),
        onUserText: (text) => this.handleUserMessage(text),
        onHide: () => this.deactivate()
      });
      this.voice = new AC.VoiceInputController({
        onTranscript: (text) => this.handleUserMessage(text),
        onStatusChange: (state, label) => {
          const level =
            state === "error"
              ? "error"
              : state === "listening" || state === "recording"
              ? "active"
              : "normal";
          this.ui.setStatus(label, level);
        },
        onError: (msg) => {
          this.ui.showSpeech(msg, "speechless", { durationMs: 6000 });
          this.listening = false;
          this.ui.setControlState({ listening: false });
        }
      });

      this.enabled = false;
      this.watching = false;
      this.listening = false;
      this.watchTimer = null;
      this.isBusy = false;
      this.lastSpokeAt = 0;
      this.lastHighEnergyTriggerAt = 0;
      this.lastActiveVideoAt = Date.now();
      this.isSleepy = false;
      this.idleCheckTimer = null;

      // 双层记忆：本集剧情脉络本 + 短期对话滑窗
      this.currentPageUrl = location.href;
      this.storyMemory = []; // { text, videoTime, ts }
      this.recentHistory = [];

      this._bindRuntimeMessages();
      AC.onSettingsChanged((next) => {
        this.settings = next;
        this.ui.updateSettings(next);
        if (this.watching) {
          this._restartWatchLoop();
        }
      });
    }

    async activate() {
      this.settings = await AC.getSettings();
      this.ui.mount(this.settings);
      this.enabled = true;
      this.watching = true;
      this._syncUrlState();
      this.watcher.startBackgroundSampling();
      this._restartWatchLoop();
      this._startIdleMonitor();
      this.ui.setControlState({ watching: this.watching, listening: this.listening });

      if (!this._isLlmReady()) {
        this.ui.showSpeech(
          "还没配置模型或登录 ChatGPT 哦，点插件图标打开设置页配一下就能一起看番啦！",
          "thinking"
        );
        this.ui.setStatus("请先配置模型", "error");
      } else {
        this.ui.showSpeech("就位啦，直接播放我就陪你一起看～", "happy", { durationMs: 4200 });
        this.ui.setStatus("看番陪伴中", "active");
      }
    }

    deactivate() {
      this.enabled = false;
      this.watching = false;
      this.listening = false;
      this._stopWatchLoop();
      this._stopIdleMonitor();
      this.watcher.stopBackgroundSampling();
      this.voice.stop();
      this.ui.hide();
    }

    toggleWatching() {
      if (!this.enabled) return;
      this.watching = !this.watching;
      if (this.watching) {
        this._restartWatchLoop();
        this.ui.setStatus("看番陪伴中", "active");
      } else {
        this._stopWatchLoop();
        this.ui.setStatus("自动看番已暂停", "normal");
      }
      this.ui.setControlState({ watching: this.watching });
    }

    async toggleVoice() {
      if (!this.enabled) return;
      if (this.listening) {
        this.listening = false;
        this.voice.stop();
        this.ui.setControlState({ listening: false });
        this.ui.setStatus(
          this.watching ? "看番陪伴中" : "待命中",
          this.watching ? "active" : "normal"
        );
      } else {
        this.settings = await AC.getSettings();
        this.listening = true;
        this.ui.setControlState({ listening: true });
        await this.voice.start(this.settings.voice);
      }
    }

    _syncUrlState() {
      if (location.href !== this.currentPageUrl) {
        this.currentPageUrl = location.href;
        this.storyMemory = [];
        this.recentHistory = [];
        this.watcher.resetForNewVideo();
      }
    }

    _restartWatchLoop() {
      this._stopWatchLoop();
      const intervalSec = Math.max(
        8,
        Number(this.settings?.prompt?.watchIntervalSec) || 16
      );
      this.watchTimer = setInterval(() => {
        this.triggerWatchTick(false);
      }, intervalSec * 1000);
    }

    _stopWatchLoop() {
      if (this.watchTimer) {
        clearInterval(this.watchTimer);
        this.watchTimer = null;
      }
    }

    _startIdleMonitor() {
      this._stopIdleMonitor();
      this.lastActiveVideoAt = Date.now();
      this.isSleepy = false;
      this.idleCheckTimer = setInterval(() => {
        if (!this.enabled || this.isBusy) return;
        this._syncUrlState();
        const ctx = this.watcher.getContextInfo();
        if (ctx.isPlaying) {
          this.lastActiveVideoAt = Date.now();
          if (this.isSleepy) {
            this.isSleepy = false;
            this.ui.setEmotion("neutral", true);
          }
        } else if (!this.isSleepy && Date.now() - this.lastActiveVideoAt > 45000) {
          this.isSleepy = true;
          this.ui.setEmotion("sleepy", true);
        }
      }, 6000);
    }

    _stopIdleMonitor() {
      if (this.idleCheckTimer) {
        clearInterval(this.idleCheckTimer);
        this.idleCheckTimer = null;
      }
    }

    _isLlmReady() {
      if (!this.settings || !this.settings.llm) return false;
      if (this.settings.llm.provider === "chatgpt_oauth") {
        return Boolean(this.settings.llm.model);
      }
      return Boolean(this.settings.llm.apiKey);
    }

    /**
     * 高能事件驱动唤醒：激烈打戏或弹幕爆发时，不等常规长冷却，满足 10 秒最短间隔即响应
     */
    handleHighEnergyTrigger(sceneTag) {
      if (!this.enabled || !this.watching || this.isBusy) return;
      const now = Date.now();
      if (now - this.lastSpokeAt < 10000) return;
      if (now - this.lastHighEnergyTriggerAt < 11000) return;
      this.lastHighEnergyTriggerAt = now;
      this.triggerWatchTick(false, sceneTag);
    }

    _computeBubbleDuration(text) {
      const base = Number(this.settings?.avatar?.bubbleDurationMs) || 7500;
      const len = (text || "").length;
      if (len <= 28) return base;
      return Math.min(18000, Math.max(base, 5500 + len * 130));
    }

    async triggerWatchTick(force = false, overrideSceneTag = null) {
      if (!this.enabled || this.isBusy) return;
      this._syncUrlState();
      if (!this.settings) this.settings = await AC.getSettings();
      if (!this._isLlmReady()) {
        if (force) {
          this.ui.showSpeech("还没有配置 API Key 或登录 ChatGPT，请先去设置页配好哦。", "thinking");
        }
        return;
      }

      const ctx = this.watcher.getContextInfo();
      if (!force && (!ctx.hasVideo || !ctx.isPlaying)) {
        return;
      }

      const sceneTag = overrideSceneTag || ctx.sceneTag || "normal_plot";
      const isHighEnergy = sceneTag === "action_intense" || sceneTag === "danmaku_burst";
      const normalCooldownMs =
        Math.max(10, Number(this.settings?.prompt?.cooldownSec) || 22) * 1000;
      const effectiveCooldownMs = isHighEnergy
        ? Math.min(10000, normalCooldownMs)
        : normalCooldownMs;

      if (!force && Date.now() - this.lastSpokeAt < effectiveCooldownMs) {
        return;
      }

      this.isBusy = true;
      if (force) {
        this.ui.setEmotion("thinking", false);
        this.ui.setStatus("瞄一眼画面...", "active");
      }

      try {
        const frame = await this.watcher.captureFrame({
          storyboard: true,
          maxWidth: 768,
          quality: 0.8
        });
        if (!frame.dataUrl) {
          if (force) this.ui.showSpeech("没截到画面呢，换个视频页面试试？", "speechless");
          return;
        }
        if (!force && !isHighEnergy && frame.diffScore < 0.015) {
          return;
        }

        const systemPrompt = AC.buildSystemPrompt(this.settings, "watch", sceneTag);
        const userText = AC.buildUserTurnText({
          triggerType: "watch",
          sceneTag,
          pageTitle: ctx.pageTitle,
          pageDescription: ctx.pageDescription,
          videoTimeText: ctx.videoTimeText,
          frameCount: frame.frameCount || 1,
          recentSubtitles: ctx.recentSubtitles,
          recentDanmaku: ctx.recentDanmaku,
          storyMemory: this.storyMemory,
          recentHistory: this.recentHistory
        });

        const llmConfig = {
          ...this.settings.llm,
          maxTokens: Math.max(240, Number(this.settings.llm.maxTokens) || 260)
        };

        const resp = await chrome.runtime.sendMessage({
          type: "LLM_CHAT",
          payload: {
            llm: llmConfig,
            systemPrompt,
            userText,
            imageDataUrl: frame.dataUrl
          }
        });

        if (!resp || !resp.ok) {
          if (force) {
            this.ui.showSpeech(`接口出错：${resp?.error || "未知错误"}`, "speechless");
          }
          return;
        }

        const parsed = AC.parseCompanionResponse(resp.rawText, "watch");
        if (parsed.storyNote) {
          this._pushStoryNote(parsed.storyNote, ctx.videoTimeText);
        }

        if (parsed.speak && parsed.text) {
          this.lastSpokeAt = Date.now();
          this._pushHistory("assistant", parsed.text, ctx.videoTimeText);
          this.ui.showSpeech(parsed.text, parsed.emotion, {
            durationMs: this._computeBubbleDuration(parsed.text)
          });
        } else if (force) {
          this.ui.showSpeech("这会儿画面挺平稳的，先专心看吧～", "neutral", { durationMs: 3500 });
        }
      } catch (err) {
        if (force) {
          this.ui.showSpeech(`出错了：${err.message}`, "speechless");
        }
      } finally {
        this.isBusy = false;
        this.ui.setStatus(
          this.listening ? "正在聆听..." : this.watching ? "看番陪伴中" : "待命中",
          this.watching || this.listening ? "active" : "normal"
        );
      }
    }

    async handleUserMessage(text) {
      const cleanText = (text || "").trim();
      if (!cleanText || !this.enabled) return;
      this._syncUrlState();
      if (!this.settings) this.settings = await AC.getSettings();
      if (!this._isLlmReady()) {
        this.ui.showSpeech("请先在设置页填写 API Key 或登录 ChatGPT 再聊天哦。", "thinking");
        return;
      }

      const ctx = this.watcher.getContextInfo();
      this.isBusy = true;
      this.ui.setEmotion("thinking", true);
      this.ui.setStatus("思考回复中...", "active");
      this._pushHistory("user", cleanText, ctx.videoTimeText);

      try {
        const frame = await this.watcher.captureFrame({
          storyboard: true,
          maxWidth: 768,
          quality: 0.8
        });
        const systemPrompt = AC.buildSystemPrompt(this.settings, "user", ctx.sceneTag);
        const userText = AC.buildUserTurnText({
          triggerType: "user",
          sceneTag: ctx.sceneTag,
          userMessage: cleanText,
          pageTitle: ctx.pageTitle,
          pageDescription: ctx.pageDescription,
          videoTimeText: ctx.videoTimeText,
          frameCount: frame.frameCount || 1,
          recentSubtitles: ctx.recentSubtitles,
          recentDanmaku: ctx.recentDanmaku,
          storyMemory: this.storyMemory,
          recentHistory: this.recentHistory.slice(0, -1)
        });

        // 用户主动提问/聊天时放宽 maxTokens，方便清晰解释剧情前因后果
        const llmConfig = {
          ...this.settings.llm,
          maxTokens: Math.max(480, Number(this.settings.llm.maxTokens) || 260)
        };

        const resp = await chrome.runtime.sendMessage({
          type: "LLM_CHAT",
          payload: {
            llm: llmConfig,
            systemPrompt,
            userText,
            imageDataUrl: frame.dataUrl
          }
        });

        if (!resp || !resp.ok) {
          this.ui.showSpeech(`回复失败：${resp?.error || "接口异常"}`, "speechless");
          return;
        }

        const parsed = AC.parseCompanionResponse(resp.rawText, "user");
        if (parsed.storyNote) {
          this._pushStoryNote(parsed.storyNote, ctx.videoTimeText);
        }

        const replyText = parsed.text || "嗯嗯，我在听呢！";
        this.lastSpokeAt = Date.now();
        this._pushHistory("assistant", replyText, ctx.videoTimeText);
        this.ui.showSpeech(replyText, parsed.emotion, {
          durationMs: this._computeBubbleDuration(replyText)
        });
      } catch (err) {
        this.ui.showSpeech(`出错了：${err.message}`, "speechless");
      } finally {
        this.isBusy = false;
        this.ui.setStatus(
          this.listening ? "正在聆听..." : this.watching ? "看番陪伴中" : "待命中",
          this.watching || this.listening ? "active" : "normal"
        );
      }
    }

    _pushStoryNote(noteText, videoTime = "") {
      const clean = (noteText || "").trim();
      if (!clean) return;
      const last = this.storyMemory[this.storyMemory.length - 1];
      if (last && last.text === clean) return;
      this.storyMemory.push({ text: clean, videoTime, ts: Date.now() });
      if (this.storyMemory.length > 14) {
        this.storyMemory = this.storyMemory.slice(-14);
      }
    }

    _pushHistory(role, text, videoTime = "") {
      this.recentHistory.push({ role, text, videoTime, ts: Date.now() });
      if (this.recentHistory.length > 12) {
        this.recentHistory = this.recentHistory.slice(-12);
      }
      this.ui.appendHistory(role, text, videoTime);
    }

    _bindRuntimeMessages() {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || !msg.type) return false;

        if (msg.type === "AC_GET_STATE") {
          sendResponse({
            enabled: this.enabled,
            watching: this.watching,
            listening: this.listening
          });
          return false;
        }

        if (msg.type === "AC_TOGGLE_COMPANION") {
          if (this.enabled) {
            this.deactivate();
            sendResponse({ enabled: false, watching: false, listening: false });
          } else {
            this.activate().then(() => {
              sendResponse({
                enabled: this.enabled,
                watching: this.watching,
                listening: this.listening
              });
            });
            return true;
          }
        }

        if (msg.type === "AC_TOGGLE_WATCH") {
          this.toggleWatching();
          sendResponse({
            enabled: this.enabled,
            watching: this.watching,
            listening: this.listening
          });
          return false;
        }

        if (msg.type === "AC_TOGGLE_VOICE") {
          this.toggleVoice().then(() => {
            sendResponse({
              enabled: this.enabled,
              watching: this.watching,
              listening: this.listening
            });
          });
          return true;
        }

        if (msg.type === "AC_PEEK_NOW") {
          if (!this.enabled) {
            this.activate().then(() => this.triggerWatchTick(true));
          } else {
            this.triggerWatchTick(true);
          }
          sendResponse({ ok: true });
          return false;
        }

        return false;
      });
    }
  }

  if (!window.__animeCompanionController) {
    window.__animeCompanionController = new CompanionController();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
