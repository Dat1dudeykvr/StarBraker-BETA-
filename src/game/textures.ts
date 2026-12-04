import * as THREE from 'three';

export interface TextureBundle {
  grass: THREE.CanvasTexture;
  bark: THREE.CanvasTexture;
  wood: THREE.CanvasTexture;
  stone: THREE.CanvasTexture;
  leaves: THREE.CanvasTexture;
  water: THREE.CanvasTexture;
  fur: THREE.CanvasTexture;
  lantern: THREE.CanvasTexture;
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  maxAnisotropy: number,
  repeatX = 1,
  repeatY = 1,
  pixelated = false,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (pixelated) {
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestMipmapLinearFilter;
  } else {
    tex.anisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  }
  tex.needsUpdate = true;
  return tex;
}

function seededRandom(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function createProceduralTextures(maxAnisotropy: number): TextureBundle {
  const rand = seededRandom(4207);

  // 1. Stylized Mossy Meadow Grass + Scattered Sakura Petals
  const grassCanvas = document.createElement('canvas');
  grassCanvas.width = 256;
  grassCanvas.height = 256;
  const gCtx = grassCanvas.getContext('2d')!;
  gCtx.fillStyle = '#4e6f38';
  gCtx.fillRect(0, 0, 256, 256);
  const gCell = 8;
  for (let y = 0; y < 256; y += gCell) {
    for (let x = 0; x < 256; x += gCell) {
      const p = rand();
      gCtx.fillStyle =
        p < 0.25 ? '#446331' : p < 0.55 ? '#567a3e' : p < 0.85 ? '#618546' : '#4a6b35';
      gCtx.fillRect(x, y, gCell, gCell);
    }
  }
  // Tiny pink sakura petals on the grass
  for (let i = 0; i < 60; i++) {
    const px = Math.floor(rand() * 32) * 8;
    const py = Math.floor(rand() * 32) * 8;
    gCtx.fillStyle = rand() > 0.4 ? '#f3b2c4' : '#e68aa8';
    gCtx.fillRect(px, py, 4, 4);
  }

  // 2. Dark Umber Redwood/Sakura Bark (pixelated streaks)
  const barkCanvas = document.createElement('canvas');
  barkCanvas.width = 128;
  barkCanvas.height = 128;
  const bCtx = barkCanvas.getContext('2d')!;
  bCtx.fillStyle = '#4c2c1f';
  bCtx.fillRect(0, 0, 128, 128);
  for (let x = 0; x < 128; x += 4) {
    const shade = Math.floor((rand() - 0.5) * 24);
    bCtx.fillStyle = `rgb(${76 + shade}, ${44 + Math.floor(shade * 0.6)}, ${31 + Math.floor(shade * 0.4)})`;
    bCtx.fillRect(x, 0, 4, 128);
  }
  for (let i = 0; i < 120; i++) {
    bCtx.fillStyle = rand() > 0.5 ? 'rgba(30, 14, 10, 0.5)' : 'rgba(110, 66, 46, 0.35)';
    bCtx.fillRect(Math.floor(rand() * 32) * 4, Math.floor(rand() * 32) * 4, 4, 12 + Math.floor(rand() * 4) * 4);
  }

  // 3. Warm Pagoda & Bridge Timber Planks
  const woodCanvas = document.createElement('canvas');
  woodCanvas.width = 256;
  woodCanvas.height = 256;
  const wCtx = woodCanvas.getContext('2d')!;
  wCtx.fillStyle = '#8b5739';
  wCtx.fillRect(0, 0, 256, 256);
  const plankH = 32;
  for (let p = 0; p < 8; p++) {
    const y0 = p * plankH;
    const tone = Math.floor((rand() - 0.5) * 18);
    wCtx.fillStyle = `rgb(${140 + tone}, ${88 + Math.floor(tone * 0.8)}, ${58 + Math.floor(tone * 0.6)})`;
    wCtx.fillRect(0, y0, 256, plankH - 2);
    for (let g = 0; g < 8; g++) {
      wCtx.fillStyle = rand() > 0.5 ? 'rgba(54, 28, 16, 0.22)' : 'rgba(176, 118, 82, 0.18)';
      wCtx.fillRect(0, y0 + 4 + g * 3, 256, 2);
    }
    wCtx.fillStyle = '#3b2014';
    wCtx.fillRect(0, y0 + plankH - 2, 256, 2);
  }

  // 4. Cool Slate Stepping Stone & Rim Rock
  const stoneCanvas = document.createElement('canvas');
  stoneCanvas.width = 128;
  stoneCanvas.height = 128;
  const sCtx = stoneCanvas.getContext('2d')!;
  sCtx.fillStyle = '#756f7a';
  sCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 8) {
      const v = 104 + Math.floor(rand() * 28);
      sCtx.fillStyle = `rgb(${v}, ${v - 4}, ${v + 8})`;
      sCtx.fillRect(x, y, 8, 8);
    }
  }

  // 5. Crisp Pixel-Art Cherry Blossom (Sakura) Foliage
  const leafCanvas = document.createElement('canvas');
  leafCanvas.width = 128;
  leafCanvas.height = 128;
  const lCtx = leafCanvas.getContext('2d')!;
  lCtx.fillStyle = '#f2a7be';
  lCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 8) {
      const pick = rand();
      lCtx.fillStyle =
        pick < 0.22
          ? '#d86e92'
          : pick < 0.48
            ? '#ea8fae'
            : pick < 0.78
              ? '#f7b6ca'
              : '#ffd8e4';
      lCtx.fillRect(x, y, 8, 8);
    }
  }
  // Tiny dark branch/blossom flecks like pixel sakura clusters in the picture
  for (let i = 0; i < 48; i++) {
    lCtx.fillStyle = rand() > 0.3 ? '#8c3b59' : '#4a212e';
    lCtx.fillRect(Math.floor(rand() * 16) * 8, Math.floor(rand() * 16) * 8, 4, 4);
  }

  // 6. Pixelated Shimmering Stream Water
  const waterCanvas = document.createElement('canvas');
  waterCanvas.width = 128;
  waterCanvas.height = 128;
  const waCtx = waterCanvas.getContext('2d')!;
  waCtx.fillStyle = '#4e8bb8';
  waCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 8) {
      const p = rand();
      waCtx.fillStyle =
        p < 0.25 ? '#3d76a3' : p < 0.7 ? '#5493c2' : p < 0.9 ? '#75b3dc' : '#dceeff';
      waCtx.fillRect(x, y, 8, 8);
    }
  }
  for (let i = 0; i < 36; i++) {
    waCtx.fillStyle = '#f0f9ff';
    waCtx.fillRect(Math.floor(rand() * 16) * 8, Math.floor(rand() * 16) * 8, 16, 4);
  }

  // 7. Pixel-Mottled Star Fur Texture (tinted dynamically per Star color!)
  const furCanvas = document.createElement('canvas');
  furCanvas.width = 64;
  furCanvas.height = 64;
  const fCtx = furCanvas.getContext('2d')!;
  for (let y = 0; y < 64; y += 4) {
    for (let x = 0; x < 64; x += 4) {
      const v = 188 + Math.floor(rand() * 68);
      fCtx.fillStyle = `rgb(${v}, ${v}, ${v})`;
      fCtx.fillRect(x, y, 4, 4);
    }
  }

  // 8. Warm Paper Lantern Texture
  const lanternCanvas = document.createElement('canvas');
  lanternCanvas.width = 128;
  lanternCanvas.height = 128;
  const laCtx = lanternCanvas.getContext('2d')!;
  laCtx.fillStyle = '#fff0cb';
  laCtx.fillRect(0, 0, 128, 128);
  // Horizontal bamboo ribs
  laCtx.fillStyle = 'rgba(180, 110, 60, 0.25)';
  for (let y = 16; y < 128; y += 16) {
    laCtx.fillRect(0, y, 128, 2);
  }
  // Top & bottom dark wooden rim
  laCtx.fillStyle = '#47251a';
  laCtx.fillRect(0, 0, 128, 12);
  laCtx.fillRect(0, 116, 128, 12);
  // Crisp emblem circle
  laCtx.strokeStyle = '#6a3322';
  laCtx.lineWidth = 5;
  laCtx.beginPath();
  laCtx.arc(64, 64, 24, 0, Math.PI * 2);
  laCtx.stroke();
  laCtx.fillStyle = '#6a3322';
  laCtx.fillRect(61, 48, 6, 32);
  laCtx.fillRect(50, 61, 28, 6);

  return {
    grass: finalizeTexture(grassCanvas, maxAnisotropy, 18, 18, true),
    bark: finalizeTexture(barkCanvas, maxAnisotropy, 2, 4, true),
    wood: finalizeTexture(woodCanvas, maxAnisotropy, 2, 2, true),
    stone: finalizeTexture(stoneCanvas, maxAnisotropy, 2, 2, true),
    leaves: finalizeTexture(leafCanvas, maxAnisotropy, 2, 2, true),
    water: finalizeTexture(waterCanvas, maxAnisotropy, 2, 10, true),
    fur: finalizeTexture(furCanvas, maxAnisotropy, 2, 2, true),
    lantern: finalizeTexture(lanternCanvas, maxAnisotropy, 1, 1, true),
  };
}
