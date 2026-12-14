/**
 * FitVision 2.0 - Decart Lucy 官方实时换装适配器 (Decart Adapter)
 * Adapter for the Decart virtual try-on API.
 * 核心特性:
 *  - 基于 @decartai/sdk 与 lucy-vton-latest 官方模型
 *  - 真正 WebRTC 长连接热换装 (.setImage)，杜绝销毁重建导致的冷启动与卡顿
 *  - 支持结构化动词 Prompt、图片缩放与格式规整
 */

function connectionFailure(error) {
  switch (error?.code) {
    case "TOKEN_INVALID":
    case "TOKEN_EXPIRED":
    case "TOKEN_VERIFY_ERROR":
    case "INVALID_API_KEY":
      return "Decart 视频网关拒绝了本次短期凭证";
    case "MODEL_NOT_FOUND":
      return "Decart 视频网关不支持当前试衣模型";
    case "WEBRTC_WEBSOCKET_ERROR":
    case "WEBRTC_SIGNALING_ERROR":
      return "Decart 视频信令握手失败";
    case "WEBRTC_ICE_ERROR":
    case "WEBRTC_TIMEOUT_ERROR":
    case "LIVEKIT_INITIALIZATION_ERROR":
      return "Decart 媒体协商失败，请检查当前网络到媒体节点的连接";
    default:
      if (typeof error?.message === "string" && error.message.includes("could not establish pc connection")) {
        return "Decart 已分配媒体房间，但 WebRTC 媒体协商超时";
      }
      return "Decart 视频连接未建立或已中断";
  }
}

// 辅助：加载图片为 HTMLImageElement
function loadImageElement(blob) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("服装图片加载失败"));
    };
    img.src = url;
  });
}

// 辅助：将 URL / DataURL 转换为统一白底 JPEG Blob
async function urlToImageBlob(url) {
  if (url instanceof Blob) return url;
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || 512;
      canvas.height = img.naturalHeight || 512;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas 上下文获取失败"));
        return;
      }
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("服装图片转换 Blob 失败"));
        },
        "image/jpeg",
        0.9
      );
    };
    img.onerror = () => reject(new Error("远程服装图片拉取失败"));
    img.src = url;
  });
}

// 辅助：智能缩放单品图片（最大 1024 像素），减小实时传输负担
async function resizeImageBlob(blob, maxSize = 1024) {
  const img = await loadImageElement(blob);
  const { naturalWidth: w, naturalHeight: h } = img;
  if (w <= maxSize && h <= maxSize) return blob;

  const scale = maxSize / Math.max(w, h);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return blob;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("图片缩放失败"))),
      "image/jpeg",
      0.85
    );
  });
}

// 结构化动词 Prompt 构建规则（参考 Decart 官方规范，避免中英混拼损伤画质）
function buildVerbPrompt(options = {}) {
  const { garmentName, category, customPrompt } = options;
  if (customPrompt && customPrompt.trim()) {
    return customPrompt.trim();
  }
  const cat = (category || "").toLowerCase();
  const hasAsciiName = typeof garmentName === "string" && /^[a-zA-Z0-9\s\-_,.]+$/.test(garmentName.trim());
  const label = hasAsciiName && garmentName.trim() ? garmentName.trim() : null;

  if (cat.includes("饰品") || cat.includes("帽子") || cat.includes("围巾") || cat.includes("accessor") || cat.includes("hat")) {
    return `Add this ${label || "fashion accessory"} to the person naturally, matching lighting, perspective, and preserving identity.`;
  }
  if (cat.includes("下装") || cat.includes("裤") || cat.includes("裙") || cat.includes("bottom") || cat.includes("skirt") || cat.includes("pants")) {
    return `Substitute the person's lower-body clothing with this ${label || "bottom garment"}, matching exact fabric, color, drape, and body silhouette while preserving upper clothing, face, and background.`;
  }
  if (cat.includes("连衣裙") || cat.includes("dress")) {
    return `Substitute the person's outfit with this ${label || "dress"}, preserving exact fabric texture, silhouette, natural drape, identity, pose, and background.`;
  }
  if (cat.includes("外套") || cat.includes("outerwear") || cat.includes("coat") || cat.includes("jacket")) {
    return `Dress the person in this ${label || "outerwear jacket"}, preserving exact cut, collar, fabric texture, identity, pose, and background.`;
  }
  return `Substitute the person's upper garment with this ${label || "garment"}, matching exact color, pattern, fit, and natural fabric folds while preserving face, pose, and background.`;
}

