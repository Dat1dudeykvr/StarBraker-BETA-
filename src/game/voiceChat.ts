import * as THREE from 'three';
import { VoiceMicState } from './types';

export interface VoiceSignalPayload {
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

interface PeerEntry {
  peerId: string;
  pc: RTCPeerConnection;
  sender: RTCRtpSender | null;
  remoteStream: MediaStream | null;
  audioEl: HTMLAudioElement | null;
  sourceNode: MediaStreamAudioSourceNode | null;
  panner: PannerNode | null;
  analyser: AnalyserNode | null;
  gainNode: GainNode | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  connected: boolean;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();

export class VoiceChatManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private localStream: MediaStream | null = null;
  private localAnalyser: AnalyserNode | null = null;
  private localSource: MediaStreamAudioSourceNode | null = null;
  private localFreqBuf: Uint8Array<ArrayBuffer> | null = null;
  private remoteFreqBuf = new Uint8Array(new ArrayBuffer(64));

  private peers = new Map<string, PeerEntry>();
  private mutedPeers = new Set<string>();
  private selfId: string | null = null;
  private sendSignal: (targetId: string, signal: VoiceSignalPayload) => void;
  private onVoiceStateChange: (micEnabled: boolean, speaking: boolean, loudness: number) => void;

  public micState: VoiceMicState = 'off';
  public lastError: string | null = null;
  public localLoudness = 0;
  private speaking = false;
  private speakerMuted = false;
  private disposed = false;

  constructor(
    sendSignal: (targetId: string, signal: VoiceSignalPayload) => void,
    onVoiceStateChange: (micEnabled: boolean, speaking: boolean, loudness: number) => void,
  ) {
    this.sendSignal = sendSignal;
    this.onVoiceStateChange = onVoiceStateChange;
  }

  private ensureAudioContext() {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.speakerMuted ? 0 : 0.85;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public setSpeakerMuted(muted: boolean) {
    this.speakerMuted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.85, this.ctx.currentTime, 0.04);
    }
  }

  public setPeerMuted(peerId: string, muted: boolean) {
    if (muted) {
      this.mutedPeers.add(peerId);
    } else {
      this.mutedPeers.delete(peerId);
    }
    const entry = this.peers.get(peerId);
    if (entry?.gainNode && this.ctx) {
      entry.gainNode.gain.setTargetAtTime(muted ? 0 : 0.55, this.ctx.currentTime, 0.04);
    }
  }

  public isPeerMuted(peerId: string): boolean {
    return this.mutedPeers.has(peerId);
  }

  public setSelfId(selfId: string | null) {
    this.selfId = selfId;
  }

