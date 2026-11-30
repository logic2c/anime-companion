(function (global) {
  const AC = (global.AnimeCompanion = global.AnimeCompanion || {});

  const ROBIN_POSES = [
    "idle",
    "run_left",
    "run_right",
    "wave",
    "jump",
    "sit",
    "sleep",
    "sing",
    "cheer"
  ];

  // 情绪 -> 知更鸟姿态映射
  const EMOTION_TO_POSE = {
    neutral: "idle",
    happy: "cheer",
    surprised: "jump",
    speechless: "sit",
    touched: "sing",
    thinking: "wave",
    sleepy: "sleep"
  };

  function createSpring(initial, stiffness = 240, damping = 18) {
    return {
      value: initial,
      target: initial,
      velocity: 0,
      stiffness,
      damping
    };
  }

  function stepSpring(s, dt) {
    const force = -s.stiffness * (s.value - s.target);
    const damper = -s.damping * s.velocity;
    s.velocity += (force + damper) * dt;
    s.value += s.velocity * dt;
    return s.value;
  }

  /**
   * 60fps 二阶弹簧物理 + 双层交叉融合（Crossfade）Q版桌宠动画引擎
   * 仅更新 GPU 合成层 transform / opacity，几乎零 CPU 与重排开销
   */
  class SpriteAnimator {
    constructor({ stageEl, layerA, layerB, shadowEl, resolveSrc }) {
      this.stageEl = stageEl;
      this.layers = [layerA, layerB];
      this.shadowEl = shadowEl;
      this.resolveSrc = resolveSrc;

      this.activeLayerIdx = 0;
      this.currentPose = "idle";
      this.running = false;
      this.rafId = null;
      this.lastTime = 0;
      this.elapsed = 0;

      // 物理弹簧：水平偏移、垂直弹跳、X缩放、Y缩放、旋转角度
      this.springs = {
        tx: createSpring(0, 220, 18),
        ty: createSpring(0, 260, 17),
        sx: createSpring(1, 280, 16),
        sy: createSpring(1, 280, 16),
        rot: createSpring(0, 190, 16)
      };

      // 双层交叉淡入过渡状态
      this.crossfade = null; // { startAt, durationMs, fromIdx, toIdx }
      this.pendingSwapTimer = null;

      // 外部交互状态（拖拽倾斜、鼠标微跟随、说话律动）
      this.dragging = false;
      this.dragTilt = 0;
      this.lookTilt = 0;
      this.speakingUntil = 0;

      this._onVisibility = () => {
        if (document.hidden) {
          this.pause();
        } else if (this._shouldRun) {
          this.start();
        }
      };
      this._shouldRun = false;
    }

    preload() {
      ROBIN_POSES.forEach((pose) => {
        const img = new Image();
        img.src = this.resolveSrc(pose);
      });
    }

    start() {
      this._shouldRun = true;
      if (this.running) return;
      this.running = true;
      this.lastTime = performance.now();
      document.addEventListener("visibilitychange", this._onVisibility);

      // 确保初始图层有图
      if (!this.layers[this.activeLayerIdx].src) {
        this.layers[this.activeLayerIdx].src = this.resolveSrc(this.currentPose);
        this.layers[this.activeLayerIdx].style.opacity = "1";
        this.layers[1 - this.activeLayerIdx].style.opacity = "0";
      }

      const tick = (now) => {
        if (!this.running) return;
        const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
        this.lastTime = now;
        this.elapsed += dt;
        this._update(dt, now);
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    pause() {
      this.running = false;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    stop() {
      this._shouldRun = false;
      this.pause();
      if (this.pendingSwapTimer) {
        clearTimeout(this.pendingSwapTimer);
        this.pendingSwapTimer = null;
      }
      document.removeEventListener("visibilitychange", this._onVisibility);
    }

    refreshCurrentSource() {
      const src = this.resolveSrc(this.currentPose);
      this.layers[this.activeLayerIdx].src = src;
    }

    setSpeaking(durationMs = 2600) {
      this.speakingUntil = performance.now() + durationMs;
    }

    setLookTilt(deg) {
      this.lookTilt = Math.max(-4, Math.min(4, deg));
    }

    setDragging(isDragging, vx = 0) {
      this.dragging = isDragging;
      if (isDragging) {
        this.dragTilt = Math.max(-14, Math.min(14, vx * 0.45));
        const runPose = vx >= 0 ? "run_right" : "run_left";
        if (this.currentPose !== runPose) {
          this.setPose(runPose, { immediateCrossfade: true, bounce: 0.35 });
        }
      } else {
        this.dragTilt = 0;
        // 松手 Q 弹落地
        this.springs.sy.velocity -= 2.4;
        this.springs.sx.velocity += 2.0;
        this.springs.ty.velocity += 75;
        this.setPose("idle", { immediateCrossfade: true, bounce: 0.6 });
      }
    }

    /**
     * 戳一戳小人时的 Q 弹反馈
     */
    pokeBounce() {
      this.springs.sx.velocity += 3.2;
      this.springs.sy.velocity -= 3.4;
      this.springs.ty.velocity -= 170;
      this.springs.rot.velocity += (Math.random() > 0.5 ? 1 : -1) * 95;
    }

    setEmotion(emotion, options = {}) {
      const pose = EMOTION_TO_POSE[emotion] || "idle";
      this.setPose(pose, options);
    }

    /**
     * 三段式迪士尼弹性换姿：
     * 1. 蓄力微压扁（Anticipation）
     * 2. 弹起峰值平滑交叉淡入新图层（Crossfade at motion peak）
     * 3. 二阶弹簧阻尼回稳（Overshoot & Settle）
     */
    setPose(nextPose, options = {}) {
      const targetPose = ROBIN_POSES.includes(nextPose) ? nextPose : "idle";
      const src = this.resolveSrc(targetPose);

      if (targetPose === this.currentPose && !options.force) {
        if (options.bounce) {
          this.springs.ty.velocity -= 110 * options.bounce;
          this.springs.sy.velocity += 1.6 * options.bounce;
          this.springs.sx.velocity -= 1.2 * options.bounce;
        }
        return;
      }

      if (this.pendingSwapTimer) {
        clearTimeout(this.pendingSwapTimer);
        this.pendingSwapTimer = null;
      }

      const bounce = options.bounce ?? 1;
      const doSwap = () => {
        const fromIdx = this.activeLayerIdx;
        const toIdx = 1 - fromIdx;
        const nextLayer = this.layers[toIdx];
        nextLayer.src = src;
        nextLayer.style.opacity = "0";

        this.activeLayerIdx = toIdx;
        this.currentPose = targetPose;
        this.crossfade = {
          startAt: performance.now(),
          durationMs: options.fadeMs || 150,
          fromIdx,
          toIdx
        };

        // 弹起动势（拉伸 + 轻跳）
        this.springs.ty.velocity -= 155 * bounce;
        this.springs.sy.velocity += 2.3 * bounce;
        this.springs.sx.velocity -= 1.9 * bounce;
        this.springs.rot.velocity += (targetPose === "jump" || targetPose === "cheer" ? 55 : 28) * (Math.random() > 0.5 ? 1 : -1);
      };

      if (options.immediateCrossfade) {
        doSwap();
        return;
      }

      // 第一阶段：75ms 微蓄力压扁
      this.springs.sx.velocity += 2.1 * bounce;
      this.springs.sy.velocity -= 2.3 * bounce;
      this.springs.ty.velocity += 55 * bounce;
      this.pendingSwapTimer = setTimeout(doSwap, 75);
    }

    _update(dt, now) {
      const t = this.elapsed;
      let baseTx = 0;
      let baseTy = 0;
      let baseSx = 1;
      let baseSy = 1;
      let baseRot = 0;

      // 每个姿态专属 60fps 持续生命感微动
      if (this.dragging) {
        baseTy = -8 + Math.sin(t * 16) * 2.5;
        baseRot = this.dragTilt;
        baseSy = 1.03;
        baseSx = 0.97;
      } else {
        switch (this.currentPose) {
          case "cheer":
            baseTy = -Math.abs(Math.sin(t * 5.2)) * 7;
            baseSx = 1 - Math.sin(t * 5.2) * 0.025;
            baseSy = 1 + Math.sin(t * 5.2) * 0.03;
            baseRot = Math.sin(t * 3.2) * 2.8;
            break;
          case "jump":
            baseTy = -6 - Math.abs(Math.sin(t * 4.2)) * 6;
            baseRot = Math.sin(t * 3.5) * 3.2;
            break;
          case "wave":
            baseTy = Math.sin(t * 3.8) * 1.8;
            baseRot = Math.sin(t * 2.8) * 2.6;
            baseSx = 1 + Math.sin(t * 2.2) * 0.016;
            baseSy = 1 - Math.sin(t * 2.2) * 0.016;
            break;
          case "sit":
            baseTy = 3 + Math.sin(t * 1.8) * 1.0;
            baseSx = 1 + Math.sin(t * 1.8) * 0.018;
            baseSy = 1 - Math.sin(t * 1.8) * 0.018;
            baseRot = Math.sin(t * 1.1) * 1.2;
            break;
          case "sing":
            baseTy = Math.sin(t * 2.6) * 1.6;
            baseRot = Math.sin(t * 2.1) * 3.4;
            baseSx = 1 + Math.sin(t * 2.6) * 0.015;
            baseSy = 1 - Math.sin(t * 2.6) * 0.015;
            break;
          case "sleep":
            baseTy = 2 + Math.sin(t * 1.2) * 1.2;
            baseSx = 1 + Math.sin(t * 1.2) * 0.024;
            baseSy = 1 - Math.sin(t * 1.2) * 0.024;
            baseRot = -2.2 + Math.sin(t * 1.2) * 1.4;
            break;
          default: // idle
            baseSx = 1 + Math.sin(t * 2.1) * 0.018;
            baseSy = 1 - Math.sin(t * 2.1) * 0.018;
            baseTy = Math.sin(t * 2.1 - 0.6) * 1.4;
            baseRot = Math.sin(t * 1.15) * 1.2 + this.lookTilt;
            break;
        }

        // 说话时叠加细腻的节拍点头律动
        if (now < this.speakingUntil) {
          const talkBeat = Math.abs(Math.sin(t * 11));
          baseTy -= talkBeat * 2.6;
          baseSy += talkBeat * 0.022;
          baseSx -= talkBeat * 0.016;
        }
      }

      // 推进二阶弹簧
      const tx = baseTx + stepSpring(this.springs.tx, dt);
      const ty = baseTy + stepSpring(this.springs.ty, dt);
      const sx = baseSx * stepSpring(this.springs.sx, dt);
      const sy = baseSy * stepSpring(this.springs.sy, dt);
      const rot = baseRot + stepSpring(this.springs.rot, dt);

      this.stageEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(
        2
      )}px, 0) rotate(${rot.toFixed(2)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;

      // 脚底接地阴影随跳跃高度动态缩放淡化
      if (this.shadowEl) {
        const lift = Math.max(0, -ty);
        const shadowScale = Math.max(0.55, 1 - lift * 0.022);
        const shadowOpacity = Math.max(0.14, 0.34 - lift * 0.012);
        this.shadowEl.style.transform = `translateX(-50%) scale(${shadowScale.toFixed(3)})`;
        this.shadowEl.style.opacity = shadowOpacity.toFixed(3);
      }

      // 处理双层平滑交叉淡入
      if (this.crossfade) {
        const p = Math.min(1, (now - this.crossfade.startAt) / this.crossfade.durationMs);
        // smoothstep 缓动曲线
        const eased = p * p * (3 - 2 * p);
        this.layers[this.crossfade.toIdx].style.opacity = eased.toFixed(3);
        this.layers[this.crossfade.fromIdx].style.opacity = (1 - eased).toFixed(3);
        if (p >= 1) {
          this.crossfade = null;
        }
      }
    }
  }

  AC.ROBIN_POSES = ROBIN_POSES;
  AC.EMOTION_TO_POSE = EMOTION_TO_POSE;
  AC.SpriteAnimator = SpriteAnimator;
})(typeof globalThis !== "undefined" ? globalThis : this);
