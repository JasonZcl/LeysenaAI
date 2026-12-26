import test from "node:test";
import assert from "node:assert/strict";
import { VoiceSession, parseVoiceEvent } from "../src/voice-session.ts";

function install(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  });
}

function fixture(t, pauseAt) {
  const reached = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const steps = [];
  const statuses = [];
  const live = [];
  const messages = [];
  const tracks = [];
  const peers = [];
  const audios = [];
  const timers = new Map();
  const page = { hidden: false };
  let timerId = 0;
  async function step(name, value) {
    steps.push(name);
    if (pauseAt === name) {
      pauseAt = undefined;
      reached.resolve();
      await resume.promise;
    }
    return value;
  }
  install(t, "document", page);
  install(t, "window", {
    setTimeout(callback, delay) {
      const id = ++timerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  });
  install(t, "navigator", {
    mediaDevices: {
      getUserMedia() {
        const track = {
          enabled: true,
          readyState: "live",
          stops: 0,
          stop() {
            this.stops++;
            this.readyState = "ended";
          },
        };
        tracks.push(track);
        return step("microphone", { getTracks: () => [track] });
      },
    },
  });
  install(t, "Audio", class {
    srcObject = null;
    pauses = 0;
    plays = 0;
    constructor() {
      audios.push(this);
    }
    pause() {
      this.pauses++;
    }
    async play() {
      this.plays++;
    }
  });
  install(t, "RTCPeerConnection", class {
    connectionState = "new";
    closes = 0;
    added = [];
    constructor() {
      peers.push(this);
    }
    addTrack(track) {
      this.added.push(track);
    }
    createDataChannel() {
      this.channel = {
        closes: 0,
        close() {
          this.closes++;
        },
      };
      return this.channel;
    }
    createOffer() {
      return step("offer", { type: "offer", sdp: "local-sdp" });
    }
    setLocalDescription(offer) {
      this.local = offer;
      return step("local");
    }
    setRemoteDescription(answer) {
      this.remote = answer;
      return step("remote");
    }
    close() {
      this.closes++;
      this.connectionState = "closed";
    }
  });
  const session = new VoiceSession();
  const options = {
    prepare: () => step("prepare", {
      answer: (sdp) => {
        assert.equal(sdp, "local-sdp");
        return step("answer", "remote-sdp");
      },
      message: (value) => messages.push(value),
    }),
    status: (value) => statuses.push(value),
    live: (value) => live.push(value),
  };
  return {
    session, options, page, steps, statuses, live, messages, tracks,
    peers, audios, timers, reached: reached.promise, resume,
    start: () => session.start(options),
  };
}

const stages = ["prepare", "microphone", "offer", "local", "answer", "remote"];

for (const [index, stage] of stages.entries()) {
  test(`stopping during ${stage} prevents later connection stages and releases resources`, async (t) => {
    const f = fixture(t, stage);
    const pending = f.start();
    await f.reached;
    assert.equal(f.session.active, true);
    assert.deepEqual(f.steps, stages.slice(0, index + 1));
    f.session.stop();
    f.session.stop();
    assert.equal(f.session.active, false);
    f.resume.resolve();
    await pending;
    assert.deepEqual(f.steps, stages.slice(0, index + 1));
    assert.deepEqual(f.live, [true, false]);
    assert.equal(f.statuses.at(-1), "通话已结束");
    assert.equal(f.timers.size, 0);
    for (const track of f.tracks) assert.equal(track.stops, 1);
    for (const peer of f.peers) {
      assert.equal(peer.closes, 1);
      if (peer.channel) assert.equal(peer.channel.closes, 1);
    }
    for (const audio of f.audios) {
      assert.equal(audio.pauses, 1);
      assert.equal(audio.srcObject, null);
    }
  });
}

test("disposing while preferences load never requests microphone access or updates unmounted UI", async (t) => {
  const f = fixture(t, "prepare");
  const pending = f.start();
  await f.reached;
  const before = [...f.statuses];
  f.session.dispose();
  f.resume.resolve();
  await pending;
  assert.deepEqual(f.steps, ["prepare"]);
  assert.deepEqual(f.statuses, before);
  assert.deepEqual(f.live, [true]);
  assert.equal(f.session.active, false);
  assert.equal(f.peers.length, 0);
  assert.equal(f.tracks.length, 0);
});

test("concurrent starts reserve a single call before the first asynchronous operation", async (t) => {
  const f = fixture(t, "prepare");
  const first = f.start();
  await f.start();
  await f.start();
  assert.deepEqual(f.steps, ["prepare"]);
  f.resume.resolve();
  await first;
  await f.start();
  assert.deepEqual(f.steps, stages);
  assert.equal(f.peers.length, 1);
  assert.equal(f.tracks.length, 1);
  assert.deepEqual(f.live, [true]);
  assert.deepEqual(f.peers[0].remote, { type: "answer", sdp: "remote-sdp" });
  f.session.stop();
});

test("hidden pages cannot begin calls or continue setup after preferences resolve", async (t) => {
  const f = fixture(t, "prepare");
  f.page.hidden = true;
  await f.start();
  assert.deepEqual(f.steps, []);
  assert.deepEqual(f.live, []);
  f.page.hidden = false;
  const pending = f.start();
  await f.reached;
  f.page.hidden = true;
  f.resume.resolve();
  await pending;
  assert.deepEqual(f.steps, ["prepare"]);
  assert.equal(f.tracks.length, 0);
  assert.equal(f.session.active, false);
  assert.deepEqual(f.live, [true, false]);
});

test("a late microphone permission result cannot interfere with a replacement call", async (t) => {
  const f = fixture(t, "microphone");
  const old = f.start();
  await f.reached;
  f.session.stop();
  await f.start();
  assert.equal(f.session.active, true);
  assert.equal(f.tracks.length, 2);
  f.resume.resolve();
  await old;
  assert.equal(f.tracks[0].stops, 1);
  assert.equal(f.tracks[1].stops, 0);
  assert.equal(f.peers[0].closes, 1);
  assert.equal(f.peers[1].closes, 0);
  assert.equal(f.session.active, true);
  assert.deepEqual(f.live, [true, false, true]);
  assert.equal(f.steps.filter((step) => step === "answer").length, 1);
  f.session.stop();
  assert.equal(f.tracks[1].stops, 1);
});

test("late callbacks and rejected requests from an old call cannot stop a new call", async (t) => {
  const f = fixture(t, "answer");
  const old = f.start();
  await f.reached;
  const peer = f.peers[0];
  const close = peer.channel.onclose;
  const message = peer.channel.onmessage;
  const track = peer.ontrack;
  const ended = f.tracks[0].onended;
  const timeout = [...f.timers.values()][0].callback;
  f.session.stop();
  await f.start();
  const before = [...f.statuses];
  close();
  message({ data: '{"type":"error"}' });
  track({ streams: [{}] });
  ended();
  timeout();
  f.resume.reject(new Error("old request failed"));
  await old;
  assert.equal(f.session.active, true);
  assert.deepEqual(f.statuses, before);
  assert.deepEqual(f.messages, []);
  assert.equal(f.audios[0].plays, 0);
  assert.equal(f.tracks[1].stops, 0);
  assert.equal(f.timers.size, 1);
  f.session.stop();
});

test("muting during setup and assistant speech independently control the microphone", async (t) => {
  const f = fixture(t, "microphone");
  const pending = f.start();
  await f.reached;
  f.session.setMuted(true);
  f.resume.resolve();
  await pending;
  const track = f.tracks[0];
  assert.equal(track.enabled, false);
  f.session.setTalking(true);
  f.session.setMuted(false);
  assert.equal(track.enabled, false);
  f.session.setTalking(false);
  assert.equal(track.enabled, true);
  f.session.setMuted(true);
  f.session.setTalking(true);
  f.session.setTalking(false);
  assert.equal(track.enabled, false);
  f.session.stop();
  await f.start();
  assert.equal(f.tracks[1].enabled, true);
  f.session.stop();
});

test("the microphone time limit includes connection setup and cancels pending negotiation", async (t) => {
  const f = fixture(t, "offer");
  const pending = f.start();
  await f.reached;
  assert.equal(f.timers.size, 1);
  const timer = [...f.timers.values()][0];
  assert.equal(timer.delay, 1_800_000);
  timer.callback();
  f.resume.resolve();
  await pending;
  assert.equal(f.session.active, false);
  assert.equal(f.timers.size, 0);
  assert.equal(f.tracks[0].stops, 1);
  assert.equal(f.steps.includes("answer"), false);
  assert.match(f.statuses.at(-1), /30 分钟/);
});

for (const reason of ["track", "channel-close", "channel-error", "disconnected", "failed", "closed"]) {
  test(`voice resources are released once on ${reason}`, async (t) => {
    const f = fixture(t);
    await f.start();
    const peer = f.peers[0];
    const channel = peer.channel;
    const track = f.tracks[0];
    peer.ontrack({ streams: [{ id: "remote" }] });
    assert.equal(f.audios[0].plays, 1);
    if (reason === "track") track.onended();
    else if (reason === "channel-close") channel.onclose();
    else if (reason === "channel-error") channel.onerror();
    else {
      peer.connectionState = reason;
      peer.onconnectionstatechange();
    }
    f.session.dispose();
    f.session.stop();
    assert.equal(f.session.active, false);
    assert.equal(track.stops, 1);
    assert.equal(track.onended, null);
    assert.equal(peer.closes, 1);
    assert.equal(peer.ontrack, null);
    assert.equal(peer.onconnectionstatechange, null);
    assert.equal(channel.closes, 1);
    assert.equal(channel.onopen, null);
    assert.equal(channel.onclose, null);
    assert.equal(channel.onerror, null);
    assert.equal(channel.onmessage, null);
    assert.equal(f.audios[0].pauses, 1);
    assert.equal(f.audios[0].srcObject, null);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.live, [true, false]);
  });
}

