import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { browserRecognizer, DictationSession, type DictationNotice } from './dictation-session';

const noticeText: Record<DictationNotice, string> = {
  paused: 'Browser menjeda dikte. Ketuk Lanjutkan untuk meneruskan sesi.',
  network: 'Layanan pengenalan suara tidak terhubung. Periksa internet, lalu coba lagi.',
  permission: 'Izinkan akses mikrofon dan pengenalan suara di pengaturan browser, lalu coba lagi.',
  microphone: 'Mikrofon tidak tersedia. Periksa sambungan dan izin mikrofon, lalu coba lagi.',
  language: 'Layanan pengenalan suara browser ini tidak mendukung Bahasa Indonesia.',
  service: 'Pengenalan suara tidak tersedia saat ini. Coba lagi.',
  noSpeech: 'Belum ada ucapan yang dikenali. Coba bicara lebih dekat ke mikrofon.',
  partial: 'Dikte terhenti sebelum selesai. Periksa transkrip atau mulai sesi baru.',
  background: 'Dikte diakhiri saat halaman tidak aktif.',
};

const phaseText = {
  idle: 'Siap mendengarkan',
  starting: 'Menyiapkan mikrofon',
  listening: 'Sedang mendengarkan',
  paused: 'Dikte dijeda',
  finishing: 'Menyelesaikan dikte',
} as const;

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(window:online)': 'updateConnection()',
    '(window:offline)': 'updateConnection()',
    '(document:visibilitychange)': 'handleVisibility()',
    '(window:pagehide)': 'finishInBackground()',
  },
})
export class App {
  private readonly createRecognizer = browserRecognizer(window);
  private readonly session = new DictationSession(this.createRecognizer, (view) => this.view.set(view));

  protected readonly supported = Boolean(this.createRecognizer);
  protected readonly online = signal(navigator.onLine);
  protected readonly view = signal(this.session.snapshot);
  private readonly transcriptField = viewChild.required<ElementRef<HTMLTextAreaElement>>('transcript');
  private readonly liveTranscript = computed(() => {
    const { phase, transcript } = this.view();
    return phase === 'listening' || phase === 'finishing' ? transcript : '';
  });
  protected readonly copyMessage = signal('');
  protected readonly phaseLabel = computed(() =>
    this.supported ? phaseText[this.view().phase] : 'Browser tidak didukung',
  );

  protected readonly clockLabel = computed(() => {
    const seconds = this.view().remainingSeconds;
    return [Math.floor(seconds / 60), seconds % 60]
      .map((part) => String(part).padStart(2, '0'))
      .join(':');
  });

  protected readonly noticeLabel = computed(() => {
    if (!this.supported)
      return 'Buka halaman ini di Chrome atau Safari yang mendukung pengenalan suara.';
    if (!this.online()) return 'Sambungkan perangkat ke internet untuk menggunakan dikte.';
    const { notice } = this.view();
    return notice ? noticeText[notice] : '';
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.session.destroy());
    afterRenderEffect({
      earlyRead: () => this.liveTranscript() ? this.transcriptField().nativeElement.scrollHeight : 0,
      write: (height) => {
        const scrollHeight = height();
        if (scrollHeight) this.transcriptField().nativeElement.scrollTop = scrollHeight;
      },
    });
  }

  protected start(): void {
    this.copyMessage.set('');
    this.session.start();
  }

  protected finish(): void {
    this.session.finish();
  }

  protected updateTranscript(field: HTMLTextAreaElement): void {
    this.copyMessage.set('');
    this.session.editTranscript(field.value);
  }

  protected async copyTranscript(field: HTMLTextAreaElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.view().transcript);
      this.copyMessage.set('Transkrip disalin.');
    } catch {
      field.focus();
      field.select();
      this.copyMessage.set('Gunakan menu Salin untuk menyalin teks yang dipilih.');
    }
  }

  protected updateConnection(): void {
    this.online.set(navigator.onLine);
  }

  protected handleVisibility(): void {
    if (document.hidden) this.finishInBackground();
  }

  protected finishInBackground(): void {
    this.session.finish('background');
  }
}
