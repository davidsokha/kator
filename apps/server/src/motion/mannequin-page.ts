import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  MANNEQUIN_JOINTS,
  MANNEQUIN_PACK,
  sampleMotionSequence,
  type MotionBackground,
  type MotionPack,
  type MotionPlan,
} from '@kator/core';

const require = createRequire(import.meta.url);

const BACKGROUND_PALETTES: Readonly<
  Record<
    MotionBackground,
    { readonly background: number; readonly floor: number; readonly stage: number }
  >
> = {
  studio_dark: { background: 0x151b24, floor: 0x232c38, stage: 0x303a48 },
};

let threeSource: { readonly core: string; readonly module: string } | null = null;

function threePageSources(): { readonly core: string; readonly module: string } {
  if (threeSource) return threeSource;
  // `three` resolves to build/three.cjs; the ESM browser build and its core chunk sit beside it.
  const build = path.dirname(require.resolve('three'));
  const core = fs.readFileSync(path.join(build, 'three.core.js')).toString('base64');
  const module = fs.readFileSync(path.join(build, 'three.module.js')).toString('base64');
  threeSource = { core, module };
  return threeSource;
}

/** Flattened pose per output frame, computed by Core at absolute frame time. */
export function mannequinFramePoses(plan: MotionPlan, pack: MotionPack = MANNEQUIN_PACK) {
  const frames: number[][] = [];
  for (let frame = 0; frame < plan.frameCount; frame += 1) {
    const sample = sampleMotionSequence(plan, frame, pack);
    const flat: number[] = [];
    for (const joint of MANNEQUIN_JOINTS) {
      const rotation = sample.pose[joint];
      flat.push(rotation[0], rotation[1], rotation[2]);
    }
    frames.push(flat);
  }
  return frames;
}