test("playback rejection stops the microphone and reports an audio output error", async (t) => {
  const f = fixture(t);
  await f.start();
  f.audios[0].play = () => Promise.reject(new Error("playback blocked"));
  f.peers[0].ontrack({ streams: [{}] });
  await Promise.resolve();
  assert.equal(f.session.active, false);
  assert.equal(f.tracks[0].stops, 1);
  assert.match(f.statuses.at(-1), /无法播放语音/);
});

test("failed preparation is reported locally and allows another attempt", async (t) => {
  const f = fixture(t);
  await f.session.start({
    ...f.options,
    prepare: async () => { throw new Error("语音设置不可用"); },
  });
  assert.equal(f.session.active, false);
  assert.equal(f.statuses.at(-1), "语音设置不可用");
  assert.equal(f.tracks.length, 0);
  assert.deepEqual(f.live, [true, false]);
  await f.start();
  assert.equal(f.session.active, true);
  f.session.stop();
});

test("permission and negotiation errors release every resource already acquired", async (t) => {
  for (const stage of ["microphone", "offer", "local", "answer", "remote"]) {
    await t.test(stage, async (subtest) => {
      const f = fixture(subtest, stage);
      const pending = f.start();
      await f.reached;
      f.resume.reject(new Error(`failed ${stage}`));
      await pending;
      assert.equal(f.session.active, false);
      assert.equal(f.statuses.at(-1), `failed ${stage}`);
      assert.equal(f.peers[0].closes, 1);
      assert.equal(f.audios[0].pauses, 1);
      assert.equal(f.timers.size, 0);
      if (stage !== "microphone") assert.equal(f.tracks[0].stops, 1);
      assert.deepEqual(f.live, [true, false]);
    });
  }
});

