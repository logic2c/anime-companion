(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});
  const POS_STORAGE_KEY = "anime_companion_ui_pos_v1";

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
      this.historyItems = [];
      this.ttsAdapter = null; // 二期 TTS 语音回复预留钩子

      this._onFullscreenChange = this._handleFullscreenChange.bind(this);
      this._onResize = this._clampAndOrient.bind(this);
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
        "position:fixed;right:20px;bottom:76px;z-index:2147483647;pointer-events:auto;";

      this.shadow = this.host.attachShadow({ mode: "open" });
      this.shadow.innerHTML = this._buildTemplate();

      this._cacheElements();
      this._bindEvents();
      this._restorePosition();
      this.updateSettings(settings);
      this.setEmotion("neutral", false);

      document.body.appendChild(this.host);
      document.addEventListener("fullscreenchange", this._onFullscreenChange);
      window.addEventListener("resize", this._onResize);
      this._updateSideOrientation();
      this.visible = true;
    }

    show() {
      if (this.host) {
        this.host.style.display = "block";
        this.visible = true;
        this._updateSideOrientation();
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
      window.removeEventListener("resize", this._onResize);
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
      this.els.miniImg.src = src;
      this.els.wrapper.dataset.emotion = next;

      if (bounce) {
        this.els.avatarWrap.classList.remove("ac-bounce");
        void this.els.avatarWrap.offsetWidth;
        this.els.avatarWrap.classList.add("ac-bounce");
      }
    }

    showSpeech(text, emotion = "neutral", options = {}) {
      if (!this.els || !text) return;
      this.setEmotion(emotion, true);
      this.els.bubble.dataset.emotion = this.currentEmotion;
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
      this.els.statusPill.textContent = text;
      this.els.statusPill.dataset.level = level;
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
      }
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
        const who = item.role === "user" ? "你" : this.settings?.avatar?.name || "番搭子";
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
      const rect = this.host.getBoundingClientRect();
      if (this.host.style.left && this.host.style.left !== "auto") {
        const maxLeft = Math.max(0, window.innerWidth - 140);
        const maxTop = Math.max(0, window.innerHeight - 160);
        const nextLeft = Math.max(0, Math.min(maxLeft, rect.left));
        const nextTop = Math.max(0, Math.min(maxTop, rect.top));
        this.host.style.left = `${nextLeft}px`;
        this.host.style.top = `${nextTop}px`;
      }
      this._updateSideOrientation();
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
          const maxLeft = Math.max(0, window.innerWidth - 140);
          const maxTop = Math.max(0, window.innerHeight - 160);
          this.host.style.right = "auto";
          this.host.style.bottom = "auto";
          this.host.style.left = `${Math.max(0, Math.min(maxLeft, pos.left))}px`;
          this.host.style.top = `${Math.max(0, Math.min(maxTop, pos.top))}px`;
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
        avatarImg: q(".ac-avatar-img"),
        miniBall: q(".ac-mini-ball"),
        miniImg: q(".ac-mini-img"),
        nameBadge: q(".ac-name-badge"),
        statusPill: q(".ac-status-pill"),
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
      this._enableDrag(this.els.avatarWrap);
      this._enableDrag(this.els.miniBall, () => {
        this.toggleMinimized(false);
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

    _enableDrag(handle, onSimpleClick) {
      let dragging = false;
      let moved = false;
      let startX = 0;
      let startY = 0;
      let startLeft = 0;
      let startTop = 0;

      handle.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        dragging = true;
        moved = false;
        const rect = this.host.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        startLeft = rect.left;
        startTop = rect.top;
        handle.setPointerCapture(e.pointerId);
      });

      handle.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.hypot(dx, dy) > 4) {
          moved = true;
          this.host.style.right = "auto";
          this.host.style.bottom = "auto";
        }
        if (!moved) return;
        const maxLeft = Math.max(0, window.innerWidth - 110);
        const maxTop = Math.max(0, window.innerHeight - 110);
        const nextLeft = Math.max(0, Math.min(maxLeft, startLeft + dx));
        const nextTop = Math.max(0, Math.min(maxTop, startTop + dy));
        this.host.style.left = `${nextLeft}px`;
        this.host.style.top = `${nextTop}px`;
        this._updateSideOrientation();
      });

      const stopDrag = () => {
        if (!dragging) return;
        dragging = false;
        if (moved) {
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

          /* 气泡：磨砂玻璃 + 情绪微光边框 + 左右自适应防挡字幕 */
          .ac-bubble {
            max-width: 256px;
            min-width: 86px;
            background: rgba(18, 18, 28, 0.9);
            color: #fafaff;
            border: 1.5px solid rgba(255, 166, 198, 0.65);
            border-radius: 16px 16px 4px 16px;
            padding: 9px 13px;
            margin-bottom: 8px;
            font-size: 13.5px;
            line-height: 1.52;
            letter-spacing: 0.2px;
            box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38);
            backdrop-filter: blur(10px);
            opacity: 0;
            transform: translateY(8px) scale(0.95);
            pointer-events: none;
            transition: opacity 0.22s ease, transform 0.22s ease, border-color 0.25s ease;
          }
          .ac-wrapper.side-left .ac-bubble {
            border-radius: 16px 16px 16px 4px;
          }
          .ac-bubble[data-emotion="happy"] { border-color: rgba(255, 212, 102, 0.85); }
          .ac-bubble[data-emotion="surprised"] { border-color: rgba(116, 192, 252, 0.85); }
          .ac-bubble[data-emotion="speechless"] { border-color: rgba(186, 174, 226, 0.8); }
          .ac-bubble[data-emotion="touched"] { border-color: rgba(255, 135, 173, 0.9); }
          .ac-bubble[data-emotion="thinking"] { border-color: rgba(177, 151, 252, 0.85); }
          .ac-bubble.visible {
            opacity: 1;
            transform: translateY(0) scale(1);
            pointer-events: auto;
          }

          /* 历史对话抽屉 */
          .ac-history-panel {
            display: none;
            width: 268px;
            max-height: 230px;
            background: rgba(16, 16, 26, 0.93);
            border: 1px solid rgba(255, 166, 198, 0.4);
            border-radius: 14px;
            margin-bottom: 8px;
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.42);
            backdrop-filter: blur(10px);
            overflow: hidden;
            flex-direction: column;
          }
          .ac-history-panel.open { display: flex; }
          .ac-history-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 7px 11px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.08);
            font-size: 12px;
            color: #ffc2d4;
            font-weight: 600;
          }
          .ac-history-close {
            border: none;
            background: transparent;
            color: #b8b8cc;
            cursor: pointer;
            font-size: 13px;
          }
          .ac-history-list {
            padding: 8px 10px;
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            gap: 7px;
            max-height: 192px;
          }
          .ac-history-empty {
            font-size: 12px;
            color: #9e9eb8;
            text-align: center;
            padding: 16px 6px;
          }
          .ac-h-item {
            display: flex;
            flex-direction: column;
            gap: 2px;
            padding: 6px 8px;
            border-radius: 10px;
            background: rgba(255, 255, 255, 0.05);
          }
          .ac-h-item.user {
            background: rgba(255, 117, 143, 0.16);
          }
          .ac-h-meta {
            font-size: 10.5px;
            color: #a6a6c4;
          }
          .ac-h-body {
            font-size: 12.5px;
            color: #f3f3fa;
            line-height: 1.4;
          }

          /* 2D 主立绘 + 呼吸动效 */
          .ac-avatar-card {
            position: relative;
            display: flex;
            flex-direction: column;
            align-items: center;
          }
          .ac-wrapper.minimized .ac-avatar-card { display: none; }
          .ac-mini-ball {
            display: none;
            width: 54px;
            height: 54px;
            border-radius: 50%;
            border: 2px solid rgba(255, 143, 171, 0.85);
            background: rgba(24, 24, 34, 0.9);
            box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
            overflow: hidden;
            cursor: pointer;
            padding: 3px;
            transition: transform 0.16s ease;
          }
          .ac-mini-ball:hover { transform: scale(1.08); }
          .ac-wrapper.minimized .ac-mini-ball { display: flex; align-items: center; justify-content: center; }
          .ac-mini-img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            border-radius: 50%;
            pointer-events: none;
          }

          @keyframes acBreath {
            0%, 100% { transform: translateY(0px); }
            50% { transform: translateY(-2.5px); }
          }
          @keyframes acBounce {
            0% { transform: scale(1); }
            35% { transform: scale(1.07) translateY(-4px); }
            70% { transform: scale(0.97); }
            100% { transform: scale(1); }
          }
          @keyframes acThinkPulse {
            0%, 100% { filter: drop-shadow(0 6px 16px rgba(177, 151, 252, 0.35)); }
            50% { filter: drop-shadow(0 6px 22px rgba(177, 151, 252, 0.75)); }
          }
          .ac-avatar-wrap {
            width: 118px;
            height: 130px;
            cursor: grab;
            filter: drop-shadow(0 6px 16px rgba(0, 0, 0, 0.35));
            animation: acBreath 3.6s ease-in-out infinite;
          }
          .ac-wrapper[data-emotion="thinking"] .ac-avatar-wrap {
            animation: acBreath 2.2s ease-in-out infinite, acThinkPulse 1.6s ease-in-out infinite;
          }
          .ac-avatar-wrap:active { cursor: grabbing; }
          .ac-avatar-wrap.ac-bounce { animation: acBounce 0.38s ease; }
          .ac-avatar-img {
            width: 100%;
            height: 100%;
            object-fit: contain;
            border-radius: 22px;
            pointer-events: none;
          }

          .ac-meta-row {
            display: flex;
            align-items: center;
            gap: 5px;
            margin-top: 3px;
          }
          .ac-name-badge {
            font-size: 11px;
            color: #fff;
            background: rgba(255, 117, 143, 0.9);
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
            max-width: 126px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .ac-status-pill[data-level="active"] { color: #9cf5b8; }
          .ac-status-pill[data-level="error"] { color: #ff9e9e; }

          .ac-toolbar {
            display: flex;
            gap: 3px;
            margin-top: 5px;
            background: rgba(18, 18, 28, 0.8);
            padding: 3px 6px;
            border-radius: 999px;
            border: 1px solid rgba(255, 255, 255, 0.14);
            opacity: 0.35;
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
            width: 25px;
            height: 25px;
            border-radius: 50%;
            cursor: pointer;
            font-size: 12.5px;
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
            width: 244px;
            background: rgba(20, 20, 30, 0.94);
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
            <div class="ac-avatar-wrap" title="按住可拖动位置（自动记忆）">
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