const CLIENT_SCRIPT = `(() => {
  'use strict';
  const POSE_FRAMES = __KATOR_POSE_FRAMES__;
  const JOINTS = __KATOR_JOINTS__;
  const WIDTH = __KATOR_WIDTH__;
  const HEIGHT = __KATOR_HEIGHT__;
  const FPS_NUM = __KATOR_FPS_NUM__;
  const FPS_DEN = __KATOR_FPS_DEN__;
  const BACKGROUND_COLOR = __KATOR_BACKGROUND_COLOR__;
  const FLOOR_COLOR = __KATOR_FLOOR_COLOR__;
  const STAGE_COLOR = __KATOR_STAGE_COLOR__;
  const CORE_B64 = '__KATOR_THREE_CORE__';
  const MODULE_B64 = '__KATOR_THREE_MODULE__';
  const sceneError = (error) => {
    const message = error && error.message ? error.message : String(error);
    console.error(message);
    document.title = 'error: ' + message;
  };

  const decode = (base64) => {
    const text = atob(base64);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
    return bytes;
  };

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  canvas.style.width = WIDTH + 'px';
  canvas.style.height = HEIGHT + 'px';
  document.body.appendChild(canvas);
  let contextLost = false;
  let sceneFailure = null;
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    contextLost = true;
    sceneFailure = sceneFailure || new Error('WebGL context lost');
  });

  const coreUrl = URL.createObjectURL(
    new Blob([decode(CORE_B64)], { type: 'text/javascript' }),
  );
  const moduleText = new TextDecoder()
    .decode(decode(MODULE_B64))
    .replaceAll("'./three.core.js'", JSON.stringify(coreUrl));
  const moduleUrl = URL.createObjectURL(new Blob([moduleText], { type: 'text/javascript' }));

  let renderFrame = () => undefined;
  const ready = import(moduleUrl)
    .then((THREE) => {
      const renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: false,
        antialias: true,
        preserveDrawingBuffer: true,
      });
      renderer.setPixelRatio(1);
      renderer.setSize(WIDTH, HEIGHT, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      const gl = renderer.getContext();
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      const vendor = String(
        (debugInfo ? gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)) ??
          '',
      );
      const rendererName = String(
        (debugInfo
          ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
          : gl.getParameter(gl.RENDERER)) ?? '',
      );
      window.__katorRendererInfo = {
        vendor,
        renderer: rendererName,
        software: /swiftshader|llvmpipe|software/i.test(rendererName),
      };

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(BACKGROUND_COLOR);

      const aspect = WIDTH / HEIGHT;
      const camera = new THREE.PerspectiveCamera(34, aspect, 0.1, 50);
      const portrait = Math.max(0, 1 - aspect);
      const distance = 1 + portrait * 0.55;
      camera.position.set(3.25 * distance, 1.48, 2.35 * distance);
      camera.lookAt(portrait > 0.2 ? -0.5 : 0, 1.06, 0);

      scene.add(new THREE.HemisphereLight(0xdbe8ff, 0x26303c, 2.1));
      const key = new THREE.DirectionalLight(0xffffff, 2.7);
      key.position.set(3.4, 5.2, 4.0);
      scene.add(key);
      const rim = new THREE.DirectionalLight(0x88aaff, 1.4);
      rim.position.set(-3.2, 2.8, -2.4);
      scene.add(rim);

      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(16, 16),
        new THREE.MeshStandardMaterial({ color: FLOOR_COLOR, roughness: 0.58, metalness: 0.12 }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.02;
      scene.add(floor);
      const stage = new THREE.Mesh(
        new THREE.CylinderGeometry(1.02, 1.1, 0.04, 48),
        new THREE.MeshStandardMaterial({ color: STAGE_COLOR, roughness: 0.62, metalness: 0.08 }),
      );
      stage.position.y = -0.02;
      scene.add(stage);

      const bodyMaterial = new THREE.MeshStandardMaterial({
        color: 0xcbd2dd,
        roughness: 0.62,
        metalness: 0.05,
      });
      const jointMaterial = new THREE.MeshStandardMaterial({
        color: 0x7f8a99,
        roughness: 0.68,
        metalness: 0.08,
      });
      const accentMaterial = new THREE.MeshStandardMaterial({
        color: 0xc94f4b,
        roughness: 0.58,
        metalness: 0.05,
      });

      const root = new THREE.Group();
      root.position.y = 0.045;
      scene.add(root);
      const pelvis = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.19, 0.2, 16),
        accentMaterial,
      );
      pelvis.position.y = 0.86;
      root.add(pelvis);

      const torso = new THREE.Group();
      torso.position.y = 0.92;
      root.add(torso);
      const chest = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.17, 0.32, 4, 12),
        bodyMaterial,
      );
      chest.position.y = 0.25;
      torso.add(chest);

      const neck = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.07, 0.12, 12),
        jointMaterial,
      );
      neck.position.y = 0.5;
      torso.add(neck);

      const head = new THREE.Group();
      head.position.y = 0.56;
      torso.add(head);
      const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.145, 18, 12), bodyMaterial);
      headMesh.position.y = 0.12;
      headMesh.scale.set(0.92, 1.06, 0.92);
      head.add(headMesh);

      const limb = (parent, x, y, length, radius, material) => {
        const group = new THREE.Group();
        group.position.set(x, y, 0);
        parent.add(group);
        const mesh = new THREE.Mesh(
          new THREE.CapsuleGeometry(radius, Math.max(0.01, length - radius * 2), 4, 10),
          material,
        );
        mesh.position.y = -length / 2;
        group.add(mesh);
        return group;
      };
      const joint = (parent, y, radius, material) => {
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 8), material);
        mesh.position.y = y;
        parent.add(mesh);
        return mesh;
      };

      const leftArm = limb(torso, -0.26, 0.39, 0.3, 0.075, bodyMaterial);
      joint(leftArm, 0, 0.078, jointMaterial);
      const leftForearm = limb(leftArm, 0, -0.3, 0.28, 0.063, bodyMaterial);
      joint(leftForearm, 0, 0.066, jointMaterial);
      const leftGlove = new THREE.Mesh(new THREE.SphereGeometry(0.098, 14, 10), accentMaterial);
      leftGlove.position.y = -0.3;
      leftForearm.add(leftGlove);

      const rightArm = limb(torso, 0.26, 0.39, 0.3, 0.075, bodyMaterial);
      joint(rightArm, 0, 0.078, jointMaterial);
      const rightForearm = limb(rightArm, 0, -0.3, 0.28, 0.063, bodyMaterial);
      joint(rightForearm, 0, 0.066, jointMaterial);
      const rightGlove = new THREE.Mesh(new THREE.SphereGeometry(0.098, 14, 10), accentMaterial);
      rightGlove.position.y = -0.3;
      rightForearm.add(rightGlove);

      const leftLeg = limb(root, -0.12, 0.86, 0.42, 0.095, bodyMaterial);
      const leftShin = limb(leftLeg, 0, -0.42, 0.42, 0.078, bodyMaterial);
      const leftFoot = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.09, 0.34), jointMaterial);
      leftFoot.position.set(0, -0.435, 0.075);
      leftShin.add(leftFoot);

      const rightLeg = limb(root, 0.12, 0.86, 0.42, 0.095, bodyMaterial);
      const rightShin = limb(rightLeg, 0, -0.42, 0.42, 0.078, bodyMaterial);
      const rightFoot = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.09, 0.34), jointMaterial);
      rightFoot.position.set(0, -0.435, 0.075);
      rightShin.add(rightFoot);

      const rig = {
        torso,
        head,
        leftArm,
        leftForearm,
        rightArm,
        rightForearm,
        leftLeg,
        leftShin,
        rightLeg,
        rightShin,
      };

      renderFrame = (frame) => {
        const values = POSE_FRAMES[Math.max(0, Math.min(POSE_FRAMES.length - 1, frame))];
        if (values) {
          for (let i = 0; i < JOINTS.length; i += 1) {
            const jointRig = rig[JOINTS[i]];
            if (!jointRig) continue;
            jointRig.rotation.set(values[i * 3], values[i * 3 + 1], values[i * 3 + 2]);
          }
        }
        renderer.render(scene, camera);
        renderer.getContext().finish();
        if (contextLost || renderer.getContext().isContextLost()) {
          throw new Error('WebGL context lost');
        }
      };
    })
    .catch((error) => {
      sceneFailure = sceneFailure || error;
      sceneError(error);
    });

  window.seek = async (seconds) => {
    await ready;
    if (sceneFailure) throw sceneFailure;
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new Error('seek time must be a finite non-negative number');
    }
    const frame = Math.max(
      0,
      Math.min(POSE_FRAMES.length - 1, Math.round((seconds * FPS_NUM) / FPS_DEN)),
    );
    renderFrame(frame);
  };
})();`;

