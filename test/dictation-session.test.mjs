import assert from 'node:assert/strict';
import test from 'node:test';
import { browserRecognizer, DictationSession } from '../src/app/dictation-session.ts';

class FakeClock {
  elapsed = 0;
  nextTimer = 0;
  timers = new Map();

  now() {
    return this.elapsed;
  }

  schedule(callback, delayMs) {
    const id = ++this.nextTimer;
    this.timers.set(id, { at: this.elapsed + delayMs, callback });
    return id;
  }

  cancel(id) {
    this.timers.delete(id);
  }

  advance(delayMs) {
    const target = this.elapsed + delayMs;
    while (this.timers.size) {
      const [id, timer] = [...this.timers].sort((left, right) => left[1].at - right[1].at)[0];
      if (timer.at > target) break;
      this.elapsed = timer.at;
      this.timers.delete(id);
      timer.callback();
    }
    this.elapsed = target;
  }
}

class FakeRecognizer {
  processLocally = true;
  stops = 0;
  aborts = 0;

  start() {
    this.onstart?.();
  }
  stop() {
    this.stops++;
  }
  abort() {
    this.aborts++;
  }
  end() {
    this.onend?.();
  }
  fail(error) {
    this.onerror?.({ error });
  }

  results(resultIndex, results) {
    this.onresult?.({
      resultIndex,
      results: results.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })),
    });
  }
}

function setup(onChange = () => {}) {
  const engine = [];
  const clock = new FakeClock();
  const session = new DictationSession(
    () => {
      const recognizer = new FakeRecognizer();
      engine.push(recognizer);
      return recognizer;
    },
    onChange,
    clock,
  );
  return { session, clock, engine };
}

test('uses the standard recognizer when present and falls back to the prefixed one', () => {
  class StandardRecognizer extends FakeRecognizer {}
  assert.ok(
    browserRecognizer({
      SpeechRecognition: StandardRecognizer,
      webkitSpeechRecognition: FakeRecognizer,
    })() instanceof StandardRecognizer,
  );
  assert.ok(browserRecognizer({ webkitSpeechRecognition: FakeRecognizer })() instanceof FakeRecognizer);
  assert.equal(browserRecognizer({}), undefined);
});

test('publishes live Indonesian results and accepts the final result after stop', () => {
  const updates = [];
  const { session, engine } = setup((snapshot) => updates.push(snapshot));
  session.editTranscript('Teks sebelumnya');
  session.start();
  const [recognizer] = engine;
  assert.equal(recognizer.lang, 'id-ID');
  assert.equal(recognizer.processLocally, false);
  assert.equal(recognizer.interimResults, true);
  recognizer.results(0, [['Selamat', false]]);
  assert.equal(updates.at(-1).transcript, 'Selamat');
  recognizer.results(0, [['Selamat pagi.', true]]);
  assert.equal(updates.at(-1).transcript, 'Selamat pagi.');
  recognizer.results(1, [
    ['Selamat pagi.', true],
    ['Apa', false],
    ['kabar', false],
  ]);
  assert.equal(updates.at(-1).transcript, 'Selamat pagi. Apa kabar');
  recognizer.results(2, [
    ['Selamat pagi.', true],
    ['Apa', false],
  ]);
  assert.equal(updates.at(-1).transcript, 'Selamat pagi. Apa');
  session.finish();
  assert.equal(session.snapshot.transcript, 'Selamat pagi. Apa');
  assert.equal(session.snapshot.phase, 'finishing');
  recognizer.results(0, [
    ['Selamat pagi.', true],
    ['Apa kabar?', true],
  ]);
  assert.equal(updates.at(-1).transcript, 'Selamat pagi. Apa kabar?');
  recognizer.end();
  assert.equal(session.snapshot.transcript, 'Selamat pagi. Apa kabar?');
  assert.equal(recognizer.stops, 1);
});

test('resumes after an early end and stops at 120 seconds of active listening', () => {
  const { session, clock, engine } = setup();
  session.start();
  engine[0].results(0, [['Kalimat pertama.', true]]);
  engine[0].results(1, [
    ['Kalimat pertama.', true],
    ['Draf yang terputus', false],
  ]);
  assert.equal(session.snapshot.transcript, 'Kalimat pertama. Draf yang terputus');
  clock.advance(37_500);
  engine[0].end();
  assert.equal(session.snapshot.phase, 'paused');
  assert.equal(session.snapshot.transcript, 'Kalimat pertama.');
  assert.equal(session.snapshot.remainingSeconds, 83);
  clock.advance(60_000);
  assert.equal(session.snapshot.remainingSeconds, 83);

  session.start();
  engine[1].results(0, [['Teks sementara', false]]);
  assert.equal(session.snapshot.transcript, 'Kalimat pertama. Teks sementara');
  clock.advance(82_499);
  assert.equal(engine[1].stops, 0);
  clock.advance(1);
  assert.equal(engine[1].stops, 1);
  engine[1].results(0, [['Kalimat terakhir.', true]]);
  engine[1].end();
  assert.equal(session.snapshot.transcript, 'Kalimat pertama. Kalimat terakhir.');
  assert.equal(session.snapshot.phase, 'idle');
});

test('keeps previous text when permission is denied or a session has no words', () => {
  const { session, engine } = setup();
  session.editTranscript('Teks yang sudah diedit');
  session.start();
  engine[0].fail('not-allowed');
  assert.equal(session.snapshot.notice, 'permission');
  assert.equal(session.snapshot.phase, 'idle');
  session.start();
  engine[1].results(0, [['Kata sementara', false]]);
  assert.equal(session.snapshot.transcript, 'Kata sementara');
  engine[1].fail('no-speech');
  assert.equal(session.snapshot.phase, 'paused');
  assert.equal(session.snapshot.transcript, 'Teks yang sudah diedit');
  session.finish();
  assert.equal(session.snapshot.transcript, 'Teks yang sudah diedit');
});

test('preserves recognized words through a network failure and a retry', () => {
  const { session, engine } = setup();
  session.start();
  engine[0].fail('network');
  assert.equal(session.snapshot.notice, 'network');
  session.start();
  engine[1].results(0, [['Saya sudah terhubung.', true]]);
  engine[1].fail('network');
  assert.equal(session.snapshot.phase, 'paused');
  session.start();
  engine[2].results(0, [['Ini lanjutannya.', true]]);
  session.finish();
  engine[2].end();
  assert.equal(session.snapshot.transcript, 'Saya sudah terhubung. Ini lanjutannya.');
});

test('finishes when the page is hidden and recovers when the browser never ends', () => {
  const { session, clock, engine } = setup();
  session.start();
  const [recognizer] = engine;
  recognizer.results(0, [['Sebelum terkunci.', true]]);
  const staleEnd = recognizer.onend;
  session.finish('background');
  session.finish('background');
  clock.advance(5_000);
  assert.equal(recognizer.stops, 1);
  assert.equal(recognizer.aborts, 1);
  assert.equal(session.snapshot.transcript, 'Sebelum terkunci.');
  assert.equal(session.snapshot.notice, 'background');

  session.start();
  staleEnd();
  assert.equal(session.snapshot.phase, 'listening');
  session.destroy();
  assert.equal(engine[1].aborts, 1);
});