  public async enableMic(): Promise<boolean> {
    if (this.disposed || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.lastError = 'Microphone unavailable in this browser';
      this.micState = 'denied';
      this.onVoiceStateChange(false, false, 0);
      return false;
    }

    this.ensureAudioContext();

    if (this.localStream) {
      const tracks = this.localStream.getAudioTracks();
      tracks.forEach((t) => {
        t.enabled = true;
      });
      this.micState = 'active';
      this.lastError = null;
      this.onVoiceStateChange(true, this.speaking, this.localLoudness);
      return true;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      if (this.disposed) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }

      this.localStream = stream;
      this.micState = 'active';
      this.lastError = null;

      if (this.ctx) {
        this.localSource = this.ctx.createMediaStreamSource(stream);
        this.localAnalyser = this.ctx.createAnalyser();
        this.localAnalyser.fftSize = 128;
        this.localFreqBuf = new Uint8Array(new ArrayBuffer(this.localAnalyser.frequencyBinCount));
        this.localSource.connect(this.localAnalyser);
      }

      const audioTrack = stream.getAudioTracks()[0] ?? null;
      if (audioTrack) {
        for (const peer of this.peers.values()) {
          await this.attachLocalTrackToPeer(peer, audioTrack, stream);
        }
      }

      this.onVoiceStateChange(true, false, 0);
      return true;
    } catch {
      this.micState = 'denied';
      this.lastError = 'Mic permission blocked — allow microphone access to talk';
      this.onVoiceStateChange(false, false, 0);
      return false;
    }
  }

  public async toggleMic(): Promise<void> {
    if (this.micState === 'off' || this.micState === 'denied') {
      await this.enableMic();
      return;
    }
    if (this.micState === 'active') {
      this.setMicMuted(true);
    } else {
      this.setMicMuted(false);
    }
  }

  public setMicMuted(muted: boolean) {
    if (!this.localStream) {
      if (!muted) void this.enableMic();
      return;
    }
    this.localStream.getAudioTracks().forEach((t) => {
      t.enabled = !muted;
    });
    this.micState = muted ? 'muted' : 'active';
    if (muted) {
      this.localLoudness = 0;
      if (this.speaking) {
        this.speaking = false;
      }
    }
    this.onVoiceStateChange(!muted, this.speaking, this.localLoudness);
  }

  private async attachLocalTrackToPeer(
    peer: PeerEntry,
    track: MediaStreamTrack,
    stream: MediaStream,
  ) {
    try {
      if (peer.sender) {
        await peer.sender.replaceTrack(track);
      } else {
        peer.sender = peer.pc.addTrack(track, stream);
      }
    } catch {
      // Ignore transient negotiation errors
    }
  }

  public syncPeers(remoteIds: string[]) {
    if (this.disposed || !this.selfId) return;
    const active = new Set(remoteIds);

    for (const id of Array.from(this.peers.keys())) {
      if (!active.has(id)) {
        this.removePeer(id);
      }
    }

    for (const id of remoteIds) {
      if (id !== this.selfId && !this.peers.has(id)) {
        this.createPeer(id);
      }
    }
  }

  private isPolite(peerId: string): boolean {
    if (!this.selfId) return true;
    return this.selfId > peerId;
  }

  private createPeer(peerId: string): PeerEntry {
    const pc = new RTCPeerConnection(RTC_CONFIG);

    const entry: PeerEntry = {
      peerId,
      pc,
      sender: null,
      remoteStream: null,
      audioEl: null,
      sourceNode: null,
      panner: null,
      analyser: null,
      gainNode: null,
      makingOffer: false,
      ignoreOffer: false,
      connected: false,
    };

    const localTrack = this.localStream?.getAudioTracks()[0];
    if (localTrack && this.localStream) {
      entry.sender = pc.addTrack(localTrack, this.localStream);
    } else {
      const trans = pc.addTransceiver('audio', { direction: 'sendrecv' });
      entry.sender = trans.sender;
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignal(peerId, { candidate: event.candidate.toJSON() });
      }
    };

    pc.onconnectionstatechange = () => {
      entry.connected = pc.connectionState === 'connected';
    };

    pc.onnegotiationneeded = async () => {
      if (this.isPolite(peerId)) return;
      try {
        entry.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.sendSignal(peerId, { sdp: pc.localDescription });
        }
      } catch {
        // Ignore negotiation race
      } finally {
        entry.makingOffer = false;
      }
    };

    pc.ontrack = (event) => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      this.attachRemoteAudio(entry, stream);
    };

    this.peers.set(peerId, entry);

    if (!this.isPolite(peerId)) {
      void (async () => {
        try {
          entry.makingOffer = true;
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          if (pc.localDescription) {
            this.sendSignal(peerId, { sdp: pc.localDescription });
          }
        } catch {
          // Ignore offer error
        } finally {
          entry.makingOffer = false;
        }
      })();
    }

    return entry;
  }

  private attachRemoteAudio(entry: PeerEntry, stream: MediaStream) {
    this.ensureAudioContext();
    entry.remoteStream = stream;

    if (!entry.audioEl && typeof document !== 'undefined') {
      const el = document.createElement('audio');
      el.autoplay = true;
      el.muted = true;
      el.setAttribute('playsinline', 'true');
      el.srcObject = stream;
      void el.play().catch(() => undefined);
      entry.audioEl = el;
    } else if (entry.audioEl) {
      entry.audioEl.srcObject = stream;
    }

    if (!this.ctx || !this.masterGain) return;

    try {
      entry.sourceNode?.disconnect();
      entry.panner?.disconnect();
      entry.analyser?.disconnect();
      entry.gainNode?.disconnect();

      const source = this.ctx.createMediaStreamSource(stream);
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 128;

      const panner = this.ctx.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = 6.5;
      panner.maxDistance = 75.0;
      panner.rolloffFactor = 0.72;

      const gain = this.ctx.createGain();
      gain.gain.value = this.mutedPeers.has(entry.peerId) ? 0 : 0.55;

      source.connect(analyser);
      analyser.connect(panner);
      panner.connect(gain);
      gain.connect(this.masterGain);

      entry.sourceNode = source;
      entry.analyser = analyser;
      entry.panner = panner;
      entry.gainNode = gain;
    } catch {
      if (entry.audioEl) {
        entry.audioEl.muted = this.speakerMuted;
      }
    }
  }

  public async handleSignal(fromId: string, signal: VoiceSignalPayload) {
    if (this.disposed || !this.selfId || fromId === this.selfId) return;
    this.ensureAudioContext();

    let entry = this.peers.get(fromId);
    if (!entry) {
      entry = this.createPeer(fromId);
    }
    const pc = entry.pc;

    try {
      if (signal.sdp) {
        const desc = new RTCSessionDescription(signal.sdp);
        const offerCollision =
          desc.type === 'offer' && (entry.makingOffer || pc.signalingState !== 'stable');
        entry.ignoreOffer = !this.isPolite(fromId) && offerCollision;
        if (entry.ignoreOffer) return;

        await pc.setRemoteDescription(desc);
        if (desc.type === 'offer') {
          await pc.setLocalDescription();
          if (pc.localDescription) {
            this.sendSignal(fromId, { sdp: pc.localDescription });
          }
        }
      } else if (signal.candidate) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
        } catch {
          if (!entry.ignoreOffer) throw new Error('ICE candidate failed');
        }
      }
    } catch {
      // Ignore transient signaling error
    }
  }

  public updateSpatialAudio(
    listenerPos: THREE.Vector3,
    listenerQuat: THREE.Quaternion,
    getRemotePos: (peerId: string) => THREE.Vector3 | null,
  ): Map<string, boolean> {
    const speakingMap = new Map<string, boolean>();

    if (this.ctx && this.ctx.state === 'running') {
      const listener = this.ctx.listener;
      _fwd.set(0, 0, -1).applyQuaternion(listenerQuat).normalize();
      _up.set(0, 1, 0).applyQuaternion(listenerQuat).normalize();

      const t = this.ctx.currentTime;
      if (listener.positionX) {
        listener.positionX.setValueAtTime(listenerPos.x, t);
        listener.positionY.setValueAtTime(listenerPos.y, t);
        listener.positionZ.setValueAtTime(listenerPos.z, t);
        listener.forwardX.setValueAtTime(_fwd.x, t);
        listener.forwardY.setValueAtTime(_fwd.y, t);
        listener.forwardZ.setValueAtTime(_fwd.z, t);
        listener.upX.setValueAtTime(_up.x, t);
        listener.upY.setValueAtTime(_up.y, t);
        listener.upZ.setValueAtTime(_up.z, t);
      }
    }

    // Measure continuous local mic loudness + speaking state
    if (this.micState === 'active' && this.localAnalyser && this.localFreqBuf) {
      this.localAnalyser.getByteTimeDomainData(this.localFreqBuf);
      let sum = 0;
      for (let i = 0; i < this.localFreqBuf.length; i++) {
        const v = (this.localFreqBuf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / this.localFreqBuf.length);
      const instant = Math.min(1, rms * 6.5);
      this.localLoudness =
        instant > this.localLoudness
          ? this.localLoudness * 0.35 + instant * 0.65
          : this.localLoudness * 0.86 + instant * 0.14;

      const nowSpeaking = rms > 0.022;
      if (nowSpeaking !== this.speaking) {
        this.speaking = nowSpeaking;
        this.onVoiceStateChange(true, nowSpeaking, this.localLoudness);
      }
    } else {
      this.localLoudness *= 0.82;
      if (this.speaking) {
        this.speaking = false;
        this.onVoiceStateChange(this.micState === 'active', false, 0);
      }
    }

    for (const entry of this.peers.values()) {
      const pos = getRemotePos(entry.peerId);
      if (pos && entry.panner && this.ctx) {
        const t = this.ctx.currentTime;
        const dx = pos.x - listenerPos.x;
        const dy = pos.y + 0.45 - listenerPos.y;
        const dz = pos.z - listenerPos.z;
        const dist = Math.hypot(dx, dy, dz);
        const minSep = 1.8;
        let sx = pos.x;
        let sy = pos.y + 0.45;
        let sz = pos.z;
        if (dist > 0.001 && dist < minSep) {
          const s = minSep / dist;
          sx = listenerPos.x + dx * s;
          sy = listenerPos.y + dy * s;
          sz = listenerPos.z + dz * s;
        }
        entry.panner.positionX.setValueAtTime(sx, t);
        entry.panner.positionY.setValueAtTime(sy, t);
        entry.panner.positionZ.setValueAtTime(sz, t);
      }

      if (entry.analyser) {
        entry.analyser.getByteTimeDomainData(this.remoteFreqBuf);
        let sum = 0;
        for (let i = 0; i < this.remoteFreqBuf.length; i++) {
          const v = (this.remoteFreqBuf[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / this.remoteFreqBuf.length);
        speakingMap.set(entry.peerId, rms > 0.022);
      }
    }

    return speakingMap;
  }

  public getConnectedPeerCount(): number {
    let count = 0;
    for (const p of this.peers.values()) {
      if (p.connected || p.pc.connectionState === 'connecting') count++;
    }
    return count;
  }

  private removePeer(peerId: string) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    entry.sourceNode?.disconnect();
    entry.analyser?.disconnect();
    entry.panner?.disconnect();
    entry.gainNode?.disconnect();
    if (entry.audioEl) {
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    }
    entry.pc.close();
    this.peers.delete(peerId);
  }

  public clearPeers() {
    for (const id of Array.from(this.peers.keys())) {
      this.removePeer(id);
    }
  }

  public dispose() {
    this.disposed = true;
    this.clearPeers();
    this.localSource?.disconnect();
    this.localAnalyser?.disconnect();
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