test("missing microphone support does not create a peer connection", async (t) => {
  const f = fixture(t);
  navigator.mediaDevices = undefined;
  await f.start();
  assert.equal(f.session.active, false);
  assert.equal(f.peers.length, 0);
  assert.match(f.statuses.at(-1), /麦克风/);
});

test("empty or invalid answers do not reach WebRTC", async (t) => {
  const f = fixture(t);
  for (const answer of [null, undefined, "", "   ", {}]) {
    await f.session.start({
      ...f.options,
      prepare: async () => ({ answer: async () => answer, message: () => {} }),
    });
    assert.equal(f.session.active, false);
    assert.equal(f.peers.at(-1).remote, undefined);
    assert.equal(f.tracks.at(-1).stops, 1);
    assert.equal(f.timers.size, 0);
    assert.match(f.statuses.at(-1), /有效的连接信息/);
  }
});

test("malformed events and invalid subtitles are ignored without interrupting valid messages", async (t) => {
  const invalid = [
    null, undefined, {}, 42, "", "{broken", "null", "[]", "true", "{}",
    '{"type":42}',
    '{"type":"response.output_audio_transcript.delta","delta":{}}',
    '{"type":"conversation.item.input_audio_transcription.completed","transcript":null}',
  ];
  for (const value of invalid) assert.equal(parseVoiceEvent(value), null);
  const f = fixture(t);
  await f.start();
  const channel = f.peers[0].channel;
  channel.onopen();
  assert.equal(f.statuses.at(-1), "等待说话");
  for (const data of invalid) channel.onmessage({ data });
  assert.deepEqual(f.messages, []);
  const valid = [
    { type: "response.output_audio_transcript.delta", delta: "你好" },
    { type: "conversation.item.input_audio_transcription.completed", transcript: "测试" },
    { type: "response.done", response: { status: "completed", usage: { input_tokens: 5, output_tokens: 7 } } },
    { type: "output_audio_buffer.cleared" },
  ];
  for (const value of valid) channel.onmessage({ data: JSON.stringify(value) });
  assert.deepEqual(f.messages, valid);
  assert.equal(f.session.active, true);
  f.page.hidden = true;
  channel.onmessage({ data: '{"type":"response.created"}' });
  assert.equal(f.session.active, false);
  assert.equal(f.tracks[0].stops, 1);
  assert.deepEqual(f.messages, valid);
});
