//
//  CakeFeedback.ts
//
//  What a blast sounds like. Browser-only (Web Audio)
//  and independent of both Three.js and Mattercraft, so the preview page and the
//  Mattercraft component share it.
//
//  ## Sound
//
//  Browsers refuse to play audio until the user has touched the page, so nothing is
//  created up front: the first touch anywhere builds the AudioContext and decodes
//  the clips. A blast that arrives before that has finished is silent rather than
//  late — a pop that lands half a second after the cake bursts is worse than none.
//
//  ## No haptics
//
//  Tried and removed (2026-12-14). iOS WebKit has no Vibration API, and the one
//  workaround — toggling a hidden `<input type="checkbox" switch>` for its system
//  tick — did nothing in a Zappar App Clip on a phone, in two different forms.
//  Android's `navigator.vibrate` would have worked but was dropped with it, so the
//  experience is the same on both.
//
//  ⚠️ Not yet confirmed on a device: whether the App Clip honours `audioSession`
//  (the silent switch).
//

export interface FeedbackSounds {
  /// Encoded audio files (any format the browser decodes). One is picked per blast.
  readonly blasts: readonly ArrayBuffer[];
}

/// The radius-6.4 sphere in the middle of solid cake. A blast that removes this
/// many voxels is "full size"; grazing hits scale down from it.
const fullBlastVoxels = 727;

export class CakeFeedback {
  private readonly sounds: FeedbackSounds;

  private context: AudioContext | null = null;
  private blastBuffers: AudioBuffer[] = [];
  private lastBlast = -1;

  private readonly onFirstTouch = () => this.unlock();

  constructor(sounds: FeedbackSounds) {
    this.sounds = sounds;
    // Capture phase, so this runs even when the host stops the event from bubbling.
    // `touchend` and `click` are both needed: iOS only counts those two as the
    // gesture that unlocks audio, not `pointerdown`.
    for (const type of ['touchend', 'click', 'pointerup'] as const) {
      document.addEventListener(type, this.onFirstTouch, { capture: true, passive: true });
    }
  }

  /// Call when a blast removed `removedCount` voxels.
  blast(removedCount: number): void {
    const strength = Math.min(Math.max(removedCount / fullBlastVoxels, 0.25), 1);

    if (this.blastBuffers.length > 0) {
      // Never the same clip twice running (when there is more than one), and a
      // little detune on top: rapid taps otherwise sound like one sample being
      // retriggered.
      let index = Math.floor(Math.random() * this.blastBuffers.length);
      if (index === this.lastBlast) index = (index + 1) % this.blastBuffers.length;
      this.lastBlast = index;
      this.play(this.blastBuffers[index], 0.55 + 0.45 * strength, 0.92 + Math.random() * 0.16);
    }
  }

  dispose(): void {
    for (const type of ['touchend', 'click', 'pointerup'] as const) {
      document.removeEventListener(type, this.onFirstTouch, { capture: true });
    }
    void this.context?.close();
    this.context = null;
  }

  // MARK: - Sound

  private unlock(): void {
    if (this.context) {
      // iOS suspends the context again whenever the page loses focus.
      if (this.context.state !== 'running') void this.context.resume();
      return;
    }

    const Context = window.AudioContext ?? (window as any).webkitAudioContext;
    if (!Context) return;

    // Without this, iOS routes Web Audio through the ringer channel and the silent
    // switch mutes it. Safari 16.4+; absent elsewhere.
    const session = (navigator as any).audioSession;
    if (session) {
      try { session.type = 'playback'; } catch { /* read-only on some versions */ }
    }

    const context: AudioContext = new Context();
    this.context = context;
    void context.resume();

    // decodeAudioData detaches the buffer it is given, so each gets a copy; the
    // originals stay usable if the context is ever rebuilt.
    const decode = (data: ArrayBuffer) => context.decodeAudioData(data.slice(0)).catch(() => null);
    void Promise.all(this.sounds.blasts.map(decode)).then((buffers) => {
      this.blastBuffers = buffers.filter((b): b is AudioBuffer => b !== null);
    });
  }

  private play(buffer: AudioBuffer, volume: number, rate: number): void {
    const context = this.context;
    if (!context || context.state !== 'running') return;

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = context.createGain();
    gain.gain.value = volume;
    source.connect(gain).connect(context.destination);
    source.start();
  }
}

/// Turns a base64 string back into the bytes of the file it encodes.
export function decodeBase64(text: string): ArrayBuffer {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
