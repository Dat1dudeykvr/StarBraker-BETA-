import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Check,
  Copy,
  Download,
  Flag,
  Flame,
  Ghost,
  Glasses,
  Image as ImageIcon,
  Lock,
  Mic,
  MicOff,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { GameMode, hexToRgb10, HudSnapshot } from '../game/types';

interface GameHudProps {
  hud: HudSnapshot;
  selectedColorHex: number;
  muted: boolean;
  contextLost: boolean;
  onSelectMode: (mode: GameMode) => void;
  onSelectColor: (hex: number) => void;
  onSetRgb10: (r: number, g: number, b: number) => void;
  onToggleMute: () => void;
  onToggleMic: () => void;
  onEnterVr: () => void;
  onJoinRoom: (roomId: string) => void;
  onChangeVrUsername: (name: string) => void;
  onLockVrUsername: (name: string) => void;
  onUnlockVrUsername: (passcode: string) => Promise<{ ok: boolean; error?: string }>;
  onToggleShirt: () => void;
  onToggleBetaBadge: () => void;
  onToggleAdminBadge: () => void;
  onTogglePeerMute: (peerId: string) => void;
  onReportPlayer: (targetId: string, targetName: string) => void;
  onAdminActionPlayer: (targetId: string, targetName: string, action: 'kick' | 'ban') => void;
  onToggleVrMenu?: () => void;
  onSubmitAdminPasscode: (passcode: string, isClaim: boolean) => Promise<{ ok: boolean; error?: string }>;
  onSubmitBetaCode: (code: string, isClaim: boolean) => Promise<{ ok: boolean; error?: string }>;
}

