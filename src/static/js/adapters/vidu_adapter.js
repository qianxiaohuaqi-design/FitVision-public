/**
 * FitVision 2.0 - 生数科技 Vidu S2-Editing 国内实时视频换装适配器 (Vidu Adapter)
 * 协议对齐官方仓库: shengshu-ai/vidu-s-api (POST /live/s_editing/realtime + WS control proxy + AliRTC 7.1.9)
 * 安全边界:
 *  - VIDU_API_KEY 与 client_secret 全程保留在 FitVision 服务端，浏览器仅连接本机 WS 控制代理与短期 RTC Token
 *  - Aliyun Web RTC SDK 仅在用户显式发起 Vidu 会话时按需加载，平时零外网请求
 */

const ALIRTC_SDK_URL = "https://g.alicdn.com/apsara-media-box/imp-web-rtc/7.1.9/aliyun-rtc-sdk.js";
const CAMERA_TRACK = 1;
const RTC_CONNECTED = 3;
const RTC_RECONNECTING = 4;
const RENDERER_RECHECK_MS = 5000;
const VIDU_END_MESSAGES = new Map([
  ["internal_render_error", "Vidu 云端渲染失败"],
  ["render_internal_error", "Vidu 云端渲染失败"],
  ["render_ready_timeout", "Vidu 云端渲染器准备超时"],
  ["render_reconnect_timeout", "Vidu 云端渲染连接恢复超时"],
  ["client_reconnect_timeout", "Vidu 等待客户端恢复连接超时"],
  ["credit_insufficient", "Vidu 账户积分不足"],
]);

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