export class DecartAdapter {
  constructor() {
    this.id = "decart_lucy";
    this.name = "Decart Lucy Realtime";
    this.client = null;
    this.rtClient = null;
    this.outboundStream = null;
    this.currentGarmentBlob = null;
    this.currentPrompt = "";
    this.status = "idle";
    this.onStatusChange = null;
  }

  _setStatus(newStatus) {
    this.status = newStatus;
    if (typeof this.onStatusChange === "function") {
      this.onStatusChange(newStatus, { provider: this.id });
    }
  }

  /**
   * 建立 Decart WebRTC 实时视频流长连接
   */
  async prepare() {
    const sdkUrl = "https://esm.sh/@decartai/sdk@0.2.7";
    const mod = await import(sdkUrl);
    if (!mod.createDecartClient || !mod.models) throw new Error("Decart SDK 导出对象不符合预期");
    return mod;
  }

  async connect({ stream, sdk, tokenData, onRemoteStream, onStatusChange }) {
    this.onStatusChange = onStatusChange;
    const generation = this.generation = (this.generation || 0) + 1;
    this._setStatus("connecting");

    try {
      const mod = sdk || await this.prepare();

      if (generation !== this.generation) throw new Error("连接已取消");
      if (tokenData.success !== true) throw new Error("缺少经过验证的短期凭证");
      const resolvedKey = tokenData.client_token;
      if (!resolvedKey) {
        throw new Error("缺少有效的 Decart API Key 或 Client Token，请在【⚙️ 引擎配置】中填入");
      }
      let credentialUsed = false;
      this.client = mod.createDecartClient({
        apiKeyProvider: () => {
          if (credentialUsed || generation !== this.generation) {
            throw new Error("本次许可仅允许一次拨号，重新连接需重新确认");
          }
          credentialUsed = true;
          return resolvedKey;
        },
        telemetry: false,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      });
      const modelName = tokenData.model || "lucy-vton-latest";
      const model = mod.models.realtime(modelName);

      const promptText = tokenData.prompt || "Realtime virtual try-on, preserve identity, redraw clothing naturally.";
      this.currentPrompt = promptText;

      // End the outbound tracks even while the SDK has yet to return a connection handle.
      // Downsample cloned outbound track to 720p@24fps to prevent cross-border WebRTC packet loss while keeping local preview HD.
      this.outboundStream = stream?.clone() ?? null;
      const outboundVideoTrack = this.outboundStream?.getVideoTracks?.()?.[0];
      if (outboundVideoTrack && typeof outboundVideoTrack.applyConstraints === "function") {
        await outboundVideoTrack.applyConstraints({
          width: { ideal: 1280, max: 1280 },
          height: { ideal: 720, max: 720 },
          frameRate: { ideal: 24, max: 24 },
        }).catch(() => {});
      }
      const rtClient = await this.client.realtime.connect(this.outboundStream, {
        model,
        retries: 0,
        onConnectionChange: (state) => {
          if (generation !== this.generation) return;
          if (state === "reconnecting" || state === "disconnected") {
            this._setStatus("error");
            this.stop().catch(() => {});
            return;
          }
          this._setStatus(state);
        },
        onRemoteStream: (remoteStream) => {
          if (generation === this.generation && typeof onRemoteStream === "function") {
            onRemoteStream(remoteStream);
          }
        },
        initialState: {
          prompt: { text: promptText, enhance: false },
        },
      });

      if (generation !== this.generation) {
        if (this._stopPromise) await this._stopPromise;
        this.rtClient = rtClient;
        await this.stop();
        throw new Error("连接已取消");
      }
      rtClient.on("error", (err) => {
        if (generation !== this.generation) return;
        console.error("[DecartAdapter] 连接异常");
        this._setStatus("error");
      });

      this.rtClient = rtClient;
      this._setStatus("connected");
      return { ok: true, provider: this.id };
    } catch (err) {
      console.error("[DecartAdapter] connect 失败");
      if (generation === this.generation) {
        this.outboundStream?.getTracks().forEach(track => track.stop());
        this.outboundStream = null;
        this._setStatus("error");
      }
      const failure = new Error(connectionFailure(err));
      failure.name = "DecartConnectError";
      throw failure;
    }
  }

