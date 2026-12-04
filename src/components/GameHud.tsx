import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Glasses,
  Mic,
  MicOff,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { GORILLA_COLORS, HudSnapshot, LocomotionStyle } from '../game/types';

interface GameHudProps {
  hud: HudSnapshot;
  selectedColorHex: number;
  muted: boolean;
  contextLost: boolean;
  onSelectLocomotionStyle: (style: LocomotionStyle) => void;
  onSelectColor: (hex: number) => void;
  onToggleMute: () => void;
  onToggleMic: () => void;
  onEnterVr: () => void;
  onJoinRoom: (roomId: string) => void;
  onChangeVrUsername: (name: string) => void;
}

export const GameHud: React.FC<GameHudProps> = ({
  hud,
  selectedColorHex,
  muted,
  contextLost,
  onSelectLocomotionStyle,
  onSelectColor,
  onToggleMute,
  onToggleMic,
  onEnterVr,
  onJoinRoom,
  onChangeVrUsername,
}) => {
  const [roomInput, setRoomInput] = useState(hud.roomId);
  const [vrNameInput, setVrNameInput] = useState(hud.vrUsername);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    setRoomInput(hud.roomId);
  }, [hud.roomId]);

  useEffect(() => {
    setVrNameInput(hud.vrUsername);
  }, [hud.vrUsername]);

  const handleCopyInvite = async () => {
    if (typeof window === 'undefined' || !navigator.clipboard) return;
    try {
      const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(hud.roomId)}`;
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const formatTime = (sec: number) => {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const rem = Math.floor(s % 60);
    return `${m}:${rem.toString().padStart(2, '0')}`;
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between">
      {/* Top Bar: Minimal Tabular Telemetry */}
      <div className="flex items-start justify-between px-5 pt-4">
        <div className="pointer-events-auto rounded-xl border border-white/10 bg-[#0e1511]/90 px-4 py-2.5 shadow-lg">
          <div className="flex items-baseline gap-3">
            <h1 className="font-display text-lg font-bold tracking-tight text-stone-100 whitespace-nowrap">
              StarBraker
            </h1>
            <span className="text-xs text-amber-300 whitespace-nowrap">
              VR Only · Infection
            </span>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-stone-300 font-mono-tabular">
            <span>VR User: {hud.vrUsername}</span>
            <span aria-hidden="true" className="text-stone-600">·</span>
            <span>
              Survivors {hud.survivorsCount}/{hud.totalGorillas}
            </span>
            <span aria-hidden="true" className="text-stone-600">·</span>
            <span>{formatTime(hud.roundTimeLeft)}</span>
            <span aria-hidden="true" className="text-stone-600">·</span>
            <span className={hud.mpConnected ? 'text-emerald-400' : 'text-stone-400'}>
              Room {hud.roomId} ({1 + hud.mpRemoteCount} Online)
            </span>
          </div>
        </div>

        {hud.lastEventText && (
          <div className="rounded-lg border border-amber-400/30 bg-[#0e1511]/92 px-4 py-2 text-xs font-medium text-amber-200 shadow-lg">
            {hud.lastEventText}
          </div>
        )}

        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleMic}
            title={
              hud.voiceMicState === 'active'
                ? 'Mute Microphone'
                : 'Enable Voice Chat Mic'
            }
            aria-label={
              hud.voiceMicState === 'active'
                ? 'Mute Microphone'
                : 'Enable Voice Chat Mic'
            }
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
              hud.voiceMicState === 'active'
                ? 'border-emerald-400/50 bg-emerald-950/80 text-emerald-200 hover:bg-emerald-900/80'
                : 'border-white/12 bg-[#0e1511]/90 text-stone-200 hover:bg-white/10'
            }`}
          >
            {hud.voiceMicState === 'active' ? (
              <Mic className="h-4 w-4 text-emerald-300" />
            ) : (
              <MicOff className="h-4 w-4 text-stone-400" />
            )}
            <span className="whitespace-nowrap">
              {hud.voiceMicState === 'active'
                ? 'Mic Live'
                : hud.voiceMicState === 'muted'
                  ? 'Mic Muted'
                  : hud.voiceMicState === 'denied'
                    ? 'Mic Blocked'
                    : 'Mic Off'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleMute}
            title={muted ? 'Unmute Audio' : 'Mute Audio'}
            aria-label={muted ? 'Unmute Audio' : 'Mute Audio'}
            className="inline-flex items-center justify-center rounded-lg border border-white/12 bg-[#0e1511]/90 p-2 text-stone-200 hover:bg-white/10 cursor-pointer"
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* WebGL Context Lost Fallback */}
      {contextLost && (
        <div className="pointer-events-auto mx-auto my-auto rounded-xl border border-white/15 bg-[#0e1511]/95 px-6 py-5 text-center shadow-2xl">
          <p className="font-display text-base font-semibold text-stone-100">
            Graphics Context Interrupted
          </p>
          <p className="mt-1 text-xs text-stone-400">
            Waiting for WebGL to restore the Sakura Start Hub.
          </p>
        </div>
      )}

      {/* VR-Only Login & Launch Card when outside headset */}
      {!contextLost && !hud.isVrActive && (
        <div className="pointer-events-auto mx-auto my-auto w-full max-w-[460px] px-4">
          <div className="rounded-2xl border border-white/15 bg-[#0e1511]/94 p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3.5">
              <div>
                <h2 className="font-display text-xl font-bold text-stone-100">
                  StarBraker VR
                </h2>
                <p className="mt-0.5 text-xs text-stone-300">
                  VR Headset Required · Arm Power 1.00x · Infection Mode
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyInvite()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-white/10 cursor-pointer shrink-0"
              >
                {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedLink ? 'Copied' : 'Invite'}</span>
              </button>
            </div>

            {/* VR Username & Room Setup */}
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-stone-400">
                  VR Username
                </label>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onChangeVrUsername(vrNameInput);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    maxLength={14}
                    value={vrNameInput}
                    onChange={(e) => {
                      setVrNameInput(e.target.value);
                      onChangeVrUsername(e.target.value);
                    }}
                    placeholder="Enter VR Username"
                    aria-label="VR Username"
                    className="w-full rounded-lg border border-white/15 bg-black/45 px-3 py-2 text-xs text-stone-100 focus:border-amber-400 focus:outline-none"
                  />
                </form>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-stone-400">
                  Multiplayer Room Code
                </label>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onJoinRoom(roomInput);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    maxLength={10}
                    value={roomInput}
                    onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                    placeholder="SAKURA"
                    aria-label="Room code"
                    className="w-full rounded-lg border border-white/15 bg-black/45 px-3 py-2 font-mono-tabular text-xs uppercase text-stone-100 focus:border-emerald-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-2 text-xs font-semibold text-stone-100 hover:bg-white/20 cursor-pointer shrink-0"
                  >
                    <Users className="h-3.5 w-3.5" />
                    <span>Join</span>
                  </button>
                </form>
              </div>

              {/* Star Color & Locomotion */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-1.5" role="group" aria-label="Star fur color">
                  {GORILLA_COLORS.map((c) => {
                    const active = selectedColorHex === c.hex;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => onSelectColor(c.hex)}
                        title={c.name}
                        aria-label={c.name}
                        className={`h-6 w-6 rounded-md border transition-transform cursor-pointer ${
                          active
                            ? 'scale-110 border-amber-400 ring-2 ring-amber-400/50'
                            : 'border-white/20 hover:scale-105'
                        }`}
                        style={{ backgroundColor: c.css }}
                      />
                    );
                  })}
                </div>

                <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1" role="group" aria-label="VR Locomotion style">
                  {(
                    [
                      { id: 'gorilla_pure', label: 'Arm-Push' },
                      { id: 'hybrid_stick', label: 'Hybrid Stick' },
                    ] as { id: LocomotionStyle; label: string }[]
                  ).map((loc) => (
                    <button
                      key={loc.id}
                      type="button"
                      onClick={() => onSelectLocomotionStyle(loc.id)}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        hud.locomotionStyle === loc.id
                          ? 'bg-emerald-500 text-stone-950 font-semibold'
                          : 'text-stone-300 hover:text-white'
                      }`}
                    >
                      {loc.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Spatial Voice Chat Control */}
              <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2.5">
                <div className="text-xs text-stone-300">
                  <span className="font-medium text-stone-100">3D Voice Chat</span>
                  <span className="text-stone-400"> · Hear nearby Stars</span>
                </div>
                <button
                  type="button"
                  onClick={onToggleMic}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                    hud.voiceMicState === 'active'
                      ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                      : 'border-white/15 bg-white/8 text-stone-200 hover:bg-white/15'
                  }`}
                >
                  {hud.voiceMicState === 'active' ? (
                    <Mic className="h-3.5 w-3.5 text-emerald-300" />
                  ) : (
                    <MicOff className="h-3.5 w-3.5 text-stone-400" />
                  )}
                  <span>
                    {hud.voiceMicState === 'active'
                      ? 'Mic On'
                      : hud.voiceMicState === 'muted'
                        ? 'Unmute Mic'
                        : 'Turn On Mic'}
                  </span>
                </button>
              </div>
              {hud.voiceError && (
                <p className="text-[11px] text-amber-300">{hud.voiceError}</p>
              )}

              {/* Roster inside Room */}
              {hud.mpRoster.length > 0 && (
                <div className="flex flex-wrap gap-2 border-t border-white/10 pt-2.5 text-[11px]">
                  {hud.mpRoster.map((p) => (
                    <span
                      key={p.id}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${
                        p.speaking
                          ? 'border-emerald-400/70 bg-emerald-950/60 text-emerald-200'
                          : p.isLava
                            ? 'border-orange-400/50 bg-orange-950/60 text-orange-200'
                            : 'border-white/15 bg-white/5 text-stone-200'
                      }`}
                    >
                      {p.micEnabled ? (
                        <Mic className="h-3 w-3 text-emerald-300" />
                      ) : (
                        <MicOff className="h-3 w-3 text-stone-500" />
                      )}
                      <span>
                        {p.name}
                        {p.isSelf ? ' (You)' : ''}
                        {p.isLava ? ' · LAVA' : ''}
                      </span>
                    </span>
                  ))}
                </div>
              )}

              {/* Primary Enter VR Action */}
              <button
                type="button"
                onClick={onEnterVr}
                disabled={!hud.vrSupported}
                className={`mt-2 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-colors ${
                  hud.vrSupported
                    ? 'bg-emerald-500 text-stone-950 hover:bg-emerald-400 cursor-pointer shadow-lg'
                    : 'border border-white/12 bg-white/5 text-stone-400 cursor-not-allowed'
                }`}
              >
                <Glasses className="h-4 w-4" />
                <span>
                  {hud.vrSupported
                    ? 'Enter VR (Start Hub)'
                    : 'Open in Meta Quest Browser to Play VR'}
                </span>
              </button>

              <p className="text-center text-[11px] text-stone-400">
                In VR: Press Left Controller Menu (Y / Stick) to toggle Mic or switch rooms · Right Trigger selects
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="pb-4 text-center text-[11px] text-stone-400">
        {hud.isVrActive && (
          <span className="rounded-lg border border-white/10 bg-[#0e1511]/88 px-3 py-1.5 text-stone-200">
            VR Active · Left Controller Y / Stick = Game Menu · Right Stick = Turn · Speed {hud.speed.toFixed(1)} m/s · Alt {hud.altitude.toFixed(1)} m
          </span>
        )}
      </div>
    </div>
  );
};
