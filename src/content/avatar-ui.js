(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});

  class AvatarUI {
    constructor(handlers = {}) {
      this.handlers = handlers;
      this.settings = null;
      this.host = null;
      this.shadow = null;
      this.visible = false;
      this.currentEmotion = "neutral";
      this.bubbleTimer = null;
      this.inputOpen = false;
      this.ttsAdapter = null; // 二期 TTS 语音回复预留钩子

      this._onFullscreenChange = this._handleFullscreenChange.bind(this);
    }

    setTtsAdapter(adapter) {
      this.ttsAdapter = adapter;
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
        "position:fixed;right:24px;bottom:24px;z-index:2147483647;pointer-events:auto;";

      this.shadow = this.host.attachShadow({ mode: "open" });
      this.shadow.innerHTML = this._buildTemplate();

      this._cacheElements();
      this._bindEvents();
      this.updateSettings(settings);
      this.setEmotion("neutral");

      document.body.appendChild(this.host);
      document.addEventListener("fullscreenchange", this._onFullscreenChange);
      this.visible = true;
    }

    show() {
      if (this.host) {
        this.host.style.display = "block";
        this.visible = true;
      }
    }

    hide() {
      if (this.host) {
        this.host.style.display = "none";
        this.visible = false;
      }
    }

    destroy() {
      document.removeEventListener("fullscreenchange", this._onFullscreenChange);
      if (this.bubbleTimer) clearTimeout(this.bubbleTimer);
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
      this.els.nameBadge.textContent = settings?.avatar?.name || "番搭子";
      this.setEmotion(this.currentEmotion, false);
    }

    setEmotion(emotion, bounce = true) {
      if (!this.els) return;
      const valid = ["neutral", "happy", "surprised", "speechless", "touched", "thinking"];
      const next = valid.includes(emotion) ? emotion : "neutral";
      this.currentEmotion = next;

      const customImg = this.settings?.avatar?.customImages?.[next];
      const src = customImg || chrome.runtime.getURL(`assets/avatars/${next}.svg`);
      this.els.avatarImg.src = src;

      if (bounce) {
        this.els.avatarWrap.classList.remove("ac-bounce");
        void this.els.avatarWrap.offsetWidth;
        this.els.avatarWrap.classList.add("ac-bounce");
      }
    }

    showSpeech(text, emotion = "neutral", options = {}) {
      if (!this.els || !text) return;
      this.setEmotion(emotion, true);
      this.els.bubbleText.textContent = text;
      this.els.bubble.classList.add("visible");

      if (this.bubbleTimer) clearTimeout(this.bubbleTimer);
      const duration =
        options.durationMs || Number(this.settings?.avatar?.bubbleDurationMs) || 7500;
      this.bubbleTimer = setTimeout(() => {
        if (this.els) {
          this.els.bubble.classList.remove("visible");
          this.setEmotion("neutral", false);
        }
      }, duration);

      // 二期 TTS 预留钩子
      if (this.settings?.tts?.enabled && this.ttsAdapter && typeof this.ttsAdapter.speak === "function") {
        this.ttsAdapter.speak(text, emotion);
      }
    }

    setStatus(text, level = "normal") {
      if (!this.els) return;
      this.els.statusPill.textContent = text;
      this.els.statusPill.dataset.level = level;
    }

    setControlState({ watching, listening }) {
      if (!this.els) return;
      if (typeof watching === "boolean") {
        this.els.btnWatch.classList.toggle("active", watching);
        this.els.btnWatch.title = watching ? "自动看番：开启（点击暂停）" : "自动看番：已暂停（点击开启）";
      }
      if (typeof listening === "boolean") {
        this.els.btnVoice.classList.toggle("active", listening);
        this.els.btnVoice.title = listening ? "语音聆听：开启（点击关闭）" : "语音聆听：已关闭（点击开启）";
      }
    }

    _handleFullscreenChange() {
      if (!this.host) return;
      const fsEl = document.fullscreenElement;
      if (fsEl && fsEl !== this.host.parentNode) {
        fsEl.appendChild(this.host);
      } else if (!fsEl && document.body && this.host.parentNode !== document.body) {
        document.body.appendChild(this.host);
      }
    }

    _cacheElements() {
      const q = (sel) => this.shadow.querySelector(sel);
      this.els = {
        wrapper: q(".ac-wrapper"),
        bubble: q(".ac-bubble"),
        bubbleText: q(".ac-bubble-text"),
        avatarWrap: q(".ac-avatar-wrap"),
        avatarImg: q(".ac-avatar-img"),
        nameBadge: q(".ac-name-badge"),
        statusPill: q(".ac-status-pill"),
        btnWatch: q("#ac-btn-watch"),
        btnVoice: q("#ac-btn-voice"),
        btnPeek: q("#ac-btn-peek"),
        btnChat: q("#ac-btn-chat"),
        btnClose: q("#ac-btn-close"),
        inputBox: q(".ac-input-box"),
        inputField: q(".ac-input-field"),
        inputSend: q(".ac-input-send")
      };
    }

    _bindEvents() {
      this._enableDrag(this.els.avatarWrap);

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
      // 防止在视频页打字时误触播放器快捷键（如空格暂停、方向键快进）
      ["keyup", "keypress"].forEach((ev) => {
        this.els.inputField.addEventListener(ev, (e) => e.stopPropagation());
      });
    }

    _enableDrag(handle) {
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let startLeft = 0;
      let startTop = 0;

      handle.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        dragging = true;
        const rect = this.host.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        startLeft = rect.left;
        startTop = rect.top;
        this.host.style.right = "auto";
        this.host.style.bottom = "auto";
        this.host.style.left = `${startLeft}px`;
        this.host.style.top = `${startTop}px`;
        handle.setPointerCapture(e.pointerId);
      });

      handle.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const maxLeft = Math.max(0, window.innerWidth - 140);
        const maxTop = Math.max(0, window.innerHeight - 160);
        const nextLeft = Math.max(0, Math.min(maxLeft, startLeft + dx));
        const nextTop = Math.max(0, Math.min(maxTop, startTop + dy));
        this.host.style.left = `${nextLeft}px`;
        this.host.style.top = `${nextTop}px`;
      });

      const stopDrag = () => {
        dragging = false;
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
          .ac-bubble {
            max-width: 260px;
            min-width: 96px;
            background: rgba(24, 24, 34, 0.92);
            color: #fff;
            border: 1.5px solid rgba(255, 166, 198, 0.7);
            border-radius: 16px 16px 4px 16px;
            padding: 10px 13px;
            margin-bottom: 8px;
            font-size: 13.5px;
            line-height: 1.5;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
            backdrop-filter: blur(8px);
            opacity: 0;
            transform: translateY(8px) scale(0.96);
            pointer-events: none;
            transition: opacity 0.22s ease, transform 0.22s ease;
          }
          .ac-bubble.visible {
            opacity: 1;
            transform: translateY(0) scale(1);
            pointer-events: auto;
          }
          .ac-avatar-card {
            position: relative;
            display: flex;
            flex-direction: column;
            align-items: center;
          }
          .ac-avatar-wrap {
            width: 126px;
            height: 138px;
            cursor: grab;
            filter: drop-shadow(0 6px 16px rgba(0, 0, 0, 0.32));
            transition: transform 0.18s ease;
          }
          .ac-avatar-wrap:active { cursor: grabbing; }
          .ac-avatar-wrap:hover { transform: translateY(-2px); }
          .ac-avatar-img {
            width: 100%;
            height: 100%;
            object-fit: contain;
            border-radius: 22px;
            pointer-events: none;
          }
          @keyframes acBounce {
            0% { transform: scale(1); }
            35% { transform: scale(1.07) translateY(-4px); }
            70% { transform: scale(0.97); }
            100% { transform: scale(1); }
          }
          .ac-bounce { animation: acBounce 0.38s ease; }
          .ac-meta-row {
            display: flex;
            align-items: center;
            gap: 6px;
            margin-top: 4px;
          }
          .ac-name-badge {
            font-size: 11px;
            color: #fff;
            background: rgba(255, 117, 143, 0.88);
            padding: 2px 8px;
            border-radius: 999px;
            font-weight: 600;
          }
          .ac-status-pill {
            font-size: 11px;
            color: #e4e4ee;
            background: rgba(20, 20, 30, 0.78);
            padding: 2px 8px;
            border-radius: 999px;
            max-width: 130px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .ac-status-pill[data-level="active"] { color: #9cf5b8; }
          .ac-status-pill[data-level="error"] { color: #ff9e9e; }
          .ac-toolbar {
            display: flex;
            gap: 5px;
            margin-top: 6px;
            background: rgba(20, 20, 30, 0.78);
            padding: 4px 6px;
            border-radius: 999px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            opacity: 0.45;
            transition: opacity 0.2s ease;
          }
          .ac-wrapper:hover .ac-toolbar,
          .ac-toolbar:focus-within {
            opacity: 1;
          }
          .ac-btn {
            border: none;
            background: transparent;
            color: #f1f1f6;
            width: 26px;
            height: 26px;
            border-radius: 50%;
            cursor: pointer;
            font-size: 13px;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: background 0.15s ease, transform 0.12s ease;
          }
          .ac-btn:hover { background: rgba(255, 255, 255, 0.16); transform: scale(1.08); }
          .ac-btn.active { background: rgba(255, 117, 143, 0.85); color: #fff; }
          .ac-input-box {
            display: none;
            margin-top: 6px;
            width: 240px;
            background: rgba(22, 22, 32, 0.94);
            border: 1px solid rgba(255, 166, 198, 0.55);
            border-radius: 12px;
            padding: 5px;
            gap: 5px;
          }
          .ac-input-box.open { display: flex; }
          .ac-input-field {
            flex: 1;
            border: none;
            outline: none;
            background: transparent;
            color: #fff;
            font-size: 12.5px;
            padding: 4px 6px;
          }
          .ac-input-send {
            border: none;
            background: #ff758f;
            color: #fff;
            border-radius: 8px;
            padding: 4px 10px;
            font-size: 12px;
            cursor: pointer;
          }
          .ac-input-send:hover { background: #ff5c7c; }
        </style>
        <div class="ac-wrapper">
          <div class="ac-bubble"><div class="ac-bubble-text"></div></div>
          <div class="ac-avatar-card">
            <div class="ac-avatar-wrap" title="按住可拖动位置">
              <img class="ac-avatar-img" alt="看番搭子" />
            </div>
            <div class="ac-meta-row">
              <span class="ac-name-badge">番搭子</span>
              <span class="ac-status-pill">待命中</span>
            </div>
            <div class="ac-toolbar">
              <button id="ac-btn-watch" class="ac-btn" title="自动看番开关">👁</button>
              <button id="ac-btn-voice" class="ac-btn" title="语音聆听开关">🎙</button>
              <button id="ac-btn-peek" class="ac-btn" title="立刻看一眼并吐槽">✨</button>
              <button id="ac-btn-chat" class="ac-btn" title="打字聊天">💬</button>
              <button id="ac-btn-close" class="ac-btn" title="隐藏搭子">✕</button>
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