export const GameHud: React.FC<GameHudProps> = ({
  hud,
  selectedColorHex,
  muted,
  contextLost,
  onSelectMode,
  onSetRgb10,
  onToggleMute,
  onToggleMic,
  onToggleVrMenu,
  onEnterVr,
  onJoinRoom,
  onChangeVrUsername,
  onLockVrUsername,
  onUnlockVrUsername,
  onToggleShirt,
  onToggleBetaBadge,
  onToggleAdminBadge,
  onTogglePeerMute,
  onReportPlayer,
  onAdminActionPlayer,
  onSubmitAdminPasscode,
  onSubmitBetaCode,
}) => {
  const [roomInput, setRoomInput] = useState(hud.roomId);
  const [vrNameInput, setVrNameInput] = useState(hud.vrUsername);
  const [copiedLink, setCopiedLink] = useState(false);
  const [showStorePics, setShowStorePics] = useState(false);
  const [showAdminDrawer, setShowAdminDrawer] = useState(false);
  const [adminCode, setAdminCode] = useState('');
  const [adminError, setAdminError] = useState<string | null>(null);
  const [adminBusy, setAdminBusy] = useState(false);
  const [showBetaDrawer, setShowBetaDrawer] = useState(false);
  const [betaCode, setBetaCode] = useState('');
  const [betaError, setBetaError] = useState<string | null>(null);
  const [betaBusy, setBetaBusy] = useState(false);
  const [showNameUnlock, setShowNameUnlock] = useState(false);
  const [nameUnlockCode, setNameUnlockCode] = useState('');
  const [nameUnlockError, setNameUnlockError] = useState<string | null>(null);
  const [nameUnlockBusy, setNameUnlockBusy] = useState(false);

  const rgb10 = useMemo(() => hexToRgb10(selectedColorHex), [selectedColorHex]);
  const colorCss = useMemo(
    () => `#${(selectedColorHex & 0xffffff).toString(16).padStart(6, '0')}`,
    [selectedColorHex],
  );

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

  const handleAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminCode.trim()) return;
    setAdminBusy(true);
    setAdminError(null);
    const result = await onSubmitAdminPasscode(adminCode, !hud.adminClaimed);
    setAdminBusy(false);
    if (!result.ok) {
      setAdminError(result.error || 'Could not unlock Admin');
    } else {
      setAdminCode('');
      setShowAdminDrawer(false);
    }
  };

  const handleBetaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!betaCode.trim()) return;
    setBetaBusy(true);
    setBetaError(null);
    const result = await onSubmitBetaCode(betaCode, !hud.betaClaimed);
    setBetaBusy(false);
    if (!result.ok) {
      setBetaError(result.error || 'Could not unlock BETA TESTER badge');
    } else {
      setBetaCode('');
      setShowBetaDrawer(false);
    }
  };

  const handleNameUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameUnlockCode.trim()) return;
    setNameUnlockBusy(true);
    setNameUnlockError(null);
    const result = await onUnlockVrUsername(nameUnlockCode);
    setNameUnlockBusy(false);
    if (!result.ok) {
      setNameUnlockError(result.error || 'Invalid passcode');
    } else {
      setNameUnlockCode('');
      setShowNameUnlock(false);
    }
  };

  const formatTime = (sec: number) => {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const rem = Math.floor(s % 60);
    return `${m}:${rem.toString().padStart(2, '0')}`;
  };

  const modeTitle =
    hud.mode === 'shadow_hunt'
      ? 'VR · Shadow Hunt'
      : hud.mode === 'comp_tag'
        ? 'VR · Comp Tag'
        : 'VR · Tag';

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between">
      {/* Top Bar */}
      <div className="flex items-start justify-between px-5 pt-4">
        <div className="pointer-events-auto rounded-xl border border-white/10 bg-[#0e1511]/90 px-4 py-2.5 shadow-lg">
          <div className="flex items-baseline gap-3">
            <h1 className="font-display text-lg font-bold tracking-tight text-stone-100 whitespace-nowrap">
              StarBraker
            </h1>
            <span
              className={`text-xs whitespace-nowrap font-semibold ${
                hud.mode === 'shadow_hunt'
                  ? 'text-red-400'
                  : hud.mode === 'comp_tag'
                    ? 'text-orange-300'
                    : 'text-amber-300'
              }`}
            >
              {modeTitle}
            </span>
            {hud.badge === 'admin' && (
              <span className="border border-white bg-black px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold text-white">
                AdMiN
              </span>
            )}
            {hud.betaBadge && (
              <span className="border border-white bg-red-600 px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold text-white">
                BETA TESTER
              </span>
            )}
            {hud.shirt === 'beta_tester' && (
              <span className="border border-white/60 bg-red-700/80 px-1.5 py-0.5 text-[10px] font-bold text-white">
                BETA SHIRT
              </span>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-stone-300 font-mono-tabular">
            <span>
              VR User: {hud.vrUsername}
              {hud.vrUsernameLocked ? ' (Locked)' : ''}
            </span>
            <span aria-hidden="true" className="text-stone-600">·</span>
            <span>
              {hud.mode === 'shadow_hunt' && hud.shadowHuntWaiting
                ? `Need 2+ Players (${1 + hud.mpRemoteCount}/2)`
                : `${hud.survivorsCount}/${hud.totalGorillas} Left`}
            </span>
            <span aria-hidden="true" className="text-stone-600">·</span>
            <span>{formatTime(hud.roundTimeLeft)}</span>
            <span aria-hidden="true" className="text-stone-600">·</span>
            <span className={hud.mpConnected ? 'text-emerald-400' : 'text-stone-400'}>
              Stars Online: {1 + hud.mpRemoteCount}/10 ({hud.roomId})
            </span>
            <span aria-hidden="true" className="text-stone-600">·</span>
            <span className="text-amber-300">
              Total On Game: {hud.totalOnlinePlayers}
            </span>
          </div>
        </div>

        {(hud.lastEventText || (hud.roundStatus === 'survivors_win' && hud.roundWinners.length > 0)) && (
          <div className="rounded-lg border border-amber-400/30 bg-[#0e1511]/92 px-4 py-2 text-xs font-medium text-amber-200 shadow-lg">
            {hud.roundStatus === 'survivors_win' && hud.roundWinners.length > 0
              ? `Survived Timer: ${hud.roundWinners.join(', ')}`
              : hud.lastEventText}
          </div>
        )}

        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleMic}
            title={hud.voiceMicState === 'active' ? 'Mute Microphone' : 'Enable Voice Chat Mic'}
            aria-label={hud.voiceMicState === 'active' ? 'Mute Microphone' : 'Enable Voice Chat Mic'}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
              hud.voiceMicState === 'active'
                ? hud.tooLoud
                  ? 'border-red-400/70 bg-red-950/85 text-red-200 hover:bg-red-900/85'
                  : 'border-emerald-400/50 bg-emerald-950/80 text-emerald-200 hover:bg-emerald-900/80'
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
                ? hud.tooLoud
                  ? 'TOO LOUD!'
                  : 'Mic Live'
                : hud.voiceMicState === 'muted'
                  ? 'Mic Muted'
                  : hud.voiceMicState === 'denied'
                    ? 'Mic Blocked'
                    : 'Mic Off'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleVrMenu}
            title={hud.vrMenuOpen ? 'Close Start Menu' : 'Open Start Menu at Spawn'}
            aria-label={hud.vrMenuOpen ? 'Close Start Menu' : 'Open Start Menu'}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
              hud.vrMenuOpen
                ? 'border-amber-400/80 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                : 'border-white/12 bg-[#0e1511]/90 text-stone-200 hover:bg-white/10'
            }`}
          >
            <Sparkles className="h-4 w-4 text-amber-300" />
            <span className="whitespace-nowrap">{hud.vrMenuOpen ? 'Close Menu' : 'Menu'}</span>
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

      {/* VR-Only Login & Setup Card */}
      {!contextLost && !hud.isVrActive && (
        <div className="pointer-events-auto mx-auto my-auto w-full max-w-[512px] px-4">
          <div className="max-h-[82vh] overflow-y-auto rounded-2xl border border-white/15 bg-[#0e1511]/94 p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3.5">
              <div>
                <h2 className="font-display text-xl font-bold text-stone-100">
                  StarBraker VR
                </h2>
                <p className="mt-0.5 text-xs text-stone-300">
                  Stars Online: {1 + hud.mpRemoteCount}/10 · Total On Game: {hud.totalOnlinePlayers} ·{' '}
                  {hud.mode === 'shadow_hunt'
                    ? 'Shadow Hunt'
                    : hud.mode === 'comp_tag'
                      ? 'Comp Tag'
                      : 'Tag'}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setShowBetaDrawer((prev) => !prev);
                    setShowAdminDrawer(false);
                  }}
                  title="BETA TESTER Badge Code"
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium cursor-pointer shrink-0 ${
                    hud.isBetaUnlocked
                      ? 'border-white bg-red-600 text-white'
                      : 'border-red-400/35 bg-red-950/40 text-red-200 hover:bg-red-900/50'
                  }`}
                >
                  <Award className="h-3.5 w-3.5" />
                  <span>Beta</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAdminDrawer((prev) => !prev);
                    setShowBetaDrawer(false);
                  }}
                  title="Owner Admin Unlock"
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium cursor-pointer shrink-0 ${
                    hud.isAdmin
                      ? 'border-white bg-black text-white'
                      : 'border-white/15 bg-white/5 text-stone-200 hover:bg-white/10'
                  }`}
                >
                  {hud.isAdmin ? <ShieldCheck className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                  <span>{hud.isAdmin ? 'AdMiN' : 'Owner'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowStorePics((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1.5 text-xs font-medium text-stone-200 hover:bg-white/10 cursor-pointer shrink-0"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-emerald-300" />
                  <span>{showStorePics ? 'Back' : 'Pics'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyInvite()}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1.5 text-xs font-medium text-amber-300 hover:bg-white/10 cursor-pointer shrink-0"
                >
                  {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedLink ? 'Copied' : 'Invite'}</span>
                </button>
              </div>
            </div>

            {showBetaDrawer && (
              <form
                onSubmit={(e) => void handleBetaSubmit(e)}
                className="mt-3 rounded-xl border border-red-500/40 bg-red-950/45 p-3 space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-white">
                    {hud.isBetaUnlocked
                      ? 'BETA TESTER Badge Unlocked Forever! Equip/Remove in Cosmetics below or in VR Start Menu.'
                      : hud.betaClaimed
                        ? 'Enter BETA TESTER Badge Code'
                        : 'Set Secret BETA TESTER Badge Code (1st Time)'}
                  </span>
                </div>
                {!hud.isBetaUnlocked && (
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={betaCode}
                      onChange={(e) => setBetaCode(e.target.value)}
                      placeholder={hud.betaClaimed ? 'Enter Beta code...' : 'Create Beta code (4+ chars)'}
                      className="w-full rounded-lg border border-red-400/35 bg-black/70 px-3 py-1.5 text-xs text-white focus:border-red-400 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={betaBusy}
                      className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-500 cursor-pointer shrink-0"
                    >
                      {betaBusy ? '...' : hud.betaClaimed ? 'Unlock' : 'Claim'}
                    </button>
                  </div>
                )}
                {betaError && <p className="text-[11px] text-red-300">{betaError}</p>}
              </form>
            )}

            {showAdminDrawer && (
              <form
                onSubmit={(e) => void handleAdminSubmit(e)}
                className="mt-3 rounded-xl border border-white/20 bg-black/70 p-3 space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-white">
                    {hud.isAdmin
                      ? 'AdMiN & AdMiN Stick Unlocked Forever! Equip/Remove in Cosmetics below or in VR Start Menu.'
                      : hud.adminClaimed
                        ? 'Enter Owner Admin Passcode'
                        : 'Set Your Secret Owner Admin Passcode (1st Time)'}
                  </span>
                </div>
                {!hud.isAdmin && (
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={adminCode}
                      onChange={(e) => setAdminCode(e.target.value)}
                      placeholder={hud.adminClaimed ? 'Enter passcode...' : 'Create passcode (4+ chars)'}
                      className="w-full rounded-lg border border-white/20 bg-black px-3 py-1.5 text-xs text-white focus:border-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={adminBusy}
                      className="rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-black hover:bg-stone-200 cursor-pointer shrink-0"
                    >
                      {adminBusy ? '...' : hud.adminClaimed ? 'Unlock' : 'Claim'}
                    </button>
                  </div>
                )}
                {adminError && <p className="text-[11px] text-red-400">{adminError}</p>}
              </form>
            )}

            {showStorePics ? (
              <div className="mt-4 space-y-3">
                <p className="text-xs text-stone-300">
                  Save these in-game pics for your Meta Horizon Store Beta page:
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-white/12 bg-black/35 p-2">
                    <img
                      src="/store-art/starbraker-landscape-2560x1440.png"
                      alt="StarBraker wide in-game cover"
                      className="h-24 w-full rounded-lg object-cover"
                    />
                    <a
                      href="/store-art/starbraker-landscape-2560x1440.png"
                      download="starbraker-landscape-2560x1440.png"
                      className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-stone-950 hover:bg-emerald-400"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Wide 2560×1440</span>
                    </a>
                  </div>
                  <div className="rounded-xl border border-white/12 bg-black/35 p-2">
                    <img
                      src="/store-art/starbraker-square-1440x1440.png"
                      alt="StarBraker square app icon"
                      className="h-24 w-full rounded-lg object-cover"
                    />
                    <a
                      href="/store-art/starbraker-square-1440x1440.png"
                      download="starbraker-square-1440x1440.png"
                      className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-2.5 py-1.5 text-[11px] font-bold text-stone-950 hover:bg-amber-300"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Square 1440×1440</span>
                    </a>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {/* Unique Locked-Once 20-Char Username + Unlock Passcode */}
                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label className="text-[11px] font-medium uppercase tracking-wider text-stone-400">
                      Unique Name (20 Max · Lock Once)
                    </label>
                    {hud.vrUsernameLocked && (
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400">
                          <Lock className="h-3 w-3" />
                          Locked Forever
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setShowNameUnlock((prev) => !prev);
                            setNameUnlockError(null);
                          }}
                          className="rounded border border-amber-400/40 bg-amber-950/50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-900/60 cursor-pointer"
                        >
                          {showNameUnlock ? 'Cancel' : 'Unlock Code'}
                        </button>
                      </div>
                    )}
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!hud.vrUsernameLocked) onLockVrUsername(vrNameInput);
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      maxLength={20}
                      disabled={hud.vrUsernameLocked}
                      value={vrNameInput}
                      onChange={(e) => {
                        setVrNameInput(e.target.value);
                        onChangeVrUsername(e.target.value);
                      }}
                      placeholder="Type your name (max 20)"
                      aria-label="VR Username"
                      className="w-full rounded-lg border border-white/15 bg-black/45 px-3 py-2 text-xs text-stone-100 focus:border-amber-400 focus:outline-none disabled:opacity-65 disabled:cursor-not-allowed"
                    />
                    {!hud.vrUsernameLocked && (
                      <button
                        type="submit"
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-stone-950 hover:bg-amber-400 cursor-pointer shrink-0"
                      >
                        <Lock className="h-3.5 w-3.5" />
                        <span>Lock</span>
                      </button>
                    )}
                  </form>
                  {hud.vrUsernameLocked && showNameUnlock && (
                    <form
                      onSubmit={(e) => void handleNameUnlockSubmit(e)}
                      className="mt-2 rounded-lg border border-amber-400/35 bg-black/60 p-2 space-y-1.5"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="password"
                          value={nameUnlockCode}
                          onChange={(e) => setNameUnlockCode(e.target.value)}
                          placeholder="Enter name unlock code..."
                          aria-label="Name unlock code"
                          className="w-full rounded-md border border-white/15 bg-black/70 px-2.5 py-1 text-xs text-white focus:border-amber-400 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={nameUnlockBusy}
                          className="rounded-md bg-amber-400 px-2.5 py-1 text-[11px] font-bold text-stone-950 hover:bg-amber-300 cursor-pointer shrink-0"
                        >
                          {nameUnlockBusy ? '...' : 'Unlock'}
                        </button>
                      </div>
                      {nameUnlockError && (
                        <p className="text-[11px] text-red-400">{nameUnlockError}</p>
                      )}
                    </form>
                  )}
                </div>

                {/* Multiplayer Room Code */}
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

                {/* Star RGB Sliders (Red 1-10, Green 1-10, Blue 1-10) */}
                <div className="rounded-xl border border-white/10 bg-black/35 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-300">
                      Star Color RGB (1–10)
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono-tabular text-[11px] text-stone-400">
                        R{rgb10.r} · G{rgb10.g} · B{rgb10.b}
                      </span>
                      <span
                        className="h-5 w-7 rounded border border-white/40"
                        style={{ backgroundColor: colorCss }}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2.5 text-[11px]">
                    <label className="flex flex-col gap-1 text-red-300 font-semibold">
                      <span>Red {rgb10.r}</span>
                      <input
                        type="range"
                        min={1}
                        max={10}
                        value={rgb10.r}
                        onChange={(e) => onSetRgb10(Number(e.target.value), rgb10.g, rgb10.b)}
                        className="accent-red-500 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-emerald-300 font-semibold">
                      <span>Green {rgb10.g}</span>
                      <input
                        type="range"
                        min={1}
                        max={10}
                        value={rgb10.g}
                        onChange={(e) => onSetRgb10(rgb10.r, Number(e.target.value), rgb10.b)}
                        className="accent-emerald-500 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-sky-300 font-semibold">
                      <span>Blue {rgb10.b}</span>
                      <input
                        type="range"
                        min={1}
                        max={10}
                        value={rgb10.b}
                        onChange={(e) => onSetRgb10(rgb10.r, rgb10.g, Number(e.target.value))}
                        className="accent-sky-500 cursor-pointer"
                      />
                    </label>
                  </div>
                </div>

                {/* Game Mode Switcher (Tag, Comp Tag, Shadow Hunt) */}
                <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-white/5 p-1" role="group" aria-label="Game mode">
                  <button
                    type="button"
                    onClick={() => onSelectMode('tag')}
                    className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      hud.mode === 'tag'
                        ? 'bg-emerald-500 text-stone-950 font-semibold'
                        : 'text-stone-300 hover:text-white'
                    }`}
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>Tag (2:30)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectMode('comp_tag')}
                    className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      hud.mode === 'comp_tag'
                        ? 'bg-amber-400 text-stone-950 font-semibold'
                        : 'text-stone-300 hover:text-white'
                    }`}
                  >
                    <Flame className="h-3 w-3" />
                    <span>Comp Tag</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectMode('shadow_hunt')}
                    className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      hud.mode === 'shadow_hunt'
                        ? 'bg-red-600 text-white font-semibold'
                        : 'text-stone-300 hover:text-white'
                    }`}
                  >
                    <Ghost className="h-3 w-3" />
                    <span>Shadow (3:00)</span>
                  </button>
                </div>

                {/* Owned Cosmetics Inspector & Equip/Remove */}
                <div className="rounded-xl border border-white/10 bg-black/35 p-2.5">
                  <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                    Your Cosmetics (Equip / Remove)
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={onToggleShirt}
                      className={`rounded-lg border px-2 py-1.5 text-[10px] font-semibold cursor-pointer ${
                        hud.shirt === 'beta_tester'
                          ? 'border-red-400 bg-red-700/80 text-white'
                          : hud.shirtUnlocked
                            ? 'border-white/20 bg-white/10 text-stone-200 hover:bg-white/20'
                            : 'border-white/10 bg-black/40 text-stone-500'
                      }`}
                    >
                      {hud.shirt === 'beta_tester'
                        ? 'Beta Shirt: ON'
                        : hud.shirtUnlocked
                          ? 'Beta Shirt: OFF'
                          : 'Behind Stump'}
                    </button>
                    <button
                      type="button"
                      onClick={onToggleBetaBadge}
                      className={`rounded-lg border px-2 py-1.5 text-[10px] font-semibold cursor-pointer ${
                        hud.betaBadge
                          ? 'border-red-400 bg-red-600 text-white'
                          : hud.isBetaUnlocked
                            ? 'border-white/20 bg-white/10 text-stone-200 hover:bg-white/20'
                            : 'border-white/10 bg-black/40 text-stone-500'
                      }`}
                    >
                      {hud.betaBadge
                        ? 'Beta Badge: ON'
                        : hud.isBetaUnlocked
                          ? 'Beta Badge: OFF'
                          : 'Code Required'}
                    </button>
                    <button
                      type="button"
                      onClick={onToggleAdminBadge}
                      className={`rounded-lg border px-2 py-1.5 text-[10px] font-semibold cursor-pointer ${
                        hud.badge === 'admin'
                          ? 'border-white bg-black text-white'
                          : hud.isAdmin
                            ? 'border-white/20 bg-white/10 text-stone-200 hover:bg-white/20'
                            : 'border-white/10 bg-black/40 text-stone-500'
                      }`}
                    >
                      {hud.badge === 'admin'
                        ? 'AdMiN+Stick: ON'
                        : hud.isAdmin
                          ? 'AdMiN+Stick: OFF'
                          : 'Owner Only'}
                    </button>
                  </div>
                </div>

                {/* Spatial Voice Chat Control */}
                <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2.5">
                  <div className="text-xs text-stone-300">
                    <span className="font-medium text-stone-100">Balanced 3D Voice</span>
                    <span className="text-stone-400">
                      {hud.mode === 'shadow_hunt'
                        ? ' · Hide in dark rooms ([A] Light)'
                        : ' · Gentle Spatial Pan'}
                    </span>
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
                {hud.voiceError && <p className="text-[11px] text-amber-300">{hud.voiceError}</p>}

                {/* Room Player Board (Mute / Report / Admin Kick & Ban) */}
                {hud.mpRoster.length > 0 && (
                  <div className="space-y-1.5 border-t border-white/10 pt-2.5 text-[11px]">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                      Room Player Board (Mute / Report)
                    </div>
                    <div className="max-h-28 space-y-1 overflow-y-auto pr-1">
                      {hud.mpRoster.map((p) => (
                        <div
                          key={p.id}
                          className={`flex items-center justify-between gap-2 rounded-md border px-2 py-1 ${
                            p.speaking
                              ? 'border-emerald-400/70 bg-emerald-950/60 text-emerald-200'
                              : p.isLava
                                ? 'border-orange-400/50 bg-orange-950/60 text-orange-200'
                                : 'border-white/12 bg-white/5 text-stone-200'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 truncate">
                            {p.micEnabled ? (
                              <Mic className="h-3 w-3 shrink-0 text-emerald-300" />
                            ) : (
                              <MicOff className="h-3 w-3 shrink-0 text-stone-500" />
                            )}
                            <span className="truncate font-medium">
                              {p.badge === 'admin' ? '[AdMiN] ' : ''}
                              {p.betaBadge ? '[BETA] ' : ''}
                              {p.name}
                              {p.isSelf ? ' (You)' : ''}
                              {p.isLava
                                ? hud.mode === 'shadow_hunt'
                                  ? ' · MONSTER'
                                  : ' · LAVA'
                                : p.caught
                                  ? ' · CAUGHT'
                                  : ''}
                            </span>
                          </div>
                          {!p.isSelf && (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => onTogglePeerMute(p.id)}
                                className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer ${
                                  p.mutedBySelf
                                    ? 'border-emerald-400/60 bg-emerald-900/70 text-emerald-200'
                                    : 'border-white/15 bg-black/50 text-stone-200 hover:bg-white/15'
                                }`}
                              >
                                {p.mutedBySelf ? 'Unmute' : 'Mute'}
                              </button>
                              <button
                                type="button"
                                onClick={() => onReportPlayer(p.id, p.name)}
                                title={`Report ${p.name}`}
                                className="inline-flex items-center gap-0.5 rounded border border-red-400/40 bg-red-950/70 px-1.5 py-0.5 text-[10px] font-semibold text-red-200 hover:bg-red-800/80 cursor-pointer"
                              >
                                <Flag className="h-2.5 w-2.5" />
                                <span>Report</span>
                              </button>
                              {hud.isAdmin && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => onAdminActionPlayer(p.id, p.name, 'kick')}
                                    className="rounded border border-amber-400/50 bg-amber-900/70 px-1.5 py-0.5 text-[10px] font-bold text-amber-100 hover:bg-amber-700 cursor-pointer"
                                  >
                                    Kick
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onAdminActionPlayer(p.id, p.name, 'ban')}
                                    className="inline-flex items-center gap-0.5 rounded border border-white/50 bg-black px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-red-900 cursor-pointer"
                                  >
                                    <ShieldAlert className="h-2.5 w-2.5" />
                                    <span>Ban</span>
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={onEnterVr}
                  disabled={!hud.vrSupported}
                  className={`mt-2 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-colors ${
                    hud.vrSupported
                      ? hud.mode === 'shadow_hunt'
                        ? 'bg-red-600 text-white hover:bg-red-500 cursor-pointer shadow-lg'
                        : 'bg-emerald-500 text-stone-950 hover:bg-emerald-400 cursor-pointer shadow-lg'
                      : 'border border-white/12 bg-white/5 text-stone-400 cursor-not-allowed'
                  }`}
                >
                  <Glasses className="h-4 w-4" />
                  <span>
                    {hud.vrSupported
                      ? `Enter VR (${hud.mode === 'shadow_hunt' ? 'Shadow Hunt' : hud.mode === 'comp_tag' ? 'Comp Tag' : 'Start Hub'})`
                      : 'Open in Meta Quest Browser to Play VR'}
                  </span>
                </button>

                <p className="text-center text-[11px] text-stone-400">
                  Right [A] = Light · Menu Button at Start = RGB &amp; Cosmetics · Start House = Player Board
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="pb-4 text-center text-[11px] text-stone-400">
        {hud.isVrActive && (
          <span className="rounded-lg border border-white/10 bg-[#0e1511]/88 px-3 py-1.5 text-stone-200">
            VR Active · Timer {formatTime(hud.roundTimeLeft)} · Right [A] = Light ({hud.flashlightOn ? 'ON' : 'OFF'}) · Speed {hud.speed.toFixed(1)} m/s
            {hud.mode === 'shadow_hunt' &&
              (hud.shadowHuntWaiting
                ? ` · Need 2+ Players (${1 + hud.mpRemoteCount}/2)`
                : hud.playerIsLava
                  ? ' · MONSTER (5m Sight · Noise=Wallhack · Light=Visible)'
                  : hud.playerCaught
                    ? ' · CAUGHT'
                    : hud.tooLoud
                      ? ' · TOO LOUD!'
                      : ' · Stay Quiet')}
            {hud.isAdmin && hud.badge === 'admin' && (
              <>
                {' · '}
                AdMiN Stick [B]: {hud.adminStickMode.toUpperCase()} → {hud.adminStickTargetName ?? 'Aim at Star'}
              </>
            )}
          </span>
        )}
      </div>
    </div>
  );
};
