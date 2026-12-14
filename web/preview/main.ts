//
//  main.ts
//
//  Desktop stand-in for the AR host: an orbit camera, a ground plane, and a click
//  that fires a ray. It exercises CakeView exactly the way the Mattercraft component
//  does, so rendering, blasting and debris can be checked without a phone.
//
//  What it cannot tell you: anything about tracking, placement, or frame rate on a
//  device.
//

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { CakeFeedback } from '../src/host/CakeFeedback.ts';
import { CakeView } from '../src/three/CakeView.ts';
import { parseVoxelScene } from '../src/voxel/VoxelSceneData.ts';

const celebrationThreshold = 0.8;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b1d22);

const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 20);
camera.position.set(0.12, 0.2, 0.42);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.07, 0);
controls.enableDamping = true;

// Stands in for the real surface the cake is placed on.
const ground = new THREE.GridHelper(1, 20, 0x3a3f4a, 0x2a2e36);
scene.add(ground);

const data = parseVoxelScene(await (await fetch('/data/cake_voxels.json')).json());
const cake = new CakeView(data);
scene.add(cake.root);
cake.playSpawn();

const feedback = new CakeFeedback({
  blasts: [await fetch('/assets/sfx/blast.wav').then((r) => r.arrayBuffer())],
});

const stats = document.getElementById('stats')!;
const prompt = document.getElementById('prompt')!;
let lastBlastMs = 0;

function showState(): void {
  const { remainingVoxels, textExposure } = cake.state;
  stats.textContent =
    `voxels    ${remainingVoxels}\n` +
    `revealed  ${(textExposure * 100).toFixed(1)}%\n` +
    `last blast ${lastBlastMs.toFixed(1)} ms\n` +
    `draw calls ${renderer.info.render.calls}`;
  prompt.textContent = textExposure >= celebrationThreshold
    ? 'Happy Birthday Chelsea!'
    : 'Tap the cake';
}
cake.onChange = showState;

document.getElementById('reset')!.addEventListener('click', () => {
  cake.reset();
  cake.playSpawn();
});

// A click that follows a drag is the end of an orbit, not a tap.
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downAt: { x: number; y: number } | null = null;

renderer.domElement.addEventListener('pointerdown', (event) => {
  downAt = { x: event.clientX, y: event.clientY };
});
renderer.domElement.addEventListener('pointerup', (event) => {
  if (!downAt || Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 5) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  // Used only to turn a pixel into a ray. The hit test itself is CakeView's own
  // march through the voxel grid, not Three's mesh intersection.
  raycaster.setFromCamera(pointer, camera);
  const started = performance.now();
  const removed = cake.blastAlongRay(raycaster.ray.origin, raycaster.ray.direction);
  if (removed > 0) feedback.blast(removed);
  lastBlastMs = performance.now() - started;
  showState();
});

function resize(): void {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  cake.update(clock.getDelta());
  controls.update();
  renderer.render(scene, camera);
  showState();
});

// For poking at from the console.
Object.assign(window, { cake, camera, scene, renderer, feedback });
