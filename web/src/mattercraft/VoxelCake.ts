//
//  VoxelCake.ts
//
//  The Mattercraft node: a Group that contains the voxel cake. Put it inside
//  whatever anchors content to the real world (a WorldPlacementGroup, an XR user
//  placement rig) and it sits with its base on that anchor's origin.
//
//  Everything interesting lives in CakeView; this file only connects it to
//  Mattercraft's frame loop, pointer events and property panel.
//
//  This file is not used directly. `node tools/build-mattercraft.ts` copies it,
//  with the rest of web/src, into dist/mattercraft/ in the form a Mattercraft
//  project accepts, alongside a generated `cakeData.ts`.
//
//  ⚠️ Written against the published @zcomponent typings (core 1.29, three 1.38) and
//  type-checked, but not yet run on a device. Two things to confirm there:
//   - which of the two pointer paths below actually fires for a tap on the cake;
//   - that `useCamera` returns the tracked camera in both App Clip and WebXR.
//

import { ContextManager, Observable, useOnBeforeRender } from '@zcomponent/core';
import { Group } from '@zcomponent/three/lib/components/Group';
import { useOnPointerDownMissed } from '@zcomponent/three/lib/pointercontext';
import { useCamera } from '@zcomponent/three/lib/scenecontext';
import * as THREE from 'three';

import { CakeFeedback, decodeBase64 } from '../host/CakeFeedback.ts';
import { CakeView } from '../three/CakeView.ts';
import { unpackScene } from '../voxel/VoxelSceneData.ts';
import { cakeData } from './cakeData.ts';
import { cakeSounds } from './cakeSounds.ts';

interface VoxelCakeProps {
  /**
   * How wide the cake is, in metres.
   * @zprop
   * @zdefault 0.16
   */
  cakeWidth?: number;

  /**
   * Shown under the cake until the hidden message is uncovered.
   * @zprop
   * @zdefault "Tap the cake"
   */
  promptText?: string;

  /**
   * Shown once most of the hidden message is visible.
   * @zprop
   * @zdefault "Happy Birthday Chelsea!"
   */
  celebrationText?: string;
}

/// Fraction of the message that has to be visible before the prompt changes.
/// Same threshold as the iOS build.
const celebrationThreshold = 0.8;

/**
 * A voxel birthday cake. Tapping it blasts a hole; a message is hidden inside.
 *
 * @zcomponent
 * @zicon cake
 * @zparents three/Object3D/Group/**
 */
export class VoxelCake extends Group {
  /** Fraction of the hidden message currently visible, 0 to 1. */
  public readonly revealed = new Observable<number>(0);

  private readonly view: CakeView;
  private readonly feedback: CakeFeedback;
  private readonly prompt: HTMLDivElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly cameraPosition = new THREE.Vector3();

  private readonly promptText: string;
  private readonly celebrationText: string;

  constructor(contextManager: ContextManager, constructorProps: VoxelCakeProps) {
    super(contextManager, constructorProps);
    this.promptText = constructorProps.promptText ?? 'Tap the cake';
    this.celebrationText = constructorProps.celebrationText ?? 'Happy Birthday Chelsea!';

    const scene = unpackScene(cakeData);
    this.view = new CakeView(scene, {
      voxelSize: CakeView.voxelSizeForWidth(scene, constructorProps.cakeWidth ?? 0.16),
    });
    this.element.add(this.view.root);
    this.view.playSpawn();

    this.feedback = new CakeFeedback({
      blasts: cakeSounds.blasts.map(decodeBase64),
    });

    this.prompt = this.buildPrompt();
    this.resetButton = this.buildResetButton();
    this.view.onChange = (state) => {
      this.revealed.value = state.textExposure;
      this.showPrompt(state.textExposure);
    };
    this.showPrompt(0);

    // Mattercraft reports milliseconds; CakeView works in seconds.
    this.register(useOnBeforeRender(contextManager), (dt) => this.view.update(dt / 1000));

    // A tap reaches us one of two ways, depending on whether Mattercraft's own
    // raycast counts the cake's meshes as part of this node. Both end in the same
    // call, and only one can fire for a given tap.
    //
    // Hit: we are told where, and fire from the camera through that point.
    this.register(this.onPointerDown, (event) => {
      const camera = useCamera(contextManager).value;
      if (!camera) return;
      camera.getWorldPosition(this.cameraPosition);
      this.blasted(this.view.blastToward(this.cameraPosition, new THREE.Vector3(...event.point)));
    });
    // Missed everything: we are handed the tap's ray and do our own hit test.
    this.register(useOnPointerDownMissed(contextManager), (event) => {
      for (const ray of event.rayBySceneContext.values()) {
        const removed = this.view.blastAlongRay(ray.origin, ray.direction);
        this.blasted(removed);
        if (removed > 0) break;
      }
    });
  }

  /** Puts back a whole cake. Callable from an action or another script. */
  public reset(): void {
    this.view.reset();
    this.view.playSpawn();
  }

  private blasted(removed: number): void {
    if (removed > 0) this.feedback.blast(removed);
  }

  public dispose() {
    this.prompt.remove();
    this.resetButton.remove();
    this.feedback.dispose();
    this.view.dispose();
    return super.dispose();
  }

  private showPrompt(exposure: number): void {
    this.prompt.textContent = exposure >= celebrationThreshold
      ? this.celebrationText
      : this.promptText;
  }

  private buildPrompt(): HTMLDivElement {
    const el = document.createElement('div');
    // pointer-events:none so the label never swallows a tap meant for the cake.
    el.style.cssText =
      'position:fixed;left:0;right:0;bottom:calc(28px + env(safe-area-inset-bottom));' +
      'z-index:9999;text-align:center;pointer-events:none;color:#fff;' +
      'font:600 18px/1.3 system-ui,sans-serif;text-shadow:0 1px 4px rgba(0,0,0,.6)';
    document.body.appendChild(el);
    return el;
  }

  private buildResetButton(): HTMLButtonElement {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = '\u21BA';
    el.setAttribute('aria-label', 'Reset cake');
    el.style.cssText =
      'position:fixed;right:calc(14px + env(safe-area-inset-right));' +
      'top:calc(14px + env(safe-area-inset-top));z-index:9999;width:44px;height:44px;' +
      'border:0;border-radius:22px;background:rgba(0,0,0,.45);color:#fff;' +
      'font:600 22px/44px system-ui,sans-serif;padding:0;-webkit-tap-highlight-color:transparent';
    // Kept from reaching the canvas underneath, where the same touch would also
    // count as a tap on the cake.
    for (const type of ['pointerdown', 'pointerup', 'touchstart'] as const) {
      el.addEventListener(type, (event) => event.stopPropagation());
    }
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      this.reset();
    });
    document.body.appendChild(el);
    return el;
  }
}
