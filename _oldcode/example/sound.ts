/**
 * Optional client-side sound adapter. No Web Audio dependency enters the FSM.
 *
 * user enables sound -> AudioContext ready
 * accepted transition -> named sound action -> scheduled tone -> Result
 * rejected guard ----------------------------> no sound action
 */
import {
  failure,
  success,
  type TransitionHandler,
  type Result,
} from "../index.js";
import type { OvenContext, OvenError } from "./microwave.js";

export class MicrowaveSound {
  private context: AudioContext | null = null;
  private enabled = false;

  async setEnabled(enabled: boolean): Promise<Result<boolean, OvenError>> {
    try {
      if (enabled) {
        if (typeof globalThis.AudioContext !== "function")
          return failure({
            code: "OVEN_AUDIO",
            message: "The audio device is unavailable.",
            component: "speaker",
          });
        this.context ??= new AudioContext();
        await this.context.resume();
      }
      this.enabled = enabled;
      return success(this.enabled);
    } catch {
      this.enabled = false;
      return failure({
        code: "OVEN_AUDIO",
        message: "The audio device is unavailable.",
        component: "speaker",
      });
    }
  }

  readonly beepStart: TransitionHandler<OvenContext, OvenError> =
    async (): Promise<Result<void, OvenError>> => this.play([660, 880]);
  readonly beepStop: TransitionHandler<OvenContext, OvenError> =
    async (): Promise<Result<void, OvenError>> => this.play([440]);
  readonly beepDone: TransitionHandler<OvenContext, OvenError> =
    async (): Promise<Result<void, OvenError>> => this.play([880, 880, 1100]);

  private play(notes: readonly number[]): Result<void, OvenError> {
    if (!this.enabled || !this.context) return success(undefined);
    try {
      const context = this.context;
      notes.forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const at = context.currentTime + index * 0.16;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(0.035, at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.001, at + 0.12);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.onended = () => {
          try {
            oscillator.disconnect();
            gain.disconnect();
            return success(undefined);
          } catch {
            return failure({
              code: "OVEN_AUDIO",
              message: "The audio device is unavailable.",
              component: "speaker",
            });
          }
        };
        oscillator.start(at);
        oscillator.stop(at + 0.13);
      });
      return success(undefined);
    } catch {
      return failure({
        code: "OVEN_AUDIO",
        message: "The audio device is unavailable.",
        component: "speaker",
      });
    }
  }

  async close(): Promise<Result<void, OvenError>> {
    this.enabled = false;
    try {
      if (this.context) await this.context.close();
      this.context = null;
      return success(undefined);
    } catch {
      return failure({
        code: "OVEN_AUDIO",
        message: "The audio device is unavailable.",
        component: "speaker",
      });
    }
  }
}
