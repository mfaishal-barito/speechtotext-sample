const LISTENING_LIMIT_MS = 120_000;
const FINAL_RESULT_TIMEOUT_MS = 5_000;

type RecognitionResult = ArrayLike<{ transcript: string }> & { isFinal: boolean };

export interface SpeechRecognizer {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type DictationNotice =
  | 'paused'
  | 'network'
  | 'permission'
  | 'microphone'
  | 'language'
  | 'service'
  | 'noSpeech'
  | 'partial'
  | 'background';

export interface DictationSnapshot {
  phase: 'idle' | 'starting' | 'listening' | 'paused' | 'finishing';
  remainingSeconds: number;
  notice: DictationNotice | null;
  transcript: string;
}

interface RecognitionAttempt {
  recognizer: SpeechRecognizer;
  listeningSince: number | null;
  finalResultCount: number;
  interimPhrases: string[];
}

export interface DictationClock {
  now(): number;
  schedule(callback: () => void, delayMs: number): number;
  cancel(timer: number): void;
}

const browserClock: DictationClock = {
  now: () => performance.now(),
  schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
  cancel: (timer) => window.clearTimeout(timer),
};

export function browserRecognizer(browser: Window): (() => SpeechRecognizer) | undefined {
  type Constructor = new () => SpeechRecognizer;
  const { SpeechRecognition, webkitSpeechRecognition } = browser as Window & {
    SpeechRecognition?: Constructor;
    webkitSpeechRecognition?: Constructor;
  };
  const Recognizer = SpeechRecognition ?? webkitSpeechRecognition;
  return Recognizer ? () => new Recognizer() : undefined;
}

export class DictationSession {
  private readonly createRecognizer: (() => SpeechRecognizer) | undefined;
  private readonly onChange: (snapshot: DictationSnapshot) => void;
  private readonly clock: DictationClock;
  private phase: DictationSnapshot['phase'] = 'idle';
  private notice: DictationNotice | null = null;
  private transcript = '';
  private readonly finalPhrases: string[] = [];
  private remainingMs = LISTENING_LIMIT_MS;
  private attempt: RecognitionAttempt | undefined;
  private timer: number | undefined;

  constructor(
    createRecognizer: (() => SpeechRecognizer) | undefined,
    onChange: (snapshot: DictationSnapshot) => void,
    clock: DictationClock = browserClock,
  ) {
    this.createRecognizer = createRecognizer;
    this.onChange = onChange;
    this.clock = clock;
  }

  get snapshot(): DictationSnapshot {
    const liveTranscript = this.finalPhrases.concat(this.attempt?.interimPhrases ?? []).join(' ');
    return {
      phase: this.phase,
      remainingSeconds: Math.ceil(this.timeLeft() / 1000),
      notice: this.notice,
      transcript: liveTranscript || this.transcript,
    };
  }

  start(): void {
    if (this.createRecognizer && (this.phase === 'idle' || this.phase === 'paused')) {
      this.beginAttempt(this.createRecognizer);
    }
  }

  finish(reason: 'background' | null = null): void {
    if (this.phase === 'idle' || this.phase === 'finishing') return;

    const attempt = this.attempt;
    if (this.phase !== 'listening' || !attempt) {
      this.releaseAttempt(true);
      this.complete(reason);
      return;
    }

    this.endListeningTime();
    this.phase = 'finishing';
    this.notice = reason;
    this.timer = this.clock.schedule(() => {
      this.releaseAttempt(true);
      this.complete(reason ?? 'partial');
    }, FINAL_RESULT_TIMEOUT_MS);
    this.publish();

    try {
      attempt.recognizer.stop();
    } catch {
      this.releaseAttempt(true);
      this.complete(reason ?? 'partial');
    }
  }

  editTranscript(transcript: string): void {
    if (this.phase !== 'idle') return;
    this.transcript = transcript;
    this.publish();
  }

  destroy(): void {
    this.releaseAttempt(true);
  }

