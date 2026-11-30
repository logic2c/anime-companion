(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});
  const POS_STORAGE_KEY = "anime_companion_ui_pos_v1";

  const EMOTION_PARTICLES = {
    happy: ["✨", "⭐"],
    surprised: ["❗", "✦"],
    speechless: ["💧"],
    touched: ["♪", "♫"],
    sleepy: ["Z", "z"]
  };

  class AvatarUI {
    constructor(handlers = {}) {
      this.handlers = handlers;
      this.settings = null;
      this.host = null;
      this.shadow = null;
      this.visible = false;
      this.minimized = false;
      this.historyOpen = false;
      this.inputOpen = false;
      this.currentEmotion = "neutral";
      this.bubbleTimer = null;
      this.pokeResetTimer = null;
      this.historyItems = [];
      this.animator = null;
      this.ttsAdapter = null; // 二期 TTS 语音回复预留钩子

      this._onFullscreenChange = this._handleFullscreenChange.bind(this);
      this._onResize = this._clampAndOrient.bind(this);
    }

    setTtsAdapter(adapter) {
      this.ttsAdapter = adapter;
    }

    _resolvePoseSrc(pose) {
      // 如果用户在设置页上传了自定义立绘，优先用自定义图
      const custom = this.settings?.avatar?.customImages || {};
      const poseToEmotion = {
        idle: "neutral",
        cheer: "happy",
        jump: "surprised",
        sit: "speechless",
        sing: "touched",
        wave: "thinking"
      };
      const emoKey = poseToEmotion[pose];
      if (emoKey && custom[emoKey]) {
        return custom[emoKey];
      }
      return chrome.runtime.getURL(`assets/robin/${pose}.png`);
    }

    mount(settings) {
      this.settings = settings;
      if (this.host) {
        this.updateSettings(settings);
        this.show();
        return;
      }

      this.host = document.createElement("div");
      this.host.id = "anime-companion-root";
      this.host.style.cssText =
        "position:fixed;right:24px;bottom:76px;z-index:2147483647;pointer-events:auto;";

      this.shadow = this.host.attachShadow({ mode: "open" });
      this.shadow.innerHTML = this._buildTemplate();

      this._cacheElements();

      this.animator = new AC.SpriteAnimator({
        stageEl: this.els.spriteStage,
        layerA: this.els.layerA,
        layerB: this.els.layerB,
        shadowEl: this.els.groundShadow,
        resolveSrc: (pose) => this._resolvePoseSrc(pose)
      });
      this.animator.preload();

      this._bindEvents();
      this._restorePosition();
      this.updateSettings(settings);

      document.body.appendChild(this.host);
      document.addEventListener("fullscreenchange", this._onFullscreenChange);
      window.addEventListener("resize", this._onResize);
      this._clampAndOrient();

      this.animator.start();
      this.els.miniImg.src = this._resolvePoseSrc("idle");
      this.visible = true;
    }

    show() {
      if (this.host) {
        this.host.style.display = "block";
        this.visible = true;
        this._clampAndOrient();
        if (this.animator) this.animator.start();
      }
    }

    hide() {
      if (this.host) {
        this.host.style.display = "none";
        this.visible = false;
        if (this.animator) this.animator.pause();
      }
    }

    destroy() {
      document.removeEventListener("fullscreenchange", this._onFullscreenChange);
      window.removeEventListener("resize", this._onResize);
      if (this.bubbleTimer) clearTimeout(this.bubbleTimer);
      if (this.pokeResetTimer) clearTimeout(this.pokeResetTimer);
      if (this.animator) this.animator.stop();
      if (this.host && this.host.parentNode) {
        this.host.parentNode.removeChild(this.host);
      }
      this.host = null;
      this.shadow = null;
      this.visible = false;
    }

    updateSettings(settings) {
      this.settings = settings;
      if (!this.els) return;
      const scale = Number(settings?.avatar?.scale) || 1;
      this.els.wrapper.style.transform = `scale(${Math.max(0.6, Math.min(1.5, scale))})`;
      if (this.animator) {
        this.animator.refreshCurrentSource();
      }
      this.els.miniImg.src = this._resolvePoseSrc("idle");
      if (this.host?.isConnected) this._clampAndOrient();
    }

    setEmotion(emotion, bounce = true) {
      if (!this.els) return;
      const valid = ["neutral", "happy", "surprised", "speechless", "touched", "thinking", "sleepy"];
      const next = valid.includes(emotion) ? emotion : "neutral";
      this.currentEmotion = next;
      this.els.wrapper.dataset.emotion = next;

      if (this.animator) {
        this.animator.setEmotion(next, { bounce: bounce ? 1 : 0.4 });
      }
      if (bounce && EMOTION_PARTICLES[next]) {
        this._spawnParticles(EMOTION_PARTICLES[next]);
      }
    }

    showSpeech(text, emotion = "neutral", options = {}) {
      if (!this.els || !text) return;
      this.setEmotion(emotion, true);
      if (this.animator) {
        this.animator.setSpeaking(Math.min(4200, Math.max(1400, text.length * 110)));
      }

      this.els.bubble.dataset.emotion = this.currentEmotion;
      this.els.bubbleText.textContent = text;
      this.els.bubble.classList.add("visible");

      if (this.bubbleTimer) clearTimeout(this.bubbleTimer);
      const duration =
        options.durationMs || Number(this.settings?.avatar?.bubbleDurationMs) || 7500;
      this.bubbleTimer = setTimeout(() => {
        if (this.els) {
          this.els.bubble.classList.remove("visible");
          if (this.currentEmotion !== "sleepy") {
            this.setEmotion("neutral", false);
          }
        }
      }, duration);

      // 二期 TTS 预留钩子
      if (
        this.settings?.tts?.enabled &&
        this.ttsAdapter &&
        typeof this.ttsAdapter.speak === "function"
      ) {
        this.ttsAdapter.speak(text, emotion);
      }
    }

    appendHistory(role, text, videoTime = "") {
      if (!text) return;
      this.historyItems.push({ role, text, videoTime });
      if (this.historyItems.length > 30) {
        this.historyItems = this.historyItems.slice(-30);
      }
      this._renderHistory();
    }

    setStatus(text, level = "normal") {
      if (!this.els) return;
      this.els.statusDot.dataset.level = level;
      this.els.statusDot.title = text;
    }

    setControlState({ watching, listening }) {
      if (!this.els) return;
      if (typeof watching === "boolean") {
        this.els.btnWatch.classList.toggle("active", watching);
        this.els.btnWatch.title = watching
          ? "自动看番：开启（点击暂停）"
          : "自动看番：已暂停（点击开启）";
      }
      if (typeof listening === "boolean") {
        this.els.btnVoice.classList.toggle("active", listening);
        this.els.btnVoice.title = listening
          ? "语音聆听：开启（点击关闭）"
          : "语音聆听：已关闭（点击开启）";
      }
    }

    toggleMinimized(forceState) {
      if (!this.els) return;
      this.minimized = typeof forceState === "boolean" ? forceState : !this.minimized;
      this.els.wrapper.classList.toggle("minimized", this.minimized);
      if (this.minimized) {
        this.historyOpen = false;
        this.inputOpen = false;
        this.els.historyPanel.classList.remove("open");
        this.els.inputBox.classList.remove("open");
        if (this.animator) this.animator.pause();
      } else if (this.animator) {
        this.animator.start();
      }
      this._clampAndOrient();
    }

    _spawnParticles(symbols) {
      if (!this.els) return;
      const count = symbols.length >= 2 ? 3 : 2;
      for (let i = 0; i < count; i++) {
        const el = document.createElement("span");
        el.className = "ac-particle";
        el.textContent = symbols[i % symbols.length];
        el.style.left = `${22 + Math.random() * 56}%`;
        el.style.top = `${10 + Math.random() * 24}%`;
        el.style.animationDelay = `${i * 0.14}s`;
        this.els.particleLayer.appendChild(el);
        setTimeout(() => el.remove(), 1200);
      }
    }

    _handlePoke() {
      if (!this.animator) return;
      this.animator.pokeBounce();
      const reactPose = Math.random() > 0.45 ? "wave" : "cheer";
      this.animator.setPose(reactPose, { bounce: 1.0 });
      this._spawnParticles(["✨", "♪"]);

      if (this.pokeResetTimer) clearTimeout(this.pokeResetTimer);
      this.pokeResetTimer = setTimeout(() => {
        if (this.currentEmotion === "neutral" || this.currentEmotion === "sleepy") {
          this.setEmotion("neutral", false);
        }
      }, 2200);
    }

    _renderHistory() {
      if (!this.els) return;
      const list = this.els.historyList;
      if (this.historyItems.length === 0) {
        list.innerHTML = '<div class="ac-history-empty">还没有吐槽记录，播放视频或点 ✨ 试试吧～</div>';
        return;
      }
      list.innerHTML = "";
      this.historyItems.forEach((item) => {
        const row = document.createElement("div");
        row.className = `ac-h-item ${item.role === "user" ? "user" : "assistant"}`;
        const meta = document.createElement("div");
        meta.className = "ac-h-meta";
        const who = item.role === "user" ? "你" : this.settings?.avatar?.name || "知更鸟";
        meta.textContent = item.videoTime ? `${who} · ${item.videoTime}` : who;
        const body = document.createElement("div");
        body.className = "ac-h-body";
        body.textContent = item.text;
        row.append(meta, body);
        list.appendChild(row);
      });
      list.scrollTop = list.scrollHeight;
    }

    _handleFullscreenChange() {
      if (!this.host) return;
      const fsEl = document.fullscreenElement;
      if (fsEl && fsEl !== this.host.parentNode) {
        fsEl.appendChild(this.host);
      } else if (!fsEl && document.body && this.host.parentNode !== document.body) {
        document.body.appendChild(this.host);
      }
      this._clampAndOrient();
    }

    _updateSideOrientation() {
      if (!this.host || !this.els) return;
      const rect = this.host.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const isLeftSide = centerX < window.innerWidth / 2;
      this.els.wrapper.classList.toggle("side-left", isLeftSide);
    }

    _clampAndOrient() {
      if (!this.host) return;
      this._updateSideOrientation();
      if (this.host.style.left && this.host.style.left !== "auto") {
        const handle = this.minimized ? this.els.miniBall : this.els.avatarWrap;
        const rect = handle.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const left = Math.max(0, Math.min(rect.left, window.innerWidth - rect.width));
        const top = Math.max(0, Math.min(rect.top, window.innerHeight - rect.height));
        this.host.style.left = `${parseFloat(this.host.style.left) + left - rect.left}px`;
        this.host.style.top = `${parseFloat(this.host.style.top) + top - rect.top}px`;
      }
    }

    _savePosition() {
      if (!this.host) return;
      try {
        const rect = this.host.getBoundingClientRect();
        localStorage.setItem(
          POS_STORAGE_KEY,
          JSON.stringify({ left: Math.round(rect.left), top: Math.round(rect.top) })
        );
      } catch {}
    }

    _restorePosition() {
      try {
        const raw = localStorage.getItem(POS_STORAGE_KEY);
        if (!raw) return;
        const pos = JSON.parse(raw);
        if (typeof pos.left === "number" && typeof pos.top === "number") {
          this.host.style.right = "auto";
          this.host.style.bottom = "auto";
          this.host.style.left = `${pos.left}px`;
          this.host.style.top = `${pos.top}px`;
        }
      } catch {}
    }

    _cacheElements() {
      const q = (sel) => this.shadow.querySelector(sel);
      this.els = {
        wrapper: q(".ac-wrapper"),
        bubble: q(".ac-bubble"),
        bubbleText: q(".ac-bubble-text"),
        historyPanel: q(".ac-history-panel"),
        historyList: q(".ac-history-list"),
        historyClose: q(".ac-history-close"),
        avatarWrap: q(".ac-avatar-wrap"),
        spriteStage: q(".ac-sprite-stage"),
        layerA: q(".ac-layer-a"),
        layerB: q(".ac-layer-b"),
        groundShadow: q(".ac-ground-shadow"),
        particleLayer: q(".ac-particle-layer"),
        miniBall: q(".ac-mini-ball"),
        miniImg: q(".ac-mini-img"),
        statusDot: q(".ac-status-dot"),
        btnWatch: q("#ac-btn-watch"),
        btnVoice: q("#ac-btn-voice"),
        btnPeek: q("#ac-btn-peek"),
        btnChat: q("#ac-btn-chat"),
        btnHistory: q("#ac-btn-history"),
        btnMin: q("#ac-btn-min"),
        btnClose: q("#ac-btn-close"),
        inputBox: q(".ac-input-box"),
        inputField: q(".ac-input-field"),
        inputSend: q(".ac-input-send")
      };
    }

    _bindEvents() {
      this._enableDrag(this.els.avatarWrap, () => this._handlePoke(), true);
      this._enableDrag(this.els.miniBall, () => this.toggleMinimized(false), false);

      // 鼠标靠近时小人微微歪头看鼠标
      this.els.avatarWrap.addEventListener("pointermove", (e) => {
        if (!this.animator || this.animator.dragging) return;
        const rect = this.els.avatarWrap.getBoundingClientRect();
        const ratio = ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2;
        this.animator.setLookTilt(ratio * 3.5);
      });
      this.els.avatarWrap.addEventListener("pointerleave", () => {
        if (this.animator) this.animator.setLookTilt(0);
      });

      this.els.btnWatch.addEventListener("click", () => {
        this.handlers.onToggleWatch && this.handlers.onToggleWatch();
      });
      this.els.btnVoice.addEventListener("click", () => {
        this.handlers.onToggleVoice && this.handlers.onToggleVoice();
      });
      this.els.btnPeek.addEventListener("click", () => {
        this.handlers.onPeekNow && this.handlers.onPeekNow();
      });
      this.els.btnChat.addEventListener("click", () => {
        this.inputOpen = !this.inputOpen;
        this.els.inputBox.classList.toggle("open", this.inputOpen);
        if (this.inputOpen) this.els.inputField.focus();
      });
      this.els.btnHistory.addEventListener("click", () => {
        this.historyOpen = !this.historyOpen;
        this.els.historyPanel.classList.toggle("open", this.historyOpen);
        this.els.btnHistory.classList.toggle("active", this.historyOpen);
        if (this.historyOpen) this._renderHistory();
      });
      this.els.historyClose.addEventListener("click", () => {
        this.historyOpen = false;
        this.els.historyPanel.classList.remove("open");
        this.els.btnHistory.classList.remove("active");
      });
      this.els.btnMin.addEventListener("click", () => {
        this.toggleMinimized(true);
      });
      this.els.btnClose.addEventListener("click", () => {
        this.handlers.onHide && this.handlers.onHide();
      });

      const sendText = () => {
        const val = this.els.inputField.value.trim();
        if (!val) return;
        this.els.inputField.value = "";
        this.handlers.onUserText && this.handlers.onUserText(val);
      };

      this.els.inputSend.addEventListener("click", sendText);
      this.els.inputField.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          sendText();
        }
      });
      ["keyup", "keypress"].forEach((ev) => {
        this.els.inputField.addEventListener(ev, (e) => e.stopPropagation());
      });
    }

    _enableDrag(handle, onSimpleClick, animateRun) {
      let dragging = false;
      let moved = false;
      let startX = 0;
      let startY = 0;
      let lastX = 0;
      let startLeft = 0;
      let startTop = 0;

      handle.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        dragging = true;
        moved = false;
        const rect = this.host.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        lastX = e.clientX;
        startLeft = rect.left;
        startTop = rect.top;
        handle.setPointerCapture(e.pointerId);
      });

      handle.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const vx = e.clientX - lastX;
        lastX = e.clientX;

        if (!moved && Math.hypot(dx, dy) > 5) {
          moved = true;
          this.host.style.right = "auto";
          this.host.style.bottom = "auto";
        }
        if (!moved) return;

        if (animateRun && this.animator) {
          this.animator.setDragging(true, vx);
        }

        this.host.style.left = `${startLeft + dx}px`;
        this.host.style.top = `${startTop + dy}px`;
        this._clampAndOrient();
      });

      const stopDrag = () => {
        if (!dragging) return;
        dragging = false;
        if (moved) {
          if (animateRun && this.animator) {
            this.animator.setDragging(false, 0);
          }
          this._savePosition();
        } else if (onSimpleClick) {
          onSimpleClick();
        }
      };
      handle.addEventListener("pointerup", stopDrag);
      handle.addEventListener("pointercancel", stopDrag);
    }

    _buildTemplate() {
      return `
        <style>
          * { box-sizing: border-box; font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
          .ac-wrapper {
            display: flex;
            flex-direction: column;
            align-items: flex-end;
            transform-origin: bottom right;
            user-select: none;
          }
          .ac-wrapper.side-left {
            align-items: flex-start;
            transform-origin: bottom left;
          }

          /* 透明弹幕风文字（无底框，深色描边保证亮暗画面都清晰） */
          .ac-bubble {
            max-width: 280px;
            min-width: 60px;
            background: transparent;
            color: #ffffff;
            border: none;
            border-radius: 0;
            padding: 4px 6px;
            margin-bottom: 4px;
            font-size: 15px;
            font-weight: 700;
            line-height: 1.45;
            letter-spacing: 0.3px;
            text-align: right;
            text-shadow:
              0 1px 2px rgba(0, 0, 0, 0.96),
              0 0 6px rgba(0, 0, 0, 0.85),
              1px 0 1px rgba(0, 0, 0, 0.92),
              -1px 0 1px rgba(0, 0, 0, 0.92),
              0 -1px 1px rgba(0, 0, 0, 0.92);
            box-shadow: none;
            backdrop-filter: none;
            opacity: 0;
            transform: translateY(6px);
            pointer-events: none;
            transition: opacity 0.22s ease, transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
          }
          .ac-wrapper.side-left .ac-bubble {
            text-align: left;
          }
          .ac-bubble[data-emotion="happy"] { color: #fff4c8; }
          .ac-bubble[data-emotion="surprised"] { color: #d6f0ff; }
          .ac-bubble[data-emotion="speechless"] { color: #e4dcff; }
          .ac-bubble[data-emotion="touched"] { color: #ffd9e8; }
          .ac-bubble.visible {
            opacity: 1;
            transform: translateY(0);
          }

          /* 透明弹幕风历史记录抽屉 */
          .ac-history-panel {
            display: none;
            width: 272px;
            max-height: 230px;
            background: transparent;
            color: #ffffff;
            border: none;
            border-radius: 12px;
            margin-bottom: 6px;
            box-shadow: none;
            overflow: hidden;
            flex-direction: column;
            transition: background 0.18s ease;
          }
          .ac-history-panel:hover {
            background: rgba(0, 0, 0, 0.24);
          }
          .ac-history-panel.open { display: flex; }
          .ac-history-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 5px 8px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.18);
            font-size: 12px;
            color: rgba(255, 255, 255, 0.92);
            font-weight: 700;
            text-shadow: 0 1px 3px rgba(0, 0, 0, 0.95);
          }
          .ac-history-close {
            border: none;
            background: transparent;
            color: rgba(255, 255, 255, 0.88);
            text-shadow: 0 1px 3px rgba(0, 0, 0, 0.95);
            cursor: pointer;
            font-size: 13px;
          }
          .ac-history-list {
            padding: 6px 8px;
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            gap: 6px;
            max-height: 192px;
          }
          .ac-history-empty {
            font-size: 12.5px;
            color: rgba(255, 255, 255, 0.85);
            text-shadow: 0 1px 3px rgba(0, 0, 0, 0.95);
            text-align: center;
            padding: 14px 6px;
          }
          .ac-h-item {
            display: flex;
            flex-direction: column;
            gap: 1px;
            padding: 2px 4px;
            border-radius: 6px;
            background: transparent;
          }
          .ac-h-item.user {
            background: transparent;
          }
          .ac-h-meta {
            font-size: 11px;
            color: rgba(215, 228, 255, 0.92);
            font-weight: 600;
            text-shadow: 0 1px 2px rgba(0, 0, 0, 0.95);
          }
          .ac-h-item.user .ac-h-meta {
            color: rgba(255, 206, 224, 0.95);
          }
          .ac-h-body {
            font-size: 13.5px;
            font-weight: 700;
            color: #ffffff;
            line-height: 1.4;
            text-shadow:
              0 1px 2px rgba(0, 0, 0, 0.96),
              0 0 5px rgba(0, 0, 0, 0.85),
              1px 0 1px rgba(0, 0, 0, 0.9),
              -1px 0 1px rgba(0, 0, 0, 0.9);
          }

          /* 无框透明 Q 版知更鸟舞台 */
          .ac-avatar-card {
            position: relative;
            display: flex;
            flex-direction: column;
            align-items: center;
          }
          .ac-wrapper.minimized .ac-avatar-card { display: none; }

          .ac-avatar-wrap {
            --ac-avatar-size: clamp(120px, 26vmin, 176px);
            position: relative;
            width: var(--ac-avatar-size);
            height: var(--ac-avatar-size);
            cursor: grab;
            touch-action: none;
          }
          .ac-avatar-wrap:active { cursor: grabbing; }

          .ac-ground-shadow {
            position: absolute;
            left: 50%;
            bottom: 4px;
            width: 68px;
            height: 12px;
            border-radius: 50%;
            background: radial-gradient(ellipse at center, rgba(40, 48, 90, 0.38) 0%, rgba(40, 48, 90, 0) 72%);
            transform: translateX(-50%);
            pointer-events: none;
            will-change: transform, opacity;
          }

          .ac-sprite-stage {
            position: relative;
            width: 100%;
            height: 100%;
            transform-origin: 50% 94%;
            will-change: transform;
            filter: drop-shadow(0 4px 10px rgba(36, 44, 88, 0.16));
          }
          .ac-sprite-layer {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            object-fit: contain;
            pointer-events: none;
            will-change: opacity;
          }

          .ac-particle-layer {
            position: absolute;
            inset: -12px;
            pointer-events: none;
            overflow: visible;
          }
          @keyframes acParticleFloat {
            0% { opacity: 0; transform: translateY(6px) scale(0.6); }
            25% { opacity: 1; transform: translateY(-4px) scale(1.08); }
            100% { opacity: 0; transform: translateY(-24px) scale(0.85); }
          }
          .ac-particle {
            position: absolute;
            font-size: 14px;
            font-weight: 700;
            color: #7c8cff;
            text-shadow: 0 1px 4px rgba(255, 255, 255, 0.9);
            animation: acParticleFloat 1.05s ease-out forwards;
          }

          /* 极简白色磨砂悬浮胶囊条（平时隐藏，悬停轻柔浮出） */
          .ac-capsule {
            display: flex;
            align-items: center;
            gap: 2px;
            margin-top: 2px;
            background: rgba(255, 255, 255, 0.92);
            padding: 4px 8px;
            border-radius: 999px;
            border: 1px solid rgba(155, 170, 235, 0.32);
            box-shadow: 0 6px 20px rgba(24, 32, 72, 0.15);
            backdrop-filter: blur(12px);
            opacity: 0;
            transform: translateY(-3px) scale(0.96);
            pointer-events: none;
            transition: opacity 0.2s ease, transform 0.2s ease;
          }
          .ac-wrapper:hover .ac-capsule,
          .ac-capsule:focus-within {
            opacity: 1;
            transform: translateY(0) scale(1);
            pointer-events: auto;
          }

          .ac-status-dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: #b7bdd6;
            margin: 0 4px 0 2px;
            flex-shrink: 0;
          }
          .ac-status-dot[data-level="active"] { background: #4cd97b; box-shadow: 0 0 6px rgba(76, 217, 123, 0.65); }
          .ac-status-dot[data-level="error"] { background: #ff6b6b; }

          .ac-btn {
            border: none;
            background: transparent;
            color: #464c6b;
            width: 26px;
            height: 26px;
            border-radius: 50%;
            cursor: pointer;
            font-size: 13px;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: background 0.14s ease, transform 0.12s ease, color 0.14s ease;
          }
          .ac-btn:hover { background: rgba(114, 134, 224, 0.14); color: #2b3467; transform: scale(1.08); }
          .ac-btn.active { background: #748ffc; color: #fff; }

          .ac-divider {
            width: 1px;
            height: 14px;
            background: rgba(80, 90, 140, 0.16);
            margin: 0 2px;
          }

          /* 迷你输入框 */
          .ac-input-box {
            display: none;
            margin-top: 6px;
            width: 244px;
            background: rgba(255, 255, 255, 0.95);
            border: 1px solid rgba(130, 150, 240, 0.45);
            border-radius: 999px;
            padding: 4px 6px 4px 12px;
            gap: 6px;
            box-shadow: 0 8px 24px rgba(24, 32, 72, 0.16);
            backdrop-filter: blur(12px);
          }
          .ac-input-box.open { display: flex; }
          .ac-input-field {
            flex: 1;
            border: none;
            outline: none;
            background: transparent;
            color: #252638;
            font-size: 12.5px;
          }
          .ac-input-send {
            border: none;
            background: #748ffc;
            color: #fff;
            border-radius: 999px;
            padding: 4px 11px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
          }
          .ac-input-send:hover { background: #5c7cfa; }

          /* 收起后的角落小圆球 */
          .ac-mini-ball {
            display: none;
            width: 56px;
            height: 56px;
            border-radius: 50%;
            border: 2px solid rgba(255, 255, 255, 0.92);
            background: rgba(240, 244, 255, 0.92);
            box-shadow: 0 6px 20px rgba(32, 42, 92, 0.24);
            overflow: hidden;
            cursor: pointer;
            padding: 2px;
            transition: transform 0.16s ease;
            touch-action: none;
          }
          .ac-mini-ball:hover { transform: scale(1.08); }
          .ac-wrapper.minimized .ac-mini-ball { display: flex; align-items: center; justify-content: center; }
          .ac-mini-img {
            width: 100%;
            height: 100%;
            object-fit: contain;
            pointer-events: none;
          }
        </style>
        <div class="ac-wrapper" data-emotion="neutral">
          <div class="ac-history-panel">
            <div class="ac-history-header">
              <span>看番吐槽记录</span>
              <button class="ac-history-close" title="收起记录">✕</button>
            </div>
            <div class="ac-history-list"></div>
          </div>

          <div class="ac-bubble"><div class="ac-bubble-text"></div></div>

          <div class="ac-mini-ball" title="点击展开看番搭子（可拖动）">
            <img class="ac-mini-img" alt="展开搭子" />
          </div>

          <div class="ac-avatar-card">
            <div class="ac-avatar-wrap" title="点一下打招呼 · 按住可拖动奔跑">
              <div class="ac-ground-shadow"></div>
              <div class="ac-sprite-stage">
                <img class="ac-sprite-layer ac-layer-a" alt="看番搭子" />
                <img class="ac-sprite-layer ac-layer-b" alt="" />
              </div>
              <div class="ac-particle-layer"></div>
            </div>

            <div class="ac-capsule">
              <span class="ac-status-dot" title="待命中"></span>
              <button id="ac-btn-chat" class="ac-btn" title="打字聊天">💬</button>
              <button id="ac-btn-voice" class="ac-btn" title="语音聆听开关">🎙</button>
              <div class="ac-divider"></div>
              <button id="ac-btn-peek" class="ac-btn" title="立刻看一眼并吐槽">✨</button>
              <button id="ac-btn-watch" class="ac-btn" title="自动看番开关">👁</button>
              <button id="ac-btn-history" class="ac-btn" title="查看吐槽记录">📜</button>
              <button id="ac-btn-min" class="ac-btn" title="收起为角落小圆球">—</button>
              <button id="ac-btn-close" class="ac-btn" title="关闭搭子">✕</button>
            </div>

            <div class="ac-input-box">
              <input class="ac-input-field" type="text" placeholder="想吐槽什么，回车发送..." />
              <button class="ac-input-send">发</button>
            </div>
          </div>
        </div>
      `;
    }
  }

  AC.AvatarUI = AvatarUI;
})(typeof globalThis !== "undefined" ? globalThis : this);
