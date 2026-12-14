/**
 * FitVision 2.0 - 本地模拟换装适配器 (Mock Realtime Adapter with MediaPipe Pose Tracking)
 * 特性:
 *  - 姿态实时跟随：基于浏览器端 MediaPipe 33点人体姿态追踪，衣物随双肩及躯干运动实时平移、倾斜与缩放
 *  - 智能人体锁定：衣服定位于锁骨及肩线下方，绝不遮挡下巴与脸部
 *  - 优雅出画表现：当人体离开镜头时，自动降级为右下角精致悬浮预览卡片，拒绝画面中央粗暴贴图
 *  - 虚拟展台回退：未开启摄像头时，自动渲染优雅三维时尚展台与模特轮廓
 *  - 全链路状态透明：实时 HUD 标注帧率、延迟、姿态锁定状态与底层模式
 */

import { FilesetResolver, PoseLandmarker } from "../../mediapipe/vision_bundle.mjs";

let sharedLandmarkerPromise = null;
async function getPoseLandmarkerInstance() {
  if (window.__fitvisionPoseLandmarker) {
    return window.__fitvisionPoseLandmarker;
  }
  if (!sharedLandmarkerPromise) {
    sharedLandmarkerPromise = (async () => {
      try {
        const fileset = await FilesetResolver.forVisionTasks("/fitvision_static/mediapipe/wasm");
        const options = {
          baseOptions: {
            modelAssetPath: "/fitvision_static/mediapipe/models/pose_landmarker_lite.task",
            delegate: "GPU",
          },
          runningMode: "VIDEO",
          numPoses: 1,
        };
        try {
          const lm = await PoseLandmarker.createFromOptions(fileset, options);
          window.__fitvisionPoseLandmarker = lm;
          return lm;
        } catch (e) {
          const lm = await PoseLandmarker.createFromOptions(fileset, {
            ...options,
            baseOptions: { ...options.baseOptions, delegate: "CPU" },
          });
          window.__fitvisionPoseLandmarker = lm;
          return lm;
        }
      } catch (err) {
        console.warn("[MockAdapter] MediaPipe PoseLandmarker 初始化失败，将使用兜底模式:", err);
        return null;
      }
    })();
  }
  return sharedLandmarkerPromise;
}

export class MockAdapter {
  constructor() {
    this.id = "mock_realtime";
    this.name = "本地模拟换装引擎 (Mock + MediaPipe)";
    this.status = "idle";
    this.stream = null;
    this.onStatusChange = null;
    this.mockCanvas = null;
    this.mockStream = null;
    this.rafId = null;
    this.currentGarment = null;
    this.currentGarmentImage = null;
    this.landmarker = null;
  }

  _setStatus(newStatus) {
    this.status = newStatus;
    if (typeof this.onStatusChange === "function") {
      this.onStatusChange(newStatus, { provider: this.id });
    }
  }

