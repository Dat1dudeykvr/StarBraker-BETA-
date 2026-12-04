/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { GameHud } from './components/GameHud';
import { soundEngine } from './game/audio';
import { CanopyGameEngine } from './game/engine';
import { GORILLA_COLORS, HudSnapshot, LocomotionStyle } from './game/types';

const INITIAL_HUD: HudSnapshot = {
  speed: 0,
  altitude: 0,
  maxAltitude: 0,
  isVrActive: false,
  vrSupported: false,
  vrControllersActive: 0,
  vrMenuOpen: false,
  locomotionStyle: 'gorilla_pure',
  mode: 'infection',
  playerIsLava: false,
  survivorsCount: 4,
  totalGorillas: 5,
  roundTimeLeft: 75,
  roundStatus: 'active',
  tagsCount: 0,
  lastEventText: null,
  roomId: 'SAKURA',
  vrUsername: 'QuestStar',
  mpConnected: false,
  mpRemoteCount: 0,
  mpRoster: [],
  voiceMicState: 'off',
  voicePeerCount: 0,
  voiceError: null,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<CanopyGameEngine | null>(null);

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [selectedColorHex, setSelectedColorHex] = useState<number>(GORILLA_COLORS[0].hex);
  const [muted, setMuted] = useState(false);
  const [contextLost, setContextLost] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const engine = new CanopyGameEngine(
      container,
      (snap) => setHud(snap),
      (lost) => setContextLost(lost),
    );
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleSelectLocomotionStyle = useCallback((style: LocomotionStyle) => {
    engineRef.current?.setLocomotionStyle(style);
  }, []);

  const handleSelectColor = useCallback((hex: number) => {
    setSelectedColorHex(hex);
    engineRef.current?.setPlayerColor(hex);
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
    engineRef.current?.setVrUsername(name);
  }, []);

  return (
    <main className="relative h-full w-full overflow-hidden bg-[#0e1511]">
      <div ref={mountRef} className="h-full w-full" />

      <GameHud
        hud={hud}
        selectedColorHex={selectedColorHex}
        muted={muted}
        contextLost={contextLost}
        onSelectLocomotionStyle={handleSelectLocomotionStyle}
        onSelectColor={handleSelectColor}
        onToggleMute={handleToggleMute}
        onToggleMic={handleToggleMic}
        onEnterVr={handleEnterVr}
        onJoinRoom={handleJoinRoom}
        onChangeVrUsername={handleChangeVrUsername}
      />
    </main>
  );
}