  private beginAttempt(createRecognizer: () => SpeechRecognizer): void {
    this.phase = 'starting';
    this.notice = null;

    try {
      const recognizer = createRecognizer();
      const attempt: RecognitionAttempt = {
        recognizer,
        listeningSince: null,
        finalResultCount: 0,
        interimPhrases: [],
      };
      this.attempt = attempt;
      recognizer.lang = 'id-ID';
      recognizer.continuous = true;
      recognizer.interimResults = true;
      if ('processLocally' in recognizer) recognizer.processLocally = false;

      recognizer.onstart = () => {
        if (this.attempt !== attempt || this.phase !== 'starting') return;
        this.phase = 'listening';
        attempt.listeningSince = this.clock.now();
        this.updateTimer();
      };
      recognizer.onresult = (event) => {
        if (this.attempt !== attempt) return;
        // The result list contains every current interim phrase, including unchanged ones.
        attempt.interimPhrases.length = 0;
        for (let index = attempt.finalResultCount; index < event.results.length; index++) {
          const result = event.results[index];
          const phrase = result[0]?.transcript.trim();
          if (result.isFinal) {
            attempt.finalResultCount = index + 1;
            if (phrase) this.finalPhrases.push(phrase);
          } else if (phrase) {
            attempt.interimPhrases.push(phrase);
          }
        }
        this.publish();
      };
      recognizer.onend = () => {
        if (this.attempt !== attempt) return;
        this.releaseAttempt();
        if (this.phase === 'finishing' || this.remainingMs === 0) {
          this.complete(this.notice);
        } else {
          this.pause('paused');
        }
      };
      recognizer.onerror = (event) => {
        if (this.attempt === attempt) this.handleError(event.error);
      };

      this.publish();
      recognizer.start();
    } catch (error) {
      this.handleError(
        error instanceof DOMException && error.name === 'NotAllowedError' ? 'not-allowed' : '',
      );
    }
  }

  private handleError(error: string): void {
    this.releaseAttempt(true);
    if (this.phase === 'finishing') {
      this.complete(this.notice ?? (error === 'no-speech' ? 'noSpeech' : 'partial'));
      return;
    }

    switch (error) {
      case 'network':
        this.pause('network');
        break;
      case 'no-speech':
        this.pause('noSpeech');
        break;
      case 'not-allowed':
        this.complete('permission');
        break;
      case 'audio-capture':
        this.complete('microphone');
        break;
      case 'language-not-supported':
        this.complete('language');
        break;
      default:
        this.complete('service');
    }
  }

  private pause(notice: DictationNotice): void {
    this.phase = 'paused';
    this.notice = notice;
    this.publish();
  }

  private complete(notice: DictationNotice | null): void {
    const result = this.finalPhrases.join(' ');
    if (result) this.transcript = result;
    this.finalPhrases.length = 0;
    this.phase = 'idle';
    this.notice = notice ?? (result ? null : 'noSpeech');
    this.remainingMs = LISTENING_LIMIT_MS;
    this.publish();
  }

  private updateTimer(): void {
    const remainingMs = this.timeLeft();
    if (remainingMs === 0) {
      this.finish();
    } else {
      this.publish();
      this.timer = this.clock.schedule(() => this.updateTimer(), remainingMs % 1000 || 1000);
    }
  }

  private timeLeft(): number {
    const startedAt = this.attempt?.listeningSince;
    const elapsedMs = startedAt == null ? 0 : this.clock.now() - startedAt;
    return Math.max(0, this.remainingMs - elapsedMs);
  }

  private releaseAttempt(abort = false): void {
    const attempt = this.attempt;
    this.endListeningTime();
    this.attempt = undefined;
    if (!attempt) return;

    const { recognizer } = attempt;
    recognizer.onstart = recognizer.onend = recognizer.onresult = recognizer.onerror = null;
    if (abort) recognizer.abort();
  }

  private endListeningTime(): void {
    if (this.timer !== undefined) {
      this.clock.cancel(this.timer);
      this.timer = undefined;
    }

    const attempt = this.attempt;
    if (attempt && attempt.listeningSince !== null) {
      this.remainingMs = Math.max(0, this.remainingMs - (this.clock.now() - attempt.listeningSince));
      attempt.listeningSince = null;
    }
  }

  private publish(): void {
    this.onChange(this.snapshot);
  }
}