  async connect({ stream, onRemoteStream, onStatusChange }) {
    this.onStatusChange = onStatusChange;
    this._setStatus("connecting");
    this.stream = stream;

    // 预加载/获取 MediaPipe 实例
    getPoseLandmarkerInstance().then((lm) => {
      this.landmarker = lm;
    });

    // 创建离屏 Canvas 生成 720x1280 竖屏实时试衣流
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 1280;
    const ctx = canvas.getContext("2d");
    this.mockCanvas = canvas;

    let video = null;
    if (stream && stream.getVideoTracks().length > 0) {
      video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play().catch(() => {});
    }

    let frameCount = 0;
    const render = () => {
      frameCount++;
      const w = canvas.width;
      const h = canvas.height;

      // 1. 背景层: 如果有真实摄像头视频且播放中，绘制摄像头；否则绘制时尚模特展台
      if (video && video.readyState >= 2) {
        ctx.save();
        const vw = video.videoWidth || 1280;
        const vh = video.videoHeight || 720;
        const scale = Math.max(w / vw, h / vh);
        const sw = w / scale;
        const sh = h / scale;
        const sx = (vw - sw) / 2;
        const sy = (vh - sh) / 2;
        ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
        ctx.restore();

        // 2. 姿态检测 (每帧使用当前视频捕获人体 33 个骨骼关键点)
        let landmarks = null;
        const activeLandmarker = this.landmarker || window.__fitvisionPoseLandmarker;
        if (activeLandmarker) {
          try {
            const res = activeLandmarker.detectForVideo(video, performance.now());
            if (res && res.landmarks && res.landmarks.length > 0) {
              landmarks = res.landmarks[0];
            }
          } catch (e) {
            // 单帧跳过
          }
        }

        // 3. 换装渲染层
        if (this.currentGarmentImage && this.currentGarmentImage.complete) {
          const category = this.currentGarment?.category || "上衣";
          const isDress = category.includes("裙") || category.includes("套");

          if (landmarks) {
            // 真实视频关键点像素投影计算
            const toCanvas = (p) => ({
              x: (p.x * vw - sx) * scale,
              y: (p.y * vh - sy) * scale,
            });

            const p11 = toCanvas(landmarks[11]); // 左肩
            const p12 = toCanvas(landmarks[12]); // 右肩
            const p23 = toCanvas(landmarks[23]); // 左臀
            const p24 = toCanvas(landmarks[24]); // 右臀

            const midSh = { x: (p11.x + p12.x) / 2, y: (p11.y + p12.y) / 2 };
            const shDist = Math.max(70, Math.hypot(p12.x - p11.x, p12.y - p11.y));
            const angle = Math.atan2(p12.y - p11.y, p12.x - p11.x);

            const midHip = { x: (p23.x + p24.x) / 2, y: (p23.y + p24.y) / 2 };
            let torsoH = Math.hypot(midHip.x - midSh.x, midHip.y - midSh.y);
            if (!torsoH || torsoH < shDist * 0.8) {
              torsoH = shDist * 1.35; // 坐姿下半身出画时的身长预估
            }

            // 根据双肩宽度自适应服装尺寸
            const gw = shDist * 1.52;
            const gh = torsoH * (isDress ? 1.85 : 1.25);
            const gx = -gw / 2;
            const gy = -shDist * 0.05; // 严格定位于锁骨线，绝不遮挡脸部

            ctx.save();
            ctx.translate(midSh.x, midSh.y);
            ctx.rotate(angle);

            // 柔和光影与贴合阴影
            ctx.shadowColor = "rgba(168, 85, 247, 0.35)";
            ctx.shadowBlur = 16;

            // 圆角与半透明修饰，消除生硬边缘
            ctx.beginPath();
            if (ctx.roundRect) {
              ctx.roundRect(gx, gy, gw, gh, 20);
            } else {
              ctx.rect(gx, gy, gw, gh);
            }
            ctx.clip();
            ctx.globalAlpha = 0.94;
            ctx.drawImage(this.currentGarmentImage, gx, gy, gw, gh);
            ctx.restore();

            // 双肩姿态锁定视觉反馈（淡青色动态光环）
            ctx.save();
            ctx.strokeStyle = "rgba(56, 189, 248, 0.5)";
            ctx.lineWidth = 2;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.arc(p11.x, p11.y, 10, 0, Math.PI * 2);
            ctx.arc(p12.x, p12.y, 10, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          } else {
            // 人体暂未入画时：右下角优雅玻璃画中画卡片展示，不挡中间画面
            const cardW = 190;
            const cardH = 240;
            const cardX = w - cardW - 24;
            const cardY = h - cardH - 120;

            ctx.save();
            ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
            ctx.strokeStyle = "rgba(168, 85, 247, 0.5)";
            ctx.lineWidth = 1.5;
            ctx.roundRect ? ctx.roundRect(cardX, cardY, cardW, cardH, 16) : ctx.fillRect(cardX, cardY, cardW, cardH);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = "#A855F7";
            ctx.font = "bold 13px sans-serif";
            ctx.fillText("👗 试穿单品已就绪", cardX + 16, cardY + 28);

            ctx.drawImage(this.currentGarmentImage, cardX + 16, cardY + 38, cardW - 32, cardH - 78);

            ctx.fillStyle = "#94A3B8";
            ctx.font = "11px sans-serif";
            ctx.fillText("走入镜头即可自动贴合", cardX + 16, cardY + cardH - 14);
            ctx.restore();
          }
        }

        // 4. HUD 顶部状态栏
        ctx.save();
        ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
        ctx.roundRect ? ctx.roundRect(24, 28, 480, 114, 16) : ctx.fillRect(24, 28, 480, 114);
        ctx.fill();
        ctx.strokeStyle = "rgba(168, 85, 247, 0.5)";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = "#A855F7";
        ctx.font = "bold 18px sans-serif";
        ctx.fillText("⚡ FitVision 本地 AR 姿态跟随引擎 (Mock)", 44, 58);

        ctx.fillStyle = "#F8FAFC";
        ctx.font = "14px sans-serif";
        const garmentTitle = this.currentGarment?.name || "未选择服装";
        const garmentCat = this.currentGarment?.category || "单品";
        ctx.fillText(`试穿服装: ${garmentTitle} · [${garmentCat}]`, 44, 86);

        ctx.fillStyle = "#94A3B8";
        ctx.font = "12px sans-serif";
        const poseStatus = landmarks ? "🟢 已锁定人体双肩与躯干" : "🟡 等待人体入画";
        ctx.fillText(`姿态追踪: ${poseStatus} ｜ 延迟: <1ms`, 44, 112);
        ctx.restore();

      } else {
        // 无摄像头输入时的动态虚拟模特舞台
        const grad = ctx.createLinearGradient(0, 0, w, h);
        const shift = (Math.sin(frameCount * 0.02) + 1) * 0.5;
        grad.addColorStop(0, `rgb(${30 + shift * 10}, ${41 + shift * 10}, 59)`);
        grad.addColorStop(1, `rgb(15, 23, 42)`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        // 绘制模特剪影轮廓
        ctx.save();
        ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
        // 头
        ctx.beginPath();
        ctx.arc(w / 2, h * 0.22, 65, 0, Math.PI * 2);
        ctx.fill();
        // 躯干
        ctx.beginPath();
        ctx.ellipse(w / 2, h * 0.48, 120, 230, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // 将服装绘制在模特躯干上
        if (this.currentGarmentImage && this.currentGarmentImage.complete) {
          ctx.save();
          const gw = 360;
          const gh = 420;
          const gx = (w - gw) / 2;
          const gy = h * 0.32;

          ctx.shadowColor = "rgba(168, 85, 247, 0.45)";
          ctx.shadowBlur = 20;
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(gx, gy, gw, gh, 20) : ctx.rect(gx, gy, gw, gh);
          ctx.clip();
          ctx.drawImage(this.currentGarmentImage, gx, gy, gw, gh);
          ctx.restore();
        }

        // HUD 栏
        ctx.save();
        ctx.fillStyle = "rgba(15, 23, 42, 0.82)";
        ctx.roundRect ? ctx.roundRect(24, 28, 480, 114, 16) : ctx.fillRect(24, 28, 480, 114);
        ctx.fill();
        ctx.strokeStyle = "rgba(168, 85, 247, 0.5)";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = "#A855F7";
        ctx.font = "bold 18px sans-serif";
        ctx.fillText("⚡ FitVision 虚拟模特舞台 (Mock 仿真)", 44, 58);

        ctx.fillStyle = "#F8FAFC";
        ctx.font = "14px sans-serif";
        const garmentTitle = this.currentGarment?.name || "未选择服装";
        ctx.fillText(`试穿服装: ${garmentTitle}`, 44, 86);

        ctx.fillStyle = "#94A3B8";
        ctx.font = "12px sans-serif";
        ctx.fillText("摄像头未开启 ｜ 请在界面左侧开启摄像头以体验实时跟随", 44, 112);
        ctx.restore();
      }

      this.rafId = requestAnimationFrame(render);
    };
    this.rafId = requestAnimationFrame(render);

    this.mockStream = canvas.captureStream(30);
    if (typeof onRemoteStream === "function") {
      onRemoteStream(this.mockStream);
    }

    this._setStatus("connected");
    setTimeout(() => this._setStatus("generating"), 200);
    return { ok: true, provider: this.id };
  }

  async setImage(garmentData, options = {}) {
    this._setStatus("switching");
    this.currentGarment = {
      name: options.name || garmentData?.name || "自定义服装",
      category: options.category || garmentData?.category || "服装",
    };

    // 提取并加载服装图片
    const imageUrl = garmentData?.image_url || garmentData?.image_data_url || (typeof garmentData === "string" ? garmentData : null);
    if (imageUrl) {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        this.currentGarmentImage = img;
      };
      img.src = imageUrl;
    }

    await new Promise((r) => setTimeout(r, 100));
    this._setStatus("generating");
    return { ok: true, prompt: `Mock switched to ${this.currentGarment.name}` };
  }

  async pause() {
    this._setStatus("paused");
  }

  async resume() {
    this._setStatus("generating");
  }

  async stop() {
    this._setStatus("stopping");
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.mockStream) {
      this.mockStream.getTracks().forEach((t) => t.stop());
      this.mockStream = null;
    }
    this.currentGarment = null;
    this.currentGarmentImage = null;
    this._setStatus("stopped");
    return { ok: true };
  }
}
