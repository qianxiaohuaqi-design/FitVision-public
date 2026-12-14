/**
 * FitVision 2.0 - 统一虚拟换装引擎调度层 (Unified VTON Engine)
 * 职责:
 *  1. 屏蔽不同供应商 (Decart Lucy / Vidu Stream / 本地Mock) 的底层通信差异，暴露一致的标准契约。
 *  2. 状态机统一管理: idle -> connecting -> ready -> running (generating) -> switching -> paused -> error -> stopped。
 *  3. 彻底实现长连接热换装 (.setImage)，杜绝旧版每次换装重启 WebRTC 造成的卡顿崩溃。
 *  4. 本地时长/离场触发清理；远端停止与实际费用必须独立确认。
 */

import { ViduAdapter } from "./adapters/vidu_adapter.js";
import { MockAdapter } from "./adapters/mock_adapter.js";

const VIDU_CONNECT_TIMEOUT_MS = 120000;
const VIDU_FRAME_RECOVERY_MS = 12000;

function getBackendBase() {
  return (window.FITVISION_BACKEND_API || window.location.origin || "http://127.0.0.1:8080").replace(/\/$/, "");
}

async function postJson(path, payload = {}) {
  if (typeof window.FITVISION_REALTIME_TRANSPORT === "function") {
    return window.FITVISION_REALTIME_TRANSPORT(path, payload);
  }
  const response = await fetch(`${getBackendBase()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-FitVision-Client": "local-v1" },
    signal: AbortSignal.timeout(6000),
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data.detail || data;
    const msg = detail.message || detail.error || "本地请求失败";
    throw new Error(msg);
  }
  return data;
}

async function bounded(promise, ms, message = "操作超时，状态未确认") {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

class UnifiedVTONEngine {
  constructor() {
    this.adapters = {
      vidu_stream: new ViduAdapter(),
      mock_realtime: new MockAdapter(),
    };

    this.currentProviderId = "vidu_stream";
    this.activeAdapter = this.adapters[this.currentProviderId];
    this.status = "idle";
    this.connectionMessage = "";
    this._stopReason = "";
    this.localDisconnected = false;
    this.hasDecodedFrame = false;
    this._hasPresentedFrame = false;
    this.sessionInfo = null;
    this.inputStream = null;
    this.remoteStream = null;

    // 运行成本与安全控制
    this.maxRunDurationSec = 300; // 单次最大 5 分钟
    this.runTimer = null;
    this.startTime = null;
    this.personPresent = true;
    this.personAbsentCount = 0;

    this._connectPromise = null;
    this._stopPromise = null;
    this._generation = 0;
    this._frameTimer = null;
    this._detachRemoteObserver = null;
    this._bindPageLifecycle();
  }

  /**
   * 切换当前激活的换装服务商
   */
  async setProvider(providerId) {
    if (!this.adapters[providerId]) return false;
    if (this.currentProviderId === providerId) return true;
    if (!["idle", "stopped"].includes(this.status)) {
      const result = await this.stop();
      if (!result.ok) return false;
    }
    this.currentProviderId = providerId;
    this.activeAdapter = this.adapters[providerId];
    this.updateHUD("服务商已选择，尚未启动试衣", "info");
    return true;
  }

  get canStayInBackground() {
    return this.currentProviderId === "vidu_stream" && this._hasPresentedFrame &&
      ["generating", "switching"].includes(this.status);
  }

  /**
   * 更新界面 HUD 与状态提示
   */
  updateHUD(text, tone = "info") {
    const colors = {
      info: "rgba(88,28,135,0.75)",
      ready: "rgba(22,101,52,0.75)",
      generating: "rgba(22,101,52,0.85)",
      warn: "rgba(146,64,14,0.80)",
      error: "rgba(185,28,28,0.85)",
    };

    ["decart-runtime-status-split", "decart-runtime-status-full"].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      el.style.background = colors[tone] || colors.info;
      el.style.display = "block";
    });

    const statusPill = document.getElementById("vton-status-pill");
    if (statusPill) {
      statusPill.textContent = text;
    }
  }

  /**
   * 挂载远程 AI 处理后的视频流到画面
   */
  _remoteOutputs() {
    return [
      "decart-output-video-split",
      "decart-output-video-full",
      "vton-video-split",
      "vton-video-full"
    ]
      .map((id) => document.getElementById(id))
      .filter(Boolean);
  }

  _showRemoteOutput(visible) {
    for (const output of this._remoteOutputs()) output.style.opacity = visible ? "1" : "0";
    if (!visible) return;
    const placeholderSplit = document.getElementById("mirror-placeholder") || document.getElementById("tryon-placeholder");
    if (placeholderSplit) placeholderSplit.style.display = "none";
    const placeholderFull = document.getElementById("simulated-camera-full");
    if (placeholderFull) placeholderFull.style.display = "none";
  }

  _mountRemoteStream(stream) {
    this.remoteStream = stream;
    const outputs = this._remoteOutputs();
    outputs.forEach((output) => {
      if (output.srcObject !== stream || !this.hasDecodedFrame) output.style.opacity = "0";
      if (output.srcObject !== stream) output.srcObject = stream;
      output.classList.remove("hidden");
      output.style.display = "block";
      const transformValue = window.isCameraMirrored !== false ? "scaleX(-1)" : "scaleX(1)";
      output.style.transform = transformValue;
      output.play().catch(() => {});
    });

    return outputs[0] || null;
  }

  /**
   * 清理画面输出
   */
  _clearOutputs() {
    this.remoteStream = null;
    this._remoteOutputs().forEach((output) => {
        output.pause();
        output.srcObject = null;
        output.style.display = "none";
        output.style.opacity = "0";
        output.classList.add("hidden");
      });

    // 恢复占位层
    if (!window.globalWebcamStream) {
      const placeholderSplit = document.getElementById("mirror-placeholder") || document.getElementById("tryon-placeholder");
      if (placeholderSplit) placeholderSplit.style.display = "flex";
      const placeholderFull = document.getElementById("simulated-camera-full");
      if (placeholderFull) placeholderFull.style.display = "flex";
    }
  }

  _clearFrameDeadline() {
    clearTimeout(this._frameTimer);
    this._frameTimer = null;
  }

  _setFrameDeadline(ms, reason, onTimeout) {
    if (this._frameTimer !== null) return;
    this._frameTimer = setTimeout(() => {
      onTimeout?.();
      this.stop(reason);
    }, ms);
  }

  /**
   * 1. 建立长连接视频会话
   */
  async prepare() {
    try {
      return this.activeAdapter.prepare ? await bounded(this.activeAdapter.prepare(), 8000) : undefined;
    } catch {
      throw new Error("Vidu 实时视频组件加载失败，请检查网络连接");
    }
  }

  async connect(inputStream, options = {}) {
    if (this._connectPromise) return this._connectPromise;
    if (!["idle", "stopped"].includes(this.status)) {
      throw new Error("已有连接或停止状态未确认；请先处理当前会话");
    }
    if (options.consent !== true) throw new Error("本次传输与计费尚未确认");
    this.status = "connecting";
    this.localDisconnected = false;
    this.hasDecodedFrame = false;
    this._hasPresentedFrame = false;
    this._stopReason = "";
    const showConnectionMessage = (message) => {
      this.connectionMessage = message;
      this.updateHUD(message, "info");
    };
    showConnectionMessage("正在准备试衣连接");
    const generation = ++this._generation;
    const adapter = this.activeAdapter;
    const onDiagnostic = (stage) => {
      if (generation !== this._generation) return;
      try { options.onDiagnostic?.(stage); }
      catch { /* Diagnostic storage must not affect media or stopping. */ }
    };
    const ensureCurrent = () => {
      if (generation !== this._generation) throw new Error("连接操作已取消");
    };
    const task = async () => {
      this.inputStream = inputStream;
      let stage = "sdk";
      try {
        const sdk = options.preparedSdk ?? (adapter.prepare ? await this.prepare() : undefined);
        ensureCurrent();
        stage = "authorization";
        // Register before any upstream dial; failed setup is still observable locally.
        const sessionRes = await postJson("/api/realtime/session/start", {
          provider_id: this.currentProviderId, consent: true,
        });
        if (generation !== this._generation && this._stopPromise) await this._stopPromise;
        this.sessionInfo = sessionRes.session;
        ensureCurrent();
        const duration = sessionRes.max_session_duration ?? 300;
        if (!Number.isInteger(duration) || (duration !== 0 && (duration < 10 || duration > 300))) {
          throw new Error("本次会话时长范围无效");
        }
        this.maxRunDurationSec = duration;
        let tokenData = { client_token: "mock_token" };
        if (this.currentProviderId !== "mock_realtime") {
          stage = "credential";
          showConnectionMessage("正在创建 Vidu 试衣会话");
          tokenData = await postJson("/api/realtime/decart/client-token", {
            session_id: this.sessionInfo.id,
          });
          if (tokenData.success !== true) throw new Error("未取得安全短期凭证");
          if (tokenData.maxSessionDuration !== undefined && tokenData.maxSessionDuration !== duration) {
            throw new Error("凭证与本次时长许可不一致");
          }
          onDiagnostic("room_created");
        }
        ensureCurrent();
        stage = "video";
        if (this.currentProviderId === "vidu_stream") showConnectionMessage("正在等待 Vidu 渲染器启动");
        let timerStarted = false;
        const startRunTimer = () => {
          if (timerStarted) return;
          timerStarted = true;
          this._startSafetyTimer();
        };
        const isVidu = this.currentProviderId === "vidu_stream";
        if (!isVidu) startRunTimer();
        const connectTimeoutMs = VIDU_CONNECT_TIMEOUT_MS;
        let observedVideo = null;
        let observedStream = null;
        let observedTrack = null;
        const showCameraWhileWaiting = () => {
          if (generation !== this._generation || !this.hasDecodedFrame) return;
          this.hasDecodedFrame = false;
          this._showRemoteOutput(false);
          if (!document.hidden) this._setFrameDeadline(VIDU_FRAME_RECOVERY_MS, "试衣画面恢复超时");
          this.updateHUD("正在恢复试衣画面", "info");
        };
        const remoteUnavailable = () => {
          this._detachRemoteObserver?.();
          this._detachRemoteObserver = null;
          observedVideo = null;
          observedStream = null;
          observedTrack = null;
          showCameraWhileWaiting();
        };
        const observeVideoElement = (video) => {
          if (!video) return;
          const stream = video.srcObject;
          const track = stream?.getVideoTracks?.()[0];
          if (observedVideo === video && observedStream === stream && observedTrack === track) return;
          remoteUnavailable();
          observedVideo = video;
          observedStream = stream;
          observedTrack = track;
          let frameRequest = null;
          let detached = false;
          const showFrame = () => {
            if (detached || generation !== this._generation || this.hasDecodedFrame) return;
            if (!video.videoWidth || video.readyState < 2 || track?.muted || track?.readyState === "ended") return;
            this.hasDecodedFrame = true;
            const first = !this._hasPresentedFrame;
            this._hasPresentedFrame = true;
            this._clearFrameDeadline();
            this.status = "generating";
            this._showRemoteOutput(true);
            if (first) onDiagnostic("first_frame");
            this.updateHUD("Vidu 实时试衣进行中", "generating");
            if (first) postJson("/api/realtime/session/observe", {
              session_id: this.sessionInfo.id, status: "running",
            }).catch(() => {});
          };
          const waitForFrame = () => {
            if (detached || this.hasDecodedFrame || frameRequest !== null) return;
            if (!video.requestVideoFrameCallback) { showFrame(); return; }
            frameRequest = video.requestVideoFrameCallback(() => {
              frameRequest = null;
              showFrame();
              if (!track?.muted && track?.readyState !== "ended") waitForFrame();
            }) ?? null;
          };
          const onVideoEmpty = () => { showCameraWhileWaiting(); waitForFrame(); };
          const onSourceChange = () => observeVideoElement(video);
          const onDecodedData = () => {
            // Chrome can withhold compositor callbacks when the mirror is offscreen.
            showFrame();
            waitForFrame();
          };
          const readyEvents = ["loadeddata", "playing"];
          for (const event of readyEvents) video.addEventListener?.(event, onDecodedData);
          video.addEventListener?.("loadedmetadata", onSourceChange);
          video.addEventListener?.("emptied", onVideoEmpty);
          stream?.addEventListener?.("addtrack", onSourceChange);
          stream?.addEventListener?.("removetrack", onSourceChange);
          track?.addEventListener?.("mute", showCameraWhileWaiting);
          track?.addEventListener?.("ended", showCameraWhileWaiting);
          track?.addEventListener?.("unmute", waitForFrame);
          this._detachRemoteObserver = () => {
            detached = true;
            if (frameRequest !== null) video.cancelVideoFrameCallback?.(frameRequest);
            for (const event of readyEvents) video.removeEventListener?.(event, onDecodedData);
            video.removeEventListener?.("loadedmetadata", onSourceChange);
            video.removeEventListener?.("emptied", onVideoEmpty);
            stream?.removeEventListener?.("addtrack", onSourceChange);
            stream?.removeEventListener?.("removetrack", onSourceChange);
            track?.removeEventListener?.("mute", showCameraWhileWaiting);
            track?.removeEventListener?.("ended", showCameraWhileWaiting);
            track?.removeEventListener?.("unmute", waitForFrame);
          };
          waitForFrame();
        };
        const result = await bounded(adapter.connect({
          stream: inputStream, sdk, tokenData,
          onBeforeCameraPublish: options.onBeforeCameraPublish,
          onBeforeCameraRelease: options.onBeforeCameraRelease,
          onAfterCameraRelease: options.onAfterCameraRelease,
          onActionError: options.onActionError,
          onDiagnostic,
          onRemoteStream: (stream) => {
            if (generation !== this._generation) return;
            const track = stream?.getVideoTracks?.()[0];
            if (!track || track.readyState !== "live") return;
            const video = this._mountRemoteStream(stream);
            observeVideoElement(video);
          },
          onRemoteReady: (video) => {
            if (generation !== this._generation || !video) return;
            observeVideoElement(video);
          },
          onRemoteUnavailable: () => {
            if (generation === this._generation) remoteUnavailable();
          },
          onStatusChange: (status, {reason} = {}) => {
            if (generation !== this._generation) return;
            if (status === "on_live") {
              startRunTimer();
              showConnectionMessage("Vidu 已就绪，正在连接相机视频");
            }
            if (status === "server_stop") this.stop(reason);
            if (status === "error") {
              this.status = "error";
              this.updateHUD("远端连接异常，正在停止", "error");
              this.stop("远端连接异常");
            }
          },
        }), connectTimeoutMs, "等待 Vidu S2 实时连接超时");
        ensureCurrent();
        startRunTimer();
        stage = "frame";
        if (!this.hasDecodedFrame) {
          this.status = "awaiting_frame";
          this.updateHUD("连接已建立，等待视频；尚未确认试衣效果", "info");
          this._setFrameDeadline(isVidu ? 25000 : 10000, "等待首帧超时", () => onDiagnostic("first_frame_timeout"));
          postJson("/api/realtime/session/observe", {
            session_id: this.sessionInfo.id, status: "awaiting_frame",
          }).catch(() => {});
        }
        if (options.initialGarment) {
          stage = "garment";
          await this.setImage(options.initialGarment, options);
        }
        return { ...result, status: this.status };
      } catch (error) {
        const beforeDial = ["sdk", "authorization", "credential"].includes(stage);
        const cancelled = generation !== this._generation;
        const alreadyStoppedBeforeDial = beforeDial && this.status === "stopped" && !this.sessionInfo;
        const outcome = alreadyStoppedBeforeDial ? { billing_status: "not_started" } : await this.stop();
        if (beforeDial && error?.code && typeof error.message === "string") throw error;
        if (stage === "sdk" && !cancelled) throw new Error("Vidu 实时视频组件加载失败，请检查网络连接");
        if (outcome.billing_status === "not_started") throw new Error("试衣启动未完成，本次未连接云端");
        if (stage === "video" && typeof error?.message === "string" && error.message) throw error;
        throw new Error(stage === "garment" ? "服装参考图发送未完成" : "Vidu 实时视频连接未建立或已中断");
      }
    };
    this._connectPromise = task();
    try { return await this._connectPromise; }
    finally { this._connectPromise = null; }
  }

  /**
   * 2. 热换装（核心能力：不打断推流、不重建 WebRTC）
   */
  async setImage(garmentData, options = {}) {
    if (!this.activeAdapter || !["generating", "awaiting_frame", "connected"].includes(this.status)) {
      throw new Error("请先显式确认并开始试衣；选择服装不会自动连接云端");
    }

    const generation = this._generation;
    this.status = "switching";
    const garmentName = options.name || garmentData?.name || "单品";
    this.updateHUD(`正在更换: ${garmentName}...`, "info");

    try {
      const res = await this.activeAdapter.setImage(garmentData, options);
      if (generation !== this._generation) throw new Error("换装已取消");
      this.status = "generating";
      this.updateHUD(`换装指令已发送: ${garmentName}；效果以视频为准`, "generating");
      return res;
    } catch (err) {
      if (generation === this._generation) {
        await this.stop();
        this.updateHUD("换装指令失败，已申请停止；远端状态未确认", "warn");
      }
      throw new Error("换装指令未完成");
    }
  }

  /**
   * 3. 辅助：确保获取到摄像头流
   */
  async _ensureLocalCameraStream() {
    if (window.globalWebcamStream) return window.globalWebcamStream;
    if (typeof window.toggleWebcamFeed === "function") {
      try {
        await window.toggleWebcamFeed();
      } catch (e) {
        console.warn("toggleWebcamFeed failed:", e);
      }
    }
    if (window.globalWebcamStream) return window.globalWebcamStream;
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    } catch (err) {
      console.warn("[UnifiedVTON] 无法获取本地摄像头，将启用虚拟舞台/无摄像头模式:", err);
      return null;
    }
  }

  /**
   * 4. 离人自动保护 (Person Detection 集成)
   */
  onPersonPresenceChanged(present) {
    this.personPresent = present;
    if (!present) {
      this.personAbsentCount++;
      // 连续无人超过 8 次检测，自动急停/暂停以保护 API 额度
      if (this.personAbsentCount >= 8 && (this.status === "generating" || this.status === "connected" || this.status === "awaiting_frame")) {
        console.warn("[UnifiedVTON] 连续未检测到人体，正在申请停止");
        this.pause();
        this.updateHUD("镜头前无人，正在申请停止；费用状态未确认", "warn");
      }
    } else {
      if (this.currentProviderId === "mock_realtime" && this.personAbsentCount >= 8 && this.status === "paused") {
        this.resume();
        this.updateHUD("检测到人体，实时换装已恢复", "ready");
      }
      this.personAbsentCount = 0;
    }
  }

  /**
   * 5. 运营安全定时器
   */
  _startSafetyTimer() {
    this._clearSafetyTimer();
    this.startTime = Date.now();
    if (this.maxRunDurationSec === 0) return;
    this.runTimer = setTimeout(() => {
      console.warn("[UnifiedVTON] 已达本地时长上限，正在申请停止");
      this.stop();
      this.updateHUD("已达时长上限，正在申请停止；费用状态未确认", "warn");
    }, this.maxRunDurationSec * 1000);
  }

  _clearSafetyTimer() {
    if (this.runTimer) {
      clearTimeout(this.runTimer);
      this.runTimer = null;
    }
  }

  async pause() {
    if (this.currentProviderId !== "mock_realtime") {
      return this.stop(); // A cosmetic pause is not a billing safeguard.
    }
    await this.activeAdapter.pause();
    this.status = "paused";
    return { ok: true };
  }

  async resume() {
    if (this.currentProviderId !== "mock_realtime") {
      throw new Error("云端不会自动恢复；再次开始需明确确认");
    }
    await this.activeAdapter.resume();
    this.status = "generating";
  }

  /**
   * 6. 停止并释放资源
   */
  async acceptRecoveredSession(session) {
    if (this._stopPromise) await this._stopPromise;
    if (this.status !== "uncertain" || !this.localDisconnected || this.sessionInfo?.id !== session.id) return false;
    const noDial = session.status === "not_started";
    const confirmed = session.status === "stopped" && session.remote_confirmed === true;
    const elapsed = session.status === "stopped" && session.recovery_reason === "provider_duration_elapsed";
    if (!noDial && !confirmed && !elapsed) return false;
    this.status = "stopped";
    this.sessionInfo = null;
    const summary = noDial ? "本次未连接云端" : confirmed ? "服务商已核实无活动连接；账单未核实" : "服务端会话时限已过；账单未核实";
    this.updateHUD(this._stopReason ? this._stopReason + "。" + summary : summary, "info");
    return true;
  }

  async stop(reason) {
    if (this._stopPromise) return this._stopPromise;
    this._stopReason = reason || this._stopReason;
    const task = async () => {
      const beforeAuthorization = this.status === "connecting" && !this.sessionInfo;
      ++this._generation;
      this.status = "stopping";
      this.hasDecodedFrame = false;
      this._hasPresentedFrame = false;
      this._detachRemoteObserver?.();
      this._detachRemoteObserver = null;
      this._clearSafetyTimer();
      this._clearFrameDeadline();
      this.updateHUD((reason ? reason + "。": "") + "正在释放本地连接；远端停止尚未确认", "info");
      this._showRemoteOutput(false);
      let localDisconnected = false;
      let session = null;
      try {
        const result = await bounded(this.activeAdapter.stop(), 5000);
        localDisconnected = result?.local_disconnected === true ||
          (this.currentProviderId === "mock_realtime" && result?.ok === true);
      } catch { /* Keep the adapter and session available for an explicit retry. */ }
      this.localDisconnected = localDisconnected;
      this._clearOutputs();
      const sessionId = this.sessionInfo?.id;
      if (sessionId) {
        try {
          const result = await postJson("/api/realtime/session/stop", {
            session_id: sessionId, local_disconnected: localDisconnected,
          });
          if (result.session?.id === sessionId) {
            session = result.session;
            this.sessionInfo = session;
          }
        } catch { /* A missing response cannot confirm cloud state. */ }
      }
      const noDial = (beforeAuthorization && !this.sessionInfo) || session?.status === "not_started";
      const remoteConfirmed = session?.status === "stopped" && session?.remote_confirmed === true;
      const durationElapsed = session?.status === "stopped" && session?.recovery_reason === "provider_duration_elapsed";
      const stopped = localDisconnected && (noDial || remoteConfirmed || durationElapsed || (this.currentProviderId === "mock_realtime" &&
        (!this.sessionInfo || session?.status === "stopped")));
      this.status = stopped ? "stopped" : "uncertain";
      if (stopped) this.sessionInfo = null;
      const statusMessage = stopped ? (noDial ? "本次未连接云端，启动已取消" : remoteConfirmed ? "服务商已核实无活动连接；账单未核实" : durationElapsed ? "服务端会话时限已过；账单未核实" : "本地模拟已停止") :
        (localDisconnected ? "本地视频传输已停止；远端状态和账单待核实" : "连接尚未完成断开，可重试停止");
      this.updateHUD((reason ? reason + "。": "") + statusMessage, "warn");
      return { ok: stopped, status: this.status, local_disconnected: localDisconnected,
        remote_confirmed: remoteConfirmed, billing_status: noDial ? "not_started" : this.currentProviderId === "mock_realtime" ? "not_applicable" : "unknown" };
    };
    this._stopPromise = task();
    try { return await this._stopPromise; }
    finally { this._stopPromise = null; }
  }

  /**
   * 7. 页面离开时全局急停
   */
  _bindPageLifecycle() {
    const cleanup = () => {
      if (["idle", "stopped"].includes(this.status)) return;
      const sid = this.sessionInfo?.id;
      this.stop();
      if (sid) {
        if (typeof window.FITVISION_REALTIME_EXIT === "function") {
          window.FITVISION_REALTIME_EXIT(sid);
          return;
        }
        fetch(`${getBackendBase()}/api/realtime/session/stop-all`, {
          method: "POST", keepalive: true,
          headers: { "Content-Type": "application/json", "X-FitVision-Client": "local-v1" },
          body: JSON.stringify({ session_ids: [sid] }),
        }).catch(() => {});
      }
    };
    window.addEventListener("pagehide", cleanup);
    document.addEventListener("visibilitychange", () => {
      if (this.canStayInBackground) {
        this.activeAdapter.setPageVisible(!document.hidden);
        if (document.hidden) this._clearFrameDeadline();
        else if (!this.hasDecodedFrame) this._setFrameDeadline(VIDU_FRAME_RECOVERY_MS, "试衣画面恢复超时");
      } else if (document.hidden) cleanup();
    });
  }

}

// 导出全局单例
window.FitVisionVTON = new UnifiedVTONEngine();
console.log("⚡ FitVision 2.0 Unified VTON Engine Loaded successfully.");
