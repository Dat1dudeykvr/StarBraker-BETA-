/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { GameHud } from './components/GameHud';
import { soundEngine } from './game/audio';
import { CanopyGameEngine } from './game/engine';
import { GameMode, GORILLA_COLORS, HudSnapshot } from './game/types';

const INITIAL_HUD: HudSnapshot = {
  speed: 0,
  altitude: 0,
  maxAltitude: 0,
  isVrActive: false,
  vrSupported: false,
  vrControllersActive: 0,
  vrMenuOpen: false,
  locomotionStyle: 'gorilla_pure',
  mode: 'tag',
  playerIsLava: false,
  playerCaught: false,
  shadowHuntWaiting: false,
  survivorsCount: 9,
  totalGorillas: 10,
  roundTimeLeft: 150,
  roundStatus: 'active',
  roundWinners: [],
  tagsCount: 0,
  lastEventText: null,
  roomId: 'SAKURA',
  vrUsername: 'QuestStar',
  vrUsernameLocked: false,
  playerColorHex: GORILLA_COLORS[0].hex,
  mpConnected: false,
  mpRemoteCount: 0,
  totalOnlinePlayers: 1,
  mpRoster: [],
  voiceMicState: 'off',
  voicePeerCount: 0,
  voiceError: null,
  loudness: 0,
  tooLoud: false,
  flashlightOn: false,
  horrorMonsterAlert: false,
  shirt: null,
  shirtUnlocked: false,
  badge: null,
  betaBadge: false,
  adminStickMode: 'kick',
  adminStickTargetName: null,
  isAdmin: false,
  adminClaimed: false,
  isBetaUnlocked: false,
  betaClaimed: false,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<CanopyGameEngine | null>(null);

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [selectedColorHex, setSelectedColorHex] = useState<number>(() => {
    try {
      const raw = window.localStorage.getItem('starbraker_color_hex');
      if (raw !== null) {
        const saved = Number(raw);
        if (Number.isFinite(saved) && saved >= 0 && saved <= 0xffffff) return Math.floor(saved);
      }
    } catch {
      // ignore
    }
    return GORILLA_COLORS[0].hex;
  });
  const [muted, setMuted] = useState(false);
  const [contextLost, setContextLost] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const engine = new CanopyGameEngine(
      container,
      (snap) => {
        setHud(snap);
        setSelectedColorHex(snap.playerColorHex);
      },
      (lost) => setContextLost(lost),
    );
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleSelectMode = useCallback((mode: GameMode) => {
    engineRef.current?.setMode(mode);
  }, []);

  const handleSelectColor = useCallback((hex: number) => {
    setSelectedColorHex(hex);
    engineRef.current?.setPlayerColor(hex);
  }, []);

  const handleSetRgb10 = useCallback((r: number, g: number, b: number) => {
    engineRef.current?.setPlayerRgb10(r, g, b);
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (engineRef.current) {
        engineRef.current.syncSpeakerMuted(next);
      } else {
        soundEngine.setMuted(next);
      }
      return next;
    });
  }, []);

  const handleToggleMic = useCallback(() => {
    void engineRef.current?.toggleVoiceMic();
  }, []);

  const handleEnterVr = useCallback(() => {
    void engineRef.current?.enterVr();
  }, []);

  const handleJoinRoom = useCallback((roomId: string) => {
    engineRef.current?.joinRoom(roomId);
  }, []);

  const handleChangeVrUsername = useCallback((name: string) => {
    engineRef.current?.setVrUsername(name, false);
  }, []);

  const handleLockVrUsername = useCallback((name: string) => {
    engineRef.current?.setVrUsername(name, true);
  }, []);

  const handleUnlockVrUsername = useCallback(async (passcode: string) => {
    if (!engineRef.current) return { ok: false, error: 'Engine initializing' };
    return engineRef.current.unlockVrUsername(passcode);
  }, []);

  const handleToggleShirt = useCallback(() => {
    engineRef.current?.toggleShirtCosmetic();
  }, []);

  const handleToggleBetaBadge = useCallback(() => {
    engineRef.current?.toggleBetaBadgeCosmetic();
  }, []);

  const handleToggleAdminBadge = useCallback(() => {
    engineRef.current?.toggleAdminBadgeCosmetic();
  }, []);

  const handleTogglePeerMute = useCallback((peerId: string) => {
    engineRef.current?.togglePeerMute(peerId);
  }, []);

  const handleReportPlayer = useCallback((targetId: string, targetName: string) => {
    engineRef.current?.reportPlayer(targetId, targetName);
  }, []);

  const handleAdminActionPlayer = useCallback(
    (targetId: string, targetName: string, action: 'kick' | 'ban') => {
      engineRef.current?.adminActionPlayer(targetId, targetName, action);
    },
    [],
  );

  const handleSubmitAdminPasscode = useCallback(
    async (passcode: string, isClaim: boolean) => {
      if (!engineRef.current) return { ok: false, error: 'Engine initializing' };
      return engineRef.current.submitAdminPasscode(passcode, isClaim);
    },
    [],
  );

  const handleSubmitBetaCode = useCallback(
    async (code: string, isClaim: boolean) => {
      if (!engineRef.current) return { ok: false, error: 'Engine initializing' };
      return engineRef.current.submitBetaCode(code, isClaim);
    },
    [],
  );

  const handleToggleVrMenu = useCallback(() => {
    engineRef.current?.toggleVrMenu();
  }, []);

  return (
    <main className="relative h-full w-full overflow-hidden bg-[#0e1511]">
      <div ref={mountRef} className="h-full w-full" />

      <GameHud
        hud={hud}
        selectedColorHex={selectedColorHex}
        muted={muted}
        contextLost={contextLost}
        onSelectMode={handleSelectMode}
        onSelectColor={handleSelectColor}
        onSetRgb10={handleSetRgb10}
        onToggleMute={handleToggleMute}
        onToggleMic={handleToggleMic}
        onToggleVrMenu={handleToggleVrMenu}
        onEnterVr={handleEnterVr}
        onJoinRoom={handleJoinRoom}
        onChangeVrUsername={handleChangeVrUsername}
        onLockVrUsername={handleLockVrUsername}
        onUnlockVrUsername={handleUnlockVrUsername}
        onToggleShirt={handleToggleShirt}
        onToggleBetaBadge={handleToggleBetaBadge}
        onToggleAdminBadge={handleToggleAdminBadge}
        onTogglePeerMute={handleTogglePeerMute}
        onReportPlayer={handleReportPlayer}
        onAdminActionPlayer={handleAdminActionPlayer}
        onSubmitAdminPasscode={handleSubmitAdminPasscode}
        onSubmitBetaCode={handleSubmitBetaCode}
      />
    </main>
  );
}