  /**
   * 动态无缝换装（热切换，不打断推流与 WebRTC 连接）
   */
  async setImage(garmentData, options = {}) {
    if (!this.rtClient) {
      throw new Error("Decart 实时会话尚未建立，无法进行热换装");
    }

    const generation = this.generation;
    this._setStatus("switching");

    try {
      // 1. 数据规整为 Blob
      let blob;
      if (garmentData instanceof Blob) {
        blob = garmentData;
      } else if (typeof garmentData === "string") {
        blob = await urlToImageBlob(garmentData);
      } else if (garmentData?.image_url || garmentData?.image_data_url) {
        blob = await urlToImageBlob(garmentData.image_data_url || garmentData.image_url);
      } else {
        throw new Error("无效的服装数据格式");
      }

      // 2. 图像自适应缩放（防止大图卡死带宽）
      const resizedBlob = await resizeImageBlob(blob, 1024);
      if (generation !== this.generation) throw new Error("换装已取消");
      this.currentGarmentBlob = resizedBlob;

      // 3. 构建结构化 Prompt
      const finalPrompt = buildVerbPrompt({
        garmentName: options.name || garmentData?.name,
        category: options.category || garmentData?.category,
        customPrompt: options.prompt,
      });
      this.currentPrompt = finalPrompt;

      // 4. 调用官方原生的热切换接口
      await this.rtClient.setImage(resizedBlob, {
        prompt: finalPrompt,
        enhance: false,
      });

      if (generation !== this.generation) throw new Error("换装已取消");

      this._setStatus("generating");
      return { ok: true, prompt: finalPrompt };
    } catch (err) {
      console.error("[DecartAdapter] setImage 换装失败");
      if (generation === this.generation) this._setStatus("connected");
      throw new Error("Decart 操作未完成，请检查本地配置与停止状态");
    }
  }

  /**
   * 暂停（可选：断开视频帧或静止）
   */
  async pause() {
    return this.stop();
  }

  async resume() {
    throw new Error("云端会话不会自动恢复，请重新确认后开始");
  }

  /**
   * 彻底断开会话与连接
   */
  async stop() {
    if (this._stopPromise) return this._stopPromise;
    const task = async () => {
      this.generation = (this.generation || 0) + 1;
      this.outboundStream?.getTracks().forEach(track => track.stop());
      this.outboundStream = null;
      this._setStatus("stopping");
      let localDisconnected = !this.rtClient;
      try {
        if (this.rtClient) {
          const disconnect = this.rtClient.disconnect || this.rtClient.close;
          if (typeof disconnect !== "function") throw new Error("no disconnect method");
          await disconnect.call(this.rtClient);
          localDisconnected = true;
        }
      } catch {
        // Retain the handle for an explicit retry. SDK errors must not expose credentials.
        localDisconnected = false;
      }
      if (localDisconnected) {
        this.rtClient = null;
        this.client = null;
        this.currentGarmentBlob = null;
      }
      this._setStatus("uncertain");
      return { ok: false, local_disconnected: localDisconnected,
        remote_confirmed: false, billing_status: "unknown", status: "uncertain" };
    };
    this._stopPromise = task();
    try { return await this._stopPromise; }
    finally { this._stopPromise = null; }
  }
}
