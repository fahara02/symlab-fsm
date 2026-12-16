/**
 * The oven's beeps, made with the Web Audio API. Silent until the visitor turns
 * sound on: browsers only allow audio after a click.
 */
interface Tone {
  readonly hertz: number;
  readonly startsAt: number;
  readonly lasts: number;
}

/** A small synthesiser for the three oven sounds. */
export class Beeper {
  #audio: AudioContext | null = null;

  /** Turns sound on or off. Returns whether sound is now on. */
  async toggle(): Promise<boolean> {
    if (this.#audio) {
      await this.#audio.close();
      this.#audio = null;
      return false;
    }
    this.#audio = new AudioContext();
    return true;
  }

  readonly start = (): void => this.#play([{ hertz: 880, startsAt: 0, lasts: 0.12 }]);

  readonly stop = (): void => this.#play([{ hertz: 440, startsAt: 0, lasts: 0.18 }]);

  readonly done = (): void => this.#play([0, 0.25, 0.5].map((startsAt) => ({ hertz: 1046, startsAt, lasts: 0.16 })));

  #play(tones: readonly Tone[]): void {
    const audio = this.#audio;
    if (!audio) return;
    for (const tone of tones) {
      const oscillator = audio.createOscillator();
      const volume = audio.createGain();
      const begin = audio.currentTime + tone.startsAt;
      oscillator.frequency.value = tone.hertz;
      volume.gain.setValueAtTime(0.08, begin);
      volume.gain.exponentialRampToValueAtTime(0.0001, begin + tone.lasts);
      oscillator.connect(volume).connect(audio.destination);
      oscillator.start(begin);
      oscillator.stop(begin + tone.lasts);
    }
  }
}
