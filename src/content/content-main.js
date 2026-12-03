(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});

  const HIGH_ENERGY_MIN_COOLDOWN_MS = 10000;
  const HIGH_ENERGY_TTL_MS = 8000;
  const AUTO_REPLY_MAX_WALL_AGE_MS = 14000;
  const AUTO_REPLY_MAX_DRIFT_SEC = 12;

  class CompanionController {
    constructor() {
      this.settings = null;
      this.memory = new AC.EpisodeMemory();
      this.watcher = new AC.VideoWatcher({
        onHighEnergy: (sceneTag, videoTimeSec) =>
          this.handleHighEnergyTrigger(sceneTag, videoTimeSec),
        onSubtitle: (text, videoTimeText, videoTimeSec) =>
          this.memory.addSubtitle(text, videoTimeText, videoTimeSec),
        onTimelineSeek: () => {
          this.timelineEpoch += 1;
          this._clearPendingHighEnergy();
        },
        onMediaChange: () => {
          this.sessionEpoch += 1;
          this.timelineEpoch += 1;
          this.watchEpoch += 1;
          this.memory.reset();
          this.lastConsumedSubtitleSeq = 0;
          this._clearPendingHighEnergy();
        }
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
      this.watchTimeout = null;
      this.highEnergyFlushTimer = null;
      this.idleCheckTimer = null;

      // 双轨并发控制
      this.reqSeq = 0;
      this.activeAutoReqId = 0;
      this.activeUserReqId = 0;
      this.latestUserReqSeq = 0;
      this.consecutiveAutoErrors = 0;

      // 时代版本号：换集 / 跳播 / 暂停自动看番
      this.sessionEpoch = 0;
      this.timelineEpoch = 0;
      this.watchEpoch = 0;

      // 节奏限流：分开记录「上次自动请求」与「上次发言」，防止静默/失败高频请求（ISS-2b）
      this.lastSpokeAt = 0;
      this.lastAutoRequestAt = 0;
      this.lastConsumedSubtitleSeq = 0;
      this.pendingHighEnergy = null; // { sceneTag, videoTimeSec, triggeredAt }
      this.lastActiveVideoAt = Date.now();
      this.isSleepy = false;

      this._bindRuntimeMessages();
      AC.onSettingsChanged((next) => {
        this.settings = next;
        this.ui.updateSettings(next);
        if (this.watching) {
          this._scheduleNextWatch();
        }
      });
    }

    async activate() {
      this.settings = await AC.getSettings();
      this.ui.mount(this.settings);
      this.enabled = true;
      this.watching = true;
      this.consecutiveAutoErrors = 0;
      this.watcher.startBackgroundSampling();
      this._scheduleNextWatch(6000);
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
      this.sessionEpoch += 1;
      this.watchEpoch += 1;
      this.activeAutoReqId = 0;
      this.activeUserReqId = 0;
      this._clearPendingHighEnergy();
      this._clearWatchTimer();
      this._stopIdleMonitor();
      this.watcher.stopBackgroundSampling();
      this.voice.stop();
      this.ui.hide();
    }

    toggleWatching() {
      if (!this.enabled) return;
      this.watching = !this.watching;
      // 关键修复（ISS-5b）：暂停自动看番时递增 watchEpoch，使在途普通自动观察作废
      this.watchEpoch += 1;
      if (this.watching) {
        this.consecutiveAutoErrors = 0;
        this._scheduleNextWatch(4000);
        this.ui.setStatus("看番陪伴中", "active");
      } else {
        this._clearWatchTimer();
        this._clearPendingHighEnergy();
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
        this._restoreIdleStatus();
      } else {
        this.settings = await AC.getSettings();
        this.listening = true;
        this.ui.setControlState({ listening: true });
        await this.voice.start(this.settings.voice);
      }
    }

    _clearWatchTimer() {
      if (this.watchTimeout) {
        clearTimeout(this.watchTimeout);
        this.watchTimeout = null;
      }
    }

    _clearPendingHighEnergy() {
      this.pendingHighEnergy = null;
      if (this.highEnergyFlushTimer) {
        clearTimeout(this.highEnergyFlushTimer);
        this.highEnergyFlushTimer = null;
      }
    }

    /**
     * 计算当前因连续失败产生的指数退避间隔（上限 60 秒，ISS-2b）
     */
    _getErrorBackoffMs() {
      if (this.consecutiveAutoErrors <= 0) return 0;
      return Math.min(60000, 10000 * Math.pow(2, this.consecutiveAutoErrors - 1));
    }

    _getRemainingHighEnergyWaitMs(now = Date.now()) {
      const minGap = Math.max(HIGH_ENERGY_MIN_COOLDOWN_MS, this._getErrorBackoffMs());
      const sinceSpoke = now - this.lastSpokeAt;
      const sinceReq = now - this.lastAutoRequestAt;
      return Math.max(0, minGap - Math.min(sinceSpoke, sinceReq));
    }

    _scheduleNextWatch(customDelayMs) {
      this._clearWatchTimer();
      if (!this.enabled || !this.watching) return;

      const now = Date.now();
      const intervalMs =
        Math.max(8, Number(this.settings?.prompt?.watchIntervalSec) || 16) * 1000;
      const cooldownMs =
        Math.max(10, Number(this.settings?.prompt?.cooldownSec) || 22) * 1000;
      const backoffMs = this._getErrorBackoffMs();
      const remainingCooldown = Math.max(0, cooldownMs - (now - this.lastSpokeAt));
      const remainingBackoff = Math.max(0, backoffMs - (now - this.lastAutoRequestAt));

      const delay =
        typeof customDelayMs === "number"
          ? Math.max(1000, customDelayMs, remainingBackoff)
          : Math.max(4000, remainingCooldown > 0 ? remainingCooldown + 300 : intervalMs, remainingBackoff);

      this.watchTimeout = setTimeout(async () => {
        await this.triggerWatchTick(false);
        this._scheduleNextWatch();
      }, delay);
    }

    _startIdleMonitor() {
      this._stopIdleMonitor();
      this.lastActiveVideoAt = Date.now();
      this.isSleepy = false;
      this.idleCheckTimer = setInterval(() => {
        if (!this.enabled || this.activeAutoReqId || this.activeUserReqId) return;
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

    _restoreIdleStatus() {
      if (this.consecutiveAutoErrors >= 2) {
        this.ui.setStatus("自动观察异常", "error");
        return;
      }
      this.ui.setStatus(
        this.listening ? "正在聆听..." : this.watching ? "看番陪伴中" : "待命中",
        this.watching || this.listening ? "active" : "normal"
      );
    }

    /**
     * 高能事件合并与到期唤醒（修复 ISS-2a & ISS-2b）：
     * - 冷却中到达的孤立事件会安排一次可取消的到期定时器，冷却一到立刻触发
     * - 持续高能信号合并为最新一条，且受 lastAutoRequestAt + 错误退避限流
     */
    handleHighEnergyTrigger(sceneTag, videoTimeSec) {
      if (!this.enabled || !this.watching) return;
      const now = Date.now();

      // 合并同一段持续高能（保留原始事件时间防止不断续命）
      if (
        this.pendingHighEnergy &&
        this.pendingHighEnergy.sceneTag === sceneTag &&
        now - this.pendingHighEnergy.triggeredAt < HIGH_ENERGY_TTL_MS
      ) {
        return;
      }

      const event = { sceneTag, videoTimeSec, triggeredAt: now };
      const waitMs = this._getRemainingHighEnergyWaitMs(now);

      if (this.activeAutoReqId || this.activeUserReqId) {
        this.pendingHighEnergy = event;
        return;
      }

      if (waitMs > 0) {
        // 仅当冷却结束后事件仍未过期时才安排到期唤醒
        if (waitMs < HIGH_ENERGY_TTL_MS) {
          this.pendingHighEnergy = event;
          if (this.highEnergyFlushTimer) clearTimeout(this.highEnergyFlushTimer);
          this.highEnergyFlushTimer = setTimeout(() => {
            this.highEnergyFlushTimer = null;
            this._flushPendingHighEnergy();
          }, waitMs + 50);
        }
        return;
      }

      this._clearPendingHighEnergy();
      this.triggerWatchTick(false, event);
    }

    _flushPendingHighEnergy() {
      if (!this.pendingHighEnergy || !this.enabled || !this.watching) return;
      if (this.activeAutoReqId || this.activeUserReqId) return;

      const evt = this.pendingHighEnergy;
      const now = Date.now();
      const ageMs = now - evt.triggeredAt;
      if (ageMs > HIGH_ENERGY_TTL_MS) {
        this._clearPendingHighEnergy();
        return;
      }

      const waitMs = this._getRemainingHighEnergyWaitMs(now);
      if (waitMs > 0) {
        if (ageMs + waitMs < HIGH_ENERGY_TTL_MS) {
          if (this.highEnergyFlushTimer) clearTimeout(this.highEnergyFlushTimer);
          this.highEnergyFlushTimer = setTimeout(() => {
            this.highEnergyFlushTimer = null;
            this._flushPendingHighEnergy();
          }, waitMs + 50);
        } else {
          this._clearPendingHighEnergy();
        }
        return;
      }

      this._clearPendingHighEnergy();
      const ctx = this.watcher.getContextInfo();
      if (!ctx.isPlaying) return;
      if (
        Number.isFinite(evt.videoTimeSec) &&
        Number.isFinite(ctx.videoTimeSec) &&
        Math.abs(ctx.videoTimeSec - evt.videoTimeSec) > 10
      ) {
        return;
      }

      this.triggerWatchTick(false, evt);
    }

    _computeBubbleDuration(text) {
      const base = Number(this.settings?.avatar?.bubbleDurationMs) || 7500;
      const len = (text || "").length;
      if (len <= 28) return base;
      return Math.min(18000, Math.max(base, 5500 + len * 130));
    }

    async triggerWatchTick(force = false, highEnergyEvent = null) {
      if (!this.enabled) return;
      if (this.activeAutoReqId || this.activeUserReqId) return;

      if (!this.settings) this.settings = await AC.getSettings();
      if (!this._isLlmReady()) {
        if (force) {
          this.ui.showSpeech("还没有配置 API Key 或登录 ChatGPT，请先去设置页配好哦。", "thinking");
        }
        return;
      }

      const ctx = this.watcher.getContextInfo();
      if (!ctx.hasVideo) {
        if (force) {
          this.ui.showSpeech("当前页面没有可见的视频画面，点开番剧播放后再试试～", "thinking", {
            durationMs: 4500
          });
        }
        return;
      }
      if (!force && !ctx.isPlaying) {
        return;
      }

      const now = Date.now();
      const sceneTag = highEnergyEvent?.sceneTag || ctx.sceneTag || "normal_plot";
      const isHighEnergy = sceneTag === "action_intense" || sceneTag === "danmaku_burst";
      const normalCooldownMs =
        Math.max(10, Number(this.settings?.prompt?.cooldownSec) || 22) * 1000;
      const minGap = isHighEnergy
        ? Math.max(Math.min(HIGH_ENERGY_MIN_COOLDOWN_MS, normalCooldownMs), this._getErrorBackoffMs())
        : Math.max(normalCooldownMs, this._getErrorBackoffMs());

      if (!force && (now - this.lastSpokeAt < minGap || now - this.lastAutoRequestAt < minGap)) {
        return;
      }

      const reqId = ++this.reqSeq;
      const startSessionEpoch = this.sessionEpoch;
      const startTimelineEpoch = this.timelineEpoch;
      const startWatchEpoch = this.watchEpoch;
      const startUserSeq = this.latestUserReqSeq;
      // 关键修复（ISS-2c）：高能事件的时效基点取原始事件发生时刻，包含排队耗时
      const eventOriginWallAt = highEnergyEvent?.triggeredAt || now;
      const eventOriginVideoTimeSec = Number.isFinite(highEnergyEvent?.videoTimeSec)
        ? highEnergyEvent.videoTimeSec
        : ctx.videoTimeSec;

      this.activeAutoReqId = reqId;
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
          if (force) this.ui.showSpeech("没截到视频画面呢，刷新页面再试试？", "speechless");
          return;
        }

        const snapshotSubSeq = this.memory.getLatestSubtitleSeq();
        const hasNewSubtitles = snapshotSubSeq > this.lastConsumedSubtitleSeq;
        if (!force && !isHighEnergy && !hasNewSubtitles && frame.diffScore < 0.015) {
          return;
        }

        // 关键修复（ISS-1）：仅在实际发送 LLM_CHAT 前记录 lastAutoRequestAt，避免静态跳过吞掉高能事件
        if (!force) {
          this.lastAutoRequestAt = Date.now();
        }

        const memSlice = this.memory.buildContextSlice(ctx.videoTimeSec);
        const systemPrompt = AC.buildSystemPrompt(this.settings, "watch", sceneTag);
        const userText = AC.buildUserTurnText({
          triggerType: "watch",
          sceneTag,
          pageTitle: ctx.pageTitle,
          pageDescription: ctx.pageDescription,
          videoTimeText: ctx.videoTimeText,
          frameCount: frame.frameCount || 1,
          hasImage: true,
          earlyArc: memSlice.earlyArc,
          storyMemory: memSlice.recentStory,
          recentSubtitles: memSlice.recentSubtitles,
          recentDanmaku: ctx.recentDanmaku,
          recentHistory: memSlice.recentHistory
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

        if (!this.enabled || this.sessionEpoch !== startSessionEpoch) return;

        if (!resp || !resp.ok) {
          this.consecutiveAutoErrors += 1;
          if (force) {
            this.ui.showSpeech(`接口出错：${resp?.error || "未知错误"}`, "speechless");
          }
          return;
        }

        const parsed = AC.parseCompanionResponse(resp.rawText, "watch", sceneTag);
        // 关键修复（ISS-6）：仅在响应解析有效时才提交观察签名、字幕游标并清零错误计数
        if (!parsed.valid) {
          this.consecutiveAutoErrors += 1;
          if (force) {
            this.ui.showSpeech("刚才模型返回格式有点乱，稍后再瞄一眼试试～", "speechless");
          }
          return;
        }

        if (this.timelineEpoch === startTimelineEpoch) {
          this.watcher.commitObservedSignature(frame.signature);
          this.lastConsumedSubtitleSeq = Math.max(this.lastConsumedSubtitleSeq, snapshotSubSeq);
        }

        this.consecutiveAutoErrors = 0;

        if (parsed.storyNote && this.timelineEpoch === startTimelineEpoch) {
          this.memory.addStoryNote(parsed.storyNote, ctx.videoTimeText, ctx.videoTimeSec);
        }

        // 关键修复（ISS-5b）：非手动强制观察若期间暂停了自动看番，丢弃旧气泡
        if (!force && (!this.watching || this.watchEpoch !== startWatchEpoch)) return;
        if (this.timelineEpoch !== startTimelineEpoch) return;
        if (this.latestUserReqSeq !== startUserSeq || this.activeUserReqId) return;

        if (!force) {
          const nowCtx = this.watcher.getContextInfo();
          if (!nowCtx.isPlaying) return;
          // 关键修复（ISS-2c）：按原始事件墙钟与播放进度双校验时效，防止排队+推理过久后弹过时感叹
          if (Date.now() - eventOriginWallAt > AUTO_REPLY_MAX_WALL_AGE_MS) return;
          if (
            Number.isFinite(eventOriginVideoTimeSec) &&
            Number.isFinite(nowCtx.videoTimeSec) &&
            Math.abs(nowCtx.videoTimeSec - eventOriginVideoTimeSec) > AUTO_REPLY_MAX_DRIFT_SEC
          ) {
            return;
          }
        }

        if (parsed.speak && parsed.text) {
          this.lastSpokeAt = Date.now();
          this._pushHistory("assistant", parsed.text, ctx.videoTimeText, ctx.videoTimeSec);
          this.ui.showSpeech(parsed.text, parsed.emotion, {
            durationMs: this._computeBubbleDuration(parsed.text)
          });
        } else if (force) {
          this.ui.showSpeech("这会儿画面挺平稳的，先专心看吧～", "neutral", { durationMs: 3500 });
        }
      } catch (err) {
        this.consecutiveAutoErrors += 1;
        if (force) {
          this.ui.showSpeech(`出错了：${err.message}`, "speechless");
        }
      } finally {
        if (this.activeAutoReqId === reqId) {
          this.activeAutoReqId = 0;
        }
        if (!this.activeUserReqId) {
          this._restoreIdleStatus();
          this._flushPendingHighEnergy();
        }
      }
    }

    async handleUserMessage(text) {
      const cleanText = (text || "").trim();
      if (!cleanText || !this.enabled) return;
      if (!this.settings) this.settings = await AC.getSettings();
      if (!this._isLlmReady()) {
        this.ui.showSpeech("请先在设置页填写 API Key 或登录 ChatGPT 再聊天哦。", "thinking");
        return;
      }

      const ctx = this.watcher.getContextInfo();
      const reqId = ++this.reqSeq;
      const startSessionEpoch = this.sessionEpoch;
      const startTimelineEpoch = this.timelineEpoch;
      this.activeUserReqId = reqId;
      this.latestUserReqSeq = reqId;

      this.ui.setEmotion("thinking", true);
      this.ui.setStatus("思考回复中...", "active");
      this._pushHistory("user", cleanText, ctx.videoTimeText, ctx.videoTimeSec);

      try {
        let frame = { dataUrl: null, frameCount: 0, signature: null };
        if (ctx.hasVideo) {
          frame = await this.watcher.captureFrame({
            storyboard: true,
            maxWidth: 768,
            quality: 0.8
          });
        }

        const memSlice = this.memory.buildContextSlice(ctx.videoTimeSec, cleanText);
        const systemPrompt = AC.buildSystemPrompt(this.settings, "user", ctx.sceneTag);
        const userText = AC.buildUserTurnText({
          triggerType: "user",
          sceneTag: ctx.sceneTag,
          userMessage: cleanText,
          pageTitle: ctx.pageTitle,
          pageDescription: ctx.pageDescription,
          videoTimeText: ctx.videoTimeText,
          frameCount: frame.frameCount || 0,
          hasImage: Boolean(frame.dataUrl),
          earlyArc: memSlice.earlyArc,
          storyMemory: memSlice.recentStory,
          recalledClues: memSlice.recalledClues,
          recentSubtitles: memSlice.recentSubtitles,
          recentDanmaku: ctx.recentDanmaku,
          recentHistory: memSlice.recentHistory.slice(0, -1)
        });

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

        // 关键修复（ISS-4b）：校验 sessionEpoch、timelineEpoch 和最新请求序号，跳播后不弹旧位置答案
        if (!this.enabled || this.sessionEpoch !== startSessionEpoch) return;
        if (this.timelineEpoch !== startTimelineEpoch) return;
        if (this.latestUserReqSeq !== reqId) return;

        if (!resp || !resp.ok) {
          this.ui.showSpeech(`回复失败：${resp?.error || "接口异常"}`, "speechless");
          return;
        }

        const parsed = AC.parseCompanionResponse(resp.rawText, "user", ctx.sceneTag);
        if (!parsed.valid || !parsed.text) {
          this.ui.showSpeech("刚才走神没组织好语言，能再问我一次吗？", "speechless", {
            durationMs: 4500
          });
          return;
        }

        if (frame.signature) {
          this.watcher.commitObservedSignature(frame.signature);
        }

        if (parsed.storyNote) {
          this.memory.addStoryNote(parsed.storyNote, ctx.videoTimeText, ctx.videoTimeSec);
        }

        const replyText = parsed.text;
        this.lastSpokeAt = Date.now();
        this._pushHistory("assistant", replyText, ctx.videoTimeText, ctx.videoTimeSec);
        this.ui.showSpeech(replyText, parsed.emotion, {
          durationMs: this._computeBubbleDuration(replyText)
        });
      } catch (err) {
        if (
          this.latestUserReqSeq === reqId &&
          this.sessionEpoch === startSessionEpoch &&
          this.timelineEpoch === startTimelineEpoch
        ) {
          this.ui.showSpeech(`出错了：${err.message}`, "speechless");
        }
      } finally {
        if (this.activeUserReqId === reqId) {
          this.activeUserReqId = 0;
          this._restoreIdleStatus();
          this._flushPendingHighEnergy();
          this._scheduleNextWatch();
        }
      }
    }

    _pushHistory(role, text, videoTime = "", videoTimeSec = null) {
      this.memory.addHistory(role, text, videoTime, videoTimeSec);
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
