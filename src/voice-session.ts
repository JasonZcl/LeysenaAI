import { uiText } from "./language.ts";
export type VoiceConnection = {
  answer: (sdp: string) => Promise<string>;
  message: (event: VoiceEvent) => void;
};

export type VoiceEvent = {
  type: string;
  transcript?: string;
  delta?: string;
  response?: {
    status?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      input_token_details?: { cached_tokens?: number };
    };
  };
};

type VoiceOptions = {
  prepare: () => Promise<VoiceConnection>;
  status: (message: string) => void;
  live: (active: boolean) => void;
};

type Call = VoiceOptions & {
  pc?: RTCPeerConnection;
  audio?: HTMLAudioElement;
  stream?: MediaStream;
  events?: RTCDataChannel;
  timer?: number;
  muted: boolean;
  talking: boolean;
};

export function parseVoiceEvent(data: unknown): VoiceEvent | null {
  if (typeof data !== "string") return null;
  try {
    const value = JSON.parse(data);
    if (!value || typeof value !== "object" || typeof value.type !== "string")
      return null;
    if (
      value.type === "response.output_audio_transcript.delta" &&
      typeof value.delta !== "string"
    )
      return null;
    if (
      value.type === "conversation.item.input_audio_transcription.completed" &&
      typeof value.transcript !== "string"
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

export class VoiceSession {
  private current: Call | null = null;

  get active(): boolean {
    return this.current !== null;
  }

  private valid(call: Call): boolean {
    if (this.current !== call) return false;
    if (document.hidden) {
      this.stop();
      return false;
    }
    return true;
  }

  private sync(call: Call): void {
    for (const track of call.stream?.getTracks() ?? [])
      track.enabled = !(call.muted || call.talking);
  }

  setMuted(muted: boolean): void {
    const call = this.current;
    if (!call) return;
    call.muted = muted;
    this.sync(call);
  }

  setTalking(talking: boolean): void {
    const call = this.current;
    if (!call) return;
    call.talking = talking;
    this.sync(call);
  }

  private release(): Call | null {
    const call = this.current;
    // Invalidate the attempt before closing any resource. Late callbacks from
    // this attempt must never affect a subsequent call.
    this.current = null;
    if (!call) return null;
    if (call.timer !== undefined) window.clearTimeout(call.timer);
    if (call.events) {
      call.events.onopen = null;
      call.events.onclose = null;
      call.events.onerror = null;
      call.events.onmessage = null;
    }
    if (call.pc) {
      call.pc.ontrack = null;
      call.pc.onconnectionstatechange = null;
    }
    for (const track of call.stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    call.events?.close();
    call.pc?.close();
    if (call.audio) {
      call.audio.pause();
      call.audio.srcObject = null;
    }
    return call;
  }

  stop(message = uiText("通话已结束")): void {
    const call = this.release();
    if (!call) return;
    call.live(false);
    call.status(message);
  }

  dispose(): void {
    this.release();
  }

  async start(options: VoiceOptions): Promise<void> {
    if (this.current || document.hidden) return;
    // Reserve the call synchronously, before reading preferences or awaiting
    // permission, so both duplicate starts and early cancellation are safe.
    const call: Call = { ...options, muted: false, talking: false };
    this.current = call;
    call.live(true);
    call.status(uiText("正在读取语音设置…"));
    try {
      const connection = await call.prepare();
      if (!this.valid(call)) return;
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error(uiText("当前 WebView 不支持麦克风，请检查系统权限"));
      if (
        typeof RTCPeerConnection === "undefined" ||
        typeof Audio === "undefined"
      )
        throw Error(uiText("当前 WebView 不支持实时语音连接"));
      const pc = new RTCPeerConnection();
      call.pc = pc;
      const audio = new Audio();
      call.audio = audio;
      call.status(uiText("等待麦克风授权…"));
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (!this.valid(call)) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      call.stream = stream;
      const tracks = stream.getTracks();
      if (
        !tracks.length ||
        tracks.every((track) => track.readyState === "ended")
      )
        throw Error(uiText("麦克风不可用，请检查设备和系统权限"));
      // Include connection setup in the microphone time limit.
      call.timer = window.setTimeout(() => {
        if (this.current === call) this.stop(uiText("已达到 30 分钟通话时限"));
      }, 1_800_000);
      this.sync(call);
      call.status(uiText("正在连接…"));
      for (const track of tracks) {
        track.onended = () => {
          if (this.current === call) this.stop(uiText("麦克风已断开"));
        };
        pc.addTrack(track, stream);
      }
      pc.ontrack = (event) => {
        if (!this.valid(call)) return;
        try {
          audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
          void audio.play().catch(() => {
            if (this.current === call)
              this.stop(uiText("无法播放语音，请检查音频输出设备和播放权限"));
          });
        } catch {
          if (this.current === call)
            this.stop(uiText("无法播放语音，请检查音频输出设备和播放权限"));
        }
      };
      const events = pc.createDataChannel("oai-events");
      call.events = events;
      events.onopen = () => {
        if (this.valid(call)) call.status(uiText("等待说话"));
      };
      events.onclose = events.onerror = () => {
        if (this.current === call) this.stop(uiText("语音连接已断开"));
      };
      events.onmessage = (event) => {
        if (!this.valid(call)) return;
        const value = parseVoiceEvent(event.data);
        if (value) connection.message(value);
      };
      pc.onconnectionstatechange = () => {
        if (
          this.current === call &&
          ["disconnected", "failed", "closed"].includes(pc.connectionState)
        )
          this.stop(uiText("语音连接已断开"));
      };
      const offer = await pc.createOffer();
      if (!this.valid(call)) return;
      if (!offer.sdp) throw Error(uiText("未能创建语音连接请求"));
      await pc.setLocalDescription(offer);
      if (!this.valid(call)) return;
      const answer = await connection.answer(offer.sdp);
      if (!this.valid(call)) return;
      if (typeof answer !== "string" || !answer.trim())
        throw Error(uiText("语音服务没有返回有效的连接信息"));
      await pc.setRemoteDescription({ type: "answer", sdp: answer });
      this.valid(call);
    } catch (error) {
      if (this.current !== call) return;
      const message = error instanceof Error ? error.message : String(error);
      this.stop(message || uiText("语音连接失败，请重试"));
    }
  }
}