export function renderMannequinPage(input: {
  readonly plan: MotionPlan;
  readonly width: number;
  readonly height: number;
  readonly pack?: MotionPack;
}): string {
  const frames = mannequinFramePoses(input.plan, input.pack ?? MANNEQUIN_PACK);
  const palette = BACKGROUND_PALETTES[input.plan.background] ?? BACKGROUND_PALETTES.studio_dark;
  const { core, module } = threePageSources();
  const script = CLIENT_SCRIPT.replace('__KATOR_POSE_FRAMES__', JSON.stringify(frames))
    .replace('__KATOR_JOINTS__', JSON.stringify(MANNEQUIN_JOINTS))
    .replaceAll('__KATOR_WIDTH__', String(input.width))
    .replaceAll('__KATOR_HEIGHT__', String(input.height))
    .replace('__KATOR_FPS_NUM__', String(input.plan.timebase.rateNumerator))
    .replace('__KATOR_FPS_DEN__', String(input.plan.timebase.rateDenominator))
    .replace('__KATOR_BACKGROUND_COLOR__', String(palette.background))
    .replace('__KATOR_FLOOR_COLOR__', String(palette.floor))
    .replace('__KATOR_STAGE_COLOR__', String(palette.stage))
    .replace('__KATOR_THREE_CORE__', core)
    .replace('__KATOR_THREE_MODULE__', module);
  const policy = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'worker-src blob:',
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=${String(input.width)}, height=${String(input.height)}">
<style>html,body{margin:0;padding:0;background:#151b24;overflow:hidden}canvas{display:block}</style>
</head>
<body>
<script>${script}</script>
</body>
</html>`;
}