async function blobToJpegDataUri(garmentData, maxSize = 1024) {
  let blob = null;
  if (garmentData instanceof Blob) {
    blob = garmentData;
  } else if (typeof garmentData === "string") {
    if (garmentData.startsWith("data:image/")) return garmentData;
    const res = await fetch(garmentData);
    blob = await res.blob();
  } else if (garmentData?.image_url || garmentData?.image_data_url) {
    const url = garmentData.image_data_url || garmentData.image_url;
    if (url.startsWith("data:image/")) return url;
    const res = await fetch(url);
    blob = await res.blob();
  }
  if (!blob) throw new Error("无效的服饰图像数据");

  const img = await loadImageElement(blob);
  const { naturalWidth: w, naturalHeight: h } = img;
  const scale = Math.min(1, maxSize / Math.max(w || 1, h || 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 上下文获取失败");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.88);
}

function loadAliRtcScript(url = ALIRTC_SDK_URL) {
  if (typeof window !== "undefined" && window.AliRtcEngine?.getInstance) {
    return Promise.resolve(window.AliRtcEngine);
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${url}"]`);
    if (existing && window.AliRtcEngine?.getInstance) {
      resolve(window.AliRtcEngine);
      return;
    }
    const script = document.createElement("script");
    script.src = url;
    script.async = true;
    script.onload = () => {
      if (window.AliRtcEngine?.getInstance) resolve(window.AliRtcEngine);
      else reject(new Error("阿里云 RTC SDK 加载完成但未导出 AliRtcEngine"));
    };
    script.onerror = () => reject(new Error("阿里云 RTC SDK 加载失败，请检查网络连接"));
    document.head.appendChild(script);
  });
}

export class ViduAdapter {
  constructor() {
    this.id = "vidu_stream";
    this.name = "生数科技 Vidu S2 实时换装";
    this.status = "idle";
    this.engine = null;
    this.socket = null;
    this.renderUid = "";
    this.liveId = "";
    this.generation = 0;
    this.controlReady = false;
    this.presenceTimer = null;
    this.onStatusChange = null;
    this._onAfterCameraRelease = null;
    this._onBeforeCameraRelease = null;
    this._stopPromise = null;
    this._remoteVideoEl = null;
    this._remoteBinding = 0;
    this._rendererRecheck = null;
    this._rtcSetup = null;
    this._cameraHandedOver = false;
  }

  _setStatus(newStatus, reason) {
    this.status = newStatus;
    if (typeof this.onStatusChange === "function") {
      this.onStatusChange(newStatus, { provider: this.id, reason });
    }
  }

  async prepare() {
    return loadAliRtcScript();
  }

  setPageVisible(visible) {
    clearInterval(this.presenceTimer);
    this.presenceTimer = null;
    const report = () => {
      if (this.socket?.readyState !== WebSocket.OPEN) return;
      try { this.socket.send(JSON.stringify({ action: "presence", visible })); }
      catch { /* The control proxy will expire a disconnected client. */ }
    };
    report();
    if (visible && this.controlReady) this.presenceTimer = setInterval(report, 15000);
  }

  async connect({ stream, sdk, tokenData, onRemoteStream, onRemoteReady, onRemoteUnavailable, onStatusChange, onBeforeCameraPublish, onBeforeCameraRelease, onAfterCameraRelease, onActionError, onDiagnostic }) {
    this.onStatusChange = onStatusChange;
    this._onAfterCameraRelease = typeof onAfterCameraRelease === "function" ? onAfterCameraRelease : null;
    this._onBeforeCameraRelease = typeof onBeforeCameraRelease === "function" ? onBeforeCameraRelease : null;
    this._onActionError = typeof onActionError === "function" ? onActionError : null;
    const generation = ++this.generation;
    this.controlReady = false;
    this._cameraHandedOver = false;
    this._setStatus("connecting");

    try {
      if (!tokenData || tokenData.success !== true || !tokenData.ws_path || !tokenData.rtc?.token || !tokenData.render_uid) {
        throw new Error("缺少完整的 Vidu S2 实时会话凭证");
      }
      const Engine = sdk || await this.prepare();
      if (generation !== this.generation) throw new Error("连接已取消");
      if (!Engine?.getInstance) throw new Error("AliRtcEngine 不可用");
      if (typeof Engine.isSupported === "function") {
        const support = await Engine.isSupported();
        if (support && support.support === false) {
          throw new Error("当前浏览器不支持阿里云 WebRTC 实时试穿");
        }
      }
      if (generation !== this.generation) throw new Error("连接已取消");

      this.liveId = String(tokenData.live?.id || "");
      this.renderUid = String(tokenData.render_uid);

      // 1. Open control WebSocket through FitVision backend proxy and wait for on_live
      await this._connectControlSocket(tokenData.ws_path, generation, onDiagnostic);
      if (generation !== this.generation) throw new Error("连接已取消");

      const setup = Promise.resolve().then(() => this._joinAndPublish(
        Engine, tokenData.rtc, generation, onBeforeCameraPublish,
        { onRemoteStream, onRemoteReady, onRemoteUnavailable, onDiagnostic },
      ));
      this._rtcSetup = setup;
      try { await setup; }
      finally { if (this._rtcSetup === setup) this._rtcSetup = null; }
      if (generation !== this.generation) throw new Error("连接已取消");

      this._setStatus("connected");
      return { ok: true, provider: this.id, live_id: this.liveId };
    } catch (err) {
      if (generation === this.generation) {
        await this.stop().catch(() => {});
        this._setStatus("error");
      }
      throw new Error(err?.message || "Vidu S2 实时连接失败");
    }
  }

  async _joinAndPublish(Engine, rtc, generation, onBeforeCameraPublish, remoteEvents) {
    if (generation !== this.generation) throw new Error("连接已取消");
    const { onDiagnostic } = remoteEvents;
    // Join without auto-publishing so the local preview can keep the camera during signaling.
    const engine = Engine.getInstance();
    this.engine = engine;
    const canSubscribeRenderer = typeof engine.subscribeRemoteMediaStream === "function" &&
      typeof engine.getOnlineRemoteUsers === "function";
    let inputPublished = false;
    let rendererSubscribed = false;
    let rtcRecovering = false;
    let reconnectRechecked = false;
    const subscribeRenderer = (uid) => {
      if (!inputPublished || rendererSubscribed || generation !== this.generation || String(uid) !== this.renderUid) return;
      onDiagnostic?.("renderer_online");
      try { engine.subscribeRemoteMediaStream(this.renderUid, CAMERA_TRACK, true, false); }
      catch { /* The renderer may have left between its online event and subscription. */ }
    };
    const subscribeOnlineRenderer = () => {
      if (generation !== this.generation || rendererSubscribed) return;
      try { for (const uid of engine.getOnlineRemoteUsers()) subscribeRenderer(uid); }
      catch { /* A closing SDK may no longer expose its user list. */ }
    };
    this._bindRtcEvents(engine, generation, {
      ...remoteEvents,
      subscribeRenderer: canSubscribeRenderer ? subscribeRenderer : null,
      onSubscriptionChanged: (subscribed) => {
        rendererSubscribed = subscribed;
        if (subscribed) this._clearRendererRecheck();
      },
      onConnectionChanged: (state) => {
        if (Number(state) === RTC_RECONNECTING) {
          rtcRecovering = true;
          onDiagnostic?.("rtc_reconnecting");
        } else if (Number(state) === RTC_CONNECTED && rtcRecovering) {
          rtcRecovering = false;
          onDiagnostic?.("rtc_reconnected");
          if (canSubscribeRenderer && inputPublished && !rendererSubscribed && !reconnectRechecked) {
            reconnectRechecked = true;
            this._clearRendererRecheck();
            onDiagnostic?.("renderer_recheck_after_reconnect");
            subscribeOnlineRenderer();
          }
        }
      },
    });

    await engine.setChannelProfile("communication");
    if (typeof engine.setAudioOnlyMode === "function") {
      await engine.setAudioOnlyMode(false);
    }
    if (typeof engine.setDefaultSubscribeAllRemoteAudioStreams === "function") {
      await engine.setDefaultSubscribeAllRemoteAudioStreams(false);
    }
    await engine.publishLocalAudioStream?.(false);
    if (canSubscribeRenderer) await engine.setDefaultSubscribeAllRemoteVideoStreams?.(false);
    if (typeof engine.publishLocalVideoStream === "function") {
      await engine.publishLocalVideoStream(false);
    }
    if (generation !== this.generation) throw new Error("连接已取消");

    await engine.joinChannel(rtc.token, rtc.user_id);
    if (generation !== this.generation) throw new Error("连接已取消");
    onDiagnostic?.("rtc_joined");

    if (typeof engine.setVideoEncoderConfiguration === "function") {
      try {
        await engine.setVideoEncoderConfiguration({ dimensions: { width: 1280, height: 720 }, frameRate: 24 });
      } catch { /* optional */ }
    }
    if (generation !== this.generation) throw new Error("连接已取消");

    // Release the device only when AliRTC is ready to take over its preview.
    const localEl = document.getElementById("studio-camera");
    if (typeof onBeforeCameraPublish === "function") {
      this._cameraHandedOver = true;
      await onBeforeCameraPublish();
    }
    if (generation !== this.generation) throw new Error("连接已取消");
    if (localEl && typeof engine.setLocalViewConfig === "function") {
      try {
        localEl.hidden = false;
        await engine.setLocalViewConfig(localEl, 1);
        localEl.style.transform = window.isCameraMirrored !== false ? "scaleX(-1)" : "scaleX(1)";
      } catch { /* optional */ }
    }
    if (generation !== this.generation) throw new Error("连接已取消");
    if (typeof engine.startPreview === "function") {
      await engine.startPreview(1);
      if (generation === this.generation) onDiagnostic?.("camera_preview");
    }
    if (generation !== this.generation) throw new Error("连接已取消");
    if (typeof engine.publishLocalVideoStream === "function") {
      onDiagnostic?.("publish_requested");
      await engine.publishLocalVideoStream(true);
    }
    if (generation !== this.generation) throw new Error("连接已取消");
    inputPublished = true;
    if (canSubscribeRenderer) {
      // AliRTC defaults only cover new remote users. Subscribe to an already-online renderer explicitly.
      subscribeOnlineRenderer();
      if (!rendererSubscribed && generation === this.generation) {
        this._rendererRecheck = setTimeout(() => {
          this._rendererRecheck = null;
          if (generation !== this.generation || rendererSubscribed) return;
          onDiagnostic?.("renderer_recheck");
          subscribeOnlineRenderer();
        }, RENDERER_RECHECK_MS);
      }
    } else if (typeof engine.setDefaultSubscribeAllRemoteVideoStreams === "function") {
      await engine.setDefaultSubscribeAllRemoteVideoStreams(true);
    }
    if (generation !== this.generation) throw new Error("连接已取消");
  }

  _clearRendererRecheck() {
    clearTimeout(this._rendererRecheck);
    this._rendererRecheck = null;
  }

  _connectControlSocket(wsPath, generation, onDiagnostic) {
    return new Promise((resolve, reject) => {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${protocol}//${window.location.host}${wsPath}`);
      this.socket = socket;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("Vidu 渲染器启动超时，请重试"));
        }
      }, 115000);

      const fail = (message) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error(message));
        } else if (generation === this.generation) {
          this._setStatus("error");
          this.stop().catch(() => {});
        }
      };

      socket.addEventListener("message", (event) => {
        if (generation !== this.generation) return;
        let data;
        try { data = JSON.parse(event.data); } catch { return; }
        if (data.event === "remote_open") {
          onDiagnostic?.("remote_open");
        } else if (data.event === "on_live") {
          clearTimeout(timer);
          if (!this.controlReady) {
            this.controlReady = true;
            onDiagnostic?.("control_ready");
            this.setPageVisible(!document.hidden);
            this._setStatus("on_live");
          }
          if (!settled) {
            settled = true;
            resolve();
          }
        } else if (data.event === "not_ready") {
          onDiagnostic?.("not_ready");
          this._setStatus("connecting");
        } else if (data.event === "fatal") {
          fail(data.message || "Vidu 控制通道初始化失败");
        } else if (data.event === "server_hangup" || data.event === "server_stop") {
          const reason = data.event === "server_hangup"
            ? VIDU_END_MESSAGES.get(String(data.reason || "").trim().toLowerCase()) || "Vidu 已结束本次试衣"
            : data.reason || "本次试衣已结束";
          onDiagnostic?.(reason === "Vidu 云端渲染失败" ? "provider_render_error" : "provider_ended");
          if (!settled) fail(reason);
          else {
            this._setStatus("server_stop", reason);
            this.stop().catch(() => {});
          }
        } else if (data.event === "remote_closed") {
          fail("Vidu 远端控制连接已断开");
        } else if (data.event === "action_error") {
          this._onActionError?.(data.message || "热换装指令未生效");
        } else if (data.message?.type === 14 && data.message?.payload?.switch_prompt_ack?.success === false) {
          const ack = data.message.payload.switch_prompt_ack;
          const msg = ack.error_msg || ack.error_code || "切换服装未生效";
          this._onActionError?.(`热换装失败：${msg}`);
        }
      });
      socket.addEventListener("close", () => fail("Vidu 控制连接已关闭"));
      socket.addEventListener("error", () => fail("Vidu 控制连接异常"));
    });
  }

  _bindRtcEvents(engine, generation, { onRemoteStream, onRemoteReady, onRemoteUnavailable, subscribeRenderer, onSubscriptionChanged, onConnectionChanged, onDiagnostic }) {
    const on = (name, cb) => {
      if (typeof engine.on === "function") {
        engine.on(name, (...args) => {
          if (generation === this.generation) cb(...args);
        });
      }
    };
    on("connectionStatusChange", onConnectionChanged);
    if (subscribeRenderer) {
      on("remoteUserOnLineNotify", subscribeRenderer);
      on("remoteTrackAvailableNotify", (userId, _audioTrack, videoTrack) => {
        if (String(userId) !== this.renderUid || !(Number(videoTrack) & CAMERA_TRACK)) return;
        onDiagnostic?.("renderer_camera");
        subscribeRenderer(userId);
      });
    }
    on("videoPublishStateChanged", (_oldState, newState) => {
      if (Number(newState) === 3) onDiagnostic?.("video_published");
    });
    on("rtcLocalVideoStats", (samples) => {
      if (Array.isArray(samples) && samples.some((sample) =>
        Number(sample?.track) === CAMERA_TRACK && sample?.stats?.bytesSent > 0)) {
        onDiagnostic?.("camera_sending");
      }
    });
    on("rtcRemoteVideoStats", (samples) => {
      if (Array.isArray(samples) && samples.some((sample) =>
        String(sample?.uid) === this.renderUid &&
        (sample?.stats?.bytesReceived > 0 || sample?.stats?.bytesReceivedPerSecond > 0))) {
        onDiagnostic?.("renderer_receiving");
      }
    });
    on("videoSubscribeStateChanged", (userId, oldState, newState) => {
      if (String(userId) !== this.renderUid) return;
      onSubscriptionChanged(Number(newState) === 3);
      if (Number(newState) !== 3) {
        if (Number(oldState) === 3) {
          ++this._remoteBinding;
          this._remoteVideoEl = null;
          onRemoteUnavailable?.();
        }
        return;
      }
      onDiagnostic?.("renderer_subscribed");
      const remoteEl = document.getElementById("vton-video-split") || document.getElementById("decart-output-video-split");
      if (!remoteEl) return;
      if (this._remoteVideoEl === remoteEl) return;
      this._remoteVideoEl = remoteEl;
      const binding = ++this._remoteBinding;
      const isCurrent = () => generation === this.generation && binding === this._remoteBinding;
      remoteEl.classList.remove("hidden");
      remoteEl.style.opacity = "0";
      remoteEl.style.display = "block";
      remoteEl.muted = true;
      remoteEl.style.transform = window.isCameraMirrored !== false ? "scaleX(-1)" : "scaleX(1)";
      Promise.resolve().then(() => {
        if (isCurrent()) return engine.setRemoteViewConfig?.(remoteEl, userId, CAMERA_TRACK);
      }).then(() => {
        if (!isCurrent()) return;
        const stream = remoteEl.srcObject;
        if (stream?.getVideoTracks?.()[0]?.readyState === "live") onRemoteStream?.(stream);
        onRemoteReady?.(remoteEl);
        remoteEl.play?.().catch(() => {});
      }).catch(() => {
        if (isCurrent()) this._setStatus("error");
      });
    });
    on("bye", () => {
      this._setStatus("error");
      this.stop().catch(() => {});
    });
    on("authInfoExpired", () => {
      this._setStatus("error");
      this.stop().catch(() => {});
    });
  }

  async setImage(garmentData, options = {}) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.controlReady) {
      throw new Error("Vidu 实时会话尚未就绪，无法热切换服装");
    }
    const generation = this.generation;
    this._setStatus("switching");
    try {
      const dataUri = await blobToJpegDataUri(garmentData, 1024);
      if (generation !== this.generation) throw new Error("换装已取消");
      this.socket.send(JSON.stringify({
        action: "switch_prompt",
        image_url: dataUri,
        editing_type: options.editingType || "virtual_tryon",
      }));
      this._setStatus("generating");
      return { ok: true, provider: this.id };
    } catch (err) {
      if (generation === this.generation) this._setStatus("connected");
      throw new Error(err?.message || "Vidu 热换装发送失败");
    }
  }

  async pause() {
    return this.stop();
  }

  async resume() {
    throw new Error("云端会话不会自动恢复，请重新确认后开始");
  }

  async stop() {
    if (this._stopPromise) return this._stopPromise;
    const task = async () => {
      ++this.generation;
      this._clearRendererRecheck();
      this.controlReady = false;
      clearInterval(this.presenceTimer);
      this.presenceTimer = null;
      this._setStatus("stopping");
      try {
        if (this.socket?.readyState === WebSocket.OPEN) {
          this.socket.send(JSON.stringify({ action: "hangup" }));
        }
        this.socket?.close();
      } catch { /* ignore */ }
      this.socket = null;

      // Send hangup immediately, then let in-flight SDK operations settle before releasing the device.
      if (this._rtcSetup) await this._rtcSetup.catch(() => {});
      const retainPreview = this._onBeforeCameraRelease;
      this._onBeforeCameraRelease = null;
      if (this._cameraHandedOver) {
        try { retainPreview?.(); } catch { /* Video cleanup must still continue. */ }
      }
      let localDisconnected = true;
      if (this.engine) {
        const engine = this.engine;
        for (const method of ["stopPreview", "leaveChannel", "destroy"]) {
          try {
            if (typeof engine[method] === "function") await engine[method]();
          } catch {
            localDisconnected = false;
          }
        }
        if (localDisconnected) this.engine = null;
      }
      if (this._remoteVideoEl) {
        this._remoteVideoEl.srcObject = null;
        this._remoteVideoEl = null;
      }
      if (localDisconnected) {
        const restore = this._cameraHandedOver && this._onAfterCameraRelease;
        this._cameraHandedOver = false;
        this._onAfterCameraRelease = null;
        // Reopening a local preview does not affect whether Vidu has disconnected.
        if (restore) {
          try { void Promise.resolve(restore()).catch(() => {}); } catch { /* ignore */ }
        }
      }
      this._setStatus("uncertain");
      return {
        ok: false,
        local_disconnected: localDisconnected,
        remote_confirmed: false,
        billing_status: "unknown",
        status: "uncertain",
      };
    };
    this._stopPromise = task();
    try { return await this._stopPromise; }
    finally { this._stopPromise = null; }
  }
}
