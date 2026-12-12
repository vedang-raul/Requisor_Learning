"use client";

// The recorder's teleprompter, moved as it was from video-recorder.tsx when 3.3-L10 split it: the script as lyrics,
// over the recorder's preview (compact) or in the pop-out window with the recording's status and controls.
// VideoRecorder draws both, and opens and closes the pop-out itself.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { clock, type Phase } from "@/components/tutor/recorder-shared";
import { followSpeech, normalizeWord, parseScript } from "@/lib/video/teleprompter";

// The pop-out is a separate document without the app's stylesheet, so the teleprompter is styled inline.
const GREEN = "#4ade80";
const AMBER = "#fbbf24";
const promptStyles = {
  root: { display: "flex", flexDirection: "column", height: "100%", background: "#000", color: "#f5f5f5", fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif" },
  bar: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, padding: "6px 8px", background: "#111214", borderBottom: "1px solid #232427", fontSize: 12 },
  button: { border: "1px solid #303236", background: "#1c1d20", color: "#f5f5f5", borderRadius: 6, padding: "4px 9px", fontSize: 12, fontWeight: 500, cursor: "pointer", lineHeight: 1.3 },
  go: { border: "1px solid " + GREEN, background: GREEN, color: "#052e16", borderRadius: 6, padding: "4px 14px", fontSize: 12, fontWeight: 700, cursor: "pointer", lineHeight: 1.3 },
  stop: { border: "1px solid #dc2626", background: "#dc2626", color: "#fff", borderRadius: 6, padding: "4px 10px", fontSize: 12, fontWeight: 600, cursor: "pointer", lineHeight: 1.3 },
  speed: { color: "#8b8f98", fontSize: 11, minWidth: 46, textAlign: "center", fontVariantNumeric: "tabular-nums" },
  status: { display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, fontVariantNumeric: "tabular-nums", marginRight: "auto" },
} satisfies Record<string, CSSProperties>;

/** How far down the script area the words being spoken are kept. */
const FOCUS_LINE = 0.3;
/** Words just ahead of the speaker stay readable; everything further on is blurred out. */
const READ_AHEAD_WORDS = 12;

type SpeechResults = { length: number; [index: number]: { isFinal: boolean; [index: number]: { transcript: string } } };
type SpeechRecognizer = {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((event: { resultIndex: number; results: SpeechResults }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
};
function speechRecognizer(): (new () => SpeechRecognizer) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognizer; webkitSpeechRecognition?: new () => SpeechRecognizer };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * The script as lyrics: words light up as the tutor says them, the next few
 * stay readable, and the rest is blurred out. With "Voice" on it listens and
 * follows the tutor's own pace (browser speech recognition); otherwise, or
 * where that isn't available, it moves at the chosen speed. Voice follow
 * starts on only when the page allows it. Clicking a word jumps to it.
 *
 * Shown either over the recorder's preview (compact) or in the pop-out window,
 * where it also carries the recording status and controls. Timed movement runs
 * on its own window's animation frames, because the app's tab is usually in
 * the background while a tutor presents from the pop-out.
 */
export function Teleprompter({
  win, script, phase, seconds, voiceFollowByDefault, onStart, onTogglePause, onStop, compact = false,
}: {
  win: Window; script: string; phase: Phase; seconds: number; compact?: boolean;
  /** Whether voice follow starts on. The page decides; the tutor can still switch it with Voice. */
  voiceFollowByDefault: boolean;
  onStart: () => void; onTogglePause: () => void; onStop: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [running, setRunning] = useState(false);
  const [spoken, setSpokenState] = useState(0);
  const spokenRef = useRef(0);
  const [speed, setSpeed] = useState(3); // 1-15, for timed movement
  const [fontSize, setFontSize] = useState(compact ? 22 : 30);
  const [mirrored, setMirrored] = useState(false);
  const [copied, setCopied] = useState(false);
  const [canListen] = useState(() => speechRecognizer() !== null);
  const [voice, setVoice] = useState(canListen && voiceFollowByDefault);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);

  const { blocks, words } = useMemo(() => parseScript(script), [script]);
  const normalized = useMemo(() => words.map(normalizeWord), [words]);

  // Voice tracking keeps two positions: "confirmed" is where the recogniser has
  // heard the tutor reach; "spoken" (what is lit) may run a few words ahead of
  // it, because recognition always arrives a beat late.
  const confirmedRef = useRef(0);
  const heardTail = useRef<string[]>([]);
  const jumpedAt = useRef(0);

  function setSpoken(next: number) {
    const clamped = Math.max(0, Math.min(words.length, next));
    spokenRef.current = clamped;
    setSpokenState(clamped);
  }
  /** The tutor moved the position themselves (clicked a word, Restart). */
  function jumpTo(next: number) {
    setSpoken(next);
    confirmedRef.current = spokenRef.current;
    heardTail.current = [];
    jumpedAt.current = performance.now();
  }

  // The script moves with the recording: it starts, pauses and resumes together.
  useEffect(() => { setRunning(phase === "recording"); }, [phase]);

  // Voice: listen and move to wherever the tutor has got to.
  useEffect(() => {
    const Recognizer = speechRecognizer();
    if (!running || !voice || !Recognizer) return;
    let stopped = false;
    let recognizer: SpeechRecognizer | null = null;
    let lastHeardAt = 0;      // when speech last arrived
    let lastConfirmedAt = 0;  // when the confirmed position last moved
    let pace = 2.4;           // the tutor's speaking rate, words a second (learned as they go)
    confirmedRef.current = Math.max(confirmedRef.current, 0);

    const listen = () => {
      if (stopped) return;
      const rec = new Recognizer();
      recognizer = rec;
      rec.lang = navigator.language || "en-US";
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (event) => {
        const now = performance.now();
        // Just after a manual jump, what's in the air still belongs to the old place.
        if (now - jumpedAt.current < 1000) { heardTail.current = []; return; }
        const interim: string[] = [];
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const heard = event.results[i][0].transcript.split(/\s+/).map(normalizeWord).filter(Boolean);
          if (event.results[i].isFinal) heardTail.current = [...heardTail.current, ...heard].slice(-6);
          else interim.push(...heard);
        }
        // The recogniser keeps revising its latest guess, so always work from
        // the newest few words as a whole rather than word by word.
        const tail = [...heardTail.current, ...interim].slice(-6);
        if (!tail.length) return;
        lastHeardAt = now;
        const next = followSpeech(normalized, confirmedRef.current, tail);
        if (next > confirmedRef.current) {
          const elapsed = (now - lastConfirmedAt) / 1000;
          if (lastConfirmedAt && elapsed > 0.15 && elapsed < 4) {
            pace = Math.min(4.5, Math.max(1.2, pace * 0.7 + ((next - confirmedRef.current) / elapsed) * 0.3));
          }
          lastConfirmedAt = now;
          confirmedRef.current = next;
          if (next > spokenRef.current) setSpoken(next);
        }
      };
      rec.onerror = (event) => {
        if (event.error === "not-allowed" || event.error === "service-not-allowed" || event.error === "audio-capture") {
          stopped = true;
          setVoice(false);
          setVoiceNote("Voice follow isn't available here, so the script moves at the set speed.");
        }
      };
      // The browser ends a session after a pause in speech; pick straight back up while recording.
      rec.onend = () => { if (!stopped) win.setTimeout(listen, 60); };
      try { rec.start(); } catch { /* already started */ }
    };
    listen();

    // Recognition reports each word a beat after it is said. While the tutor
    // is clearly still talking, carry on at their pace for a few words past
    // the last confirmed one, so the lit words keep up with the voice instead
    // of trailing it. It never runs far ahead, and waits when they stop.
    const LEAD_WORDS = 4;
    let frame = 0;
    const keepUp = () => {
      const now = performance.now();
      if (lastConfirmedAt && now - lastHeardAt < 1300) {
        const lead = Math.min(LEAD_WORDS, Math.floor(((now - lastConfirmedAt) / 1000) * pace));
        const target = Math.min(words.length, confirmedRef.current + lead);
        if (target > spokenRef.current) setSpoken(target);
      }
      frame = win.requestAnimationFrame(keepUp);
    };
    frame = win.requestAnimationFrame(keepUp);

    return () => { stopped = true; win.cancelAnimationFrame(frame); try { recognizer?.abort(); } catch { /* not running */ } };
    // setSpoken only touches refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, voice, normalized, win, words.length]);

  // No voice: move on at the chosen speed (speed 3 is a relaxed speaking pace).
  useEffect(() => {
    if (!running || (voice && canListen)) return;
    const wordsPerSecond = 0.6 + speed * 0.4;
    let frame = 0;
    let last = 0;
    let carried = 0;
    const step = (now: number) => {
      if (last) {
        carried += ((now - last) / 1000) * wordsPerSecond;
        if (carried >= 1) { const whole = Math.floor(carried); carried -= whole; setSpoken(spokenRef.current + whole); }
      }
      last = now;
      frame = win.requestAnimationFrame(step);
    };
    frame = win.requestAnimationFrame(step);
    return () => win.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, voice, canListen, speed, win, words.length]);

  // Keep the word being spoken at the focus line.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const current = box.querySelector<HTMLElement>('[data-word="' + Math.min(spoken, Math.max(0, words.length - 1)) + '"]');
    if (!current) return;
    const top = current.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    box.scrollTo({ top: Math.max(0, top - box.clientHeight * FOCUS_LINE), behavior: "smooth" });
  }, [spoken, fontSize, words.length]);

  async function copyText() {
    try {
      await win.navigator.clipboard.writeText(script);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable: nothing to do */ }
  }

  /** Said: bright. About to be said: readable. Later: blurred out. */
  const wordStyle = (index: number): CSSProperties => {
    const base: CSSProperties = { transition: "opacity 0.45s ease, filter 0.45s ease, color 0.45s ease", cursor: "pointer" };
    if (index < spoken) return { ...base, opacity: 1, filter: "none", color: "#ffffff" };
    if (index < spoken + READ_AHEAD_WORDS) return { ...base, opacity: 0.62, filter: "blur(0.4px)", color: "#e5e7eb" };
    return { ...base, opacity: 0.3, filter: "blur(2.6px)", color: "#d4d4d8" };
  };
  /** Headings and notes come into focus together with the words that follow them. */
  const markStyle = (at: number): CSSProperties =>
    at <= spoken + READ_AHEAD_WORDS ? { opacity: at < spoken ? 0.55 : 1, filter: "none", transition: "opacity 0.45s ease, filter 0.45s ease" }
      : { opacity: 0.35, filter: "blur(2px)", transition: "opacity 0.45s ease, filter 0.45s ease" };

  const hasScript = blocks.length > 0;
  const recordingNow = phase === "recording" || phase === "paused";
  const small = Math.max(11, Math.round(fontSize * 0.46));
  const timed = !(voice && canListen);
  return (
    <div style={promptStyles.root}>
      <div style={promptStyles.bar}>
        {!compact && (
          <span style={promptStyles.status} role="status">
            <span style={{ width: 8, height: 8, borderRadius: 999, background: phase === "recording" ? "#ef4444" : phase === "paused" ? "#f59e0b" : "#6b7280" }} />
            {phase === "recording" ? "Recording" : phase === "paused" ? "Paused" : "Ready"} · {clock(seconds)}
          </span>
        )}
        {!compact && phase === "ready" && <button type="button" style={promptStyles.stop} onClick={onStart}>Start recording</button>}
        {!compact && recordingNow && <button type="button" style={promptStyles.button} onClick={onTogglePause}>{phase === "paused" ? "Resume" : "Pause"}</button>}
        {!compact && recordingNow && <button type="button" style={promptStyles.stop} onClick={onStop}>Stop</button>}
        {hasScript && (
          <>
            <button type="button" style={{ ...promptStyles.go, marginLeft: compact ? 0 : 8 }} aria-label={running ? "Pause the script" : "Start the script"} onClick={() => setRunning((on) => !on)}>{running ? "Pause" : "Start"}</button>
            {canListen && (
              <button
                type="button" aria-pressed={!timed} title="Follow my voice: words light up as you say them"
                style={{ ...promptStyles.button, ...(!timed ? { borderColor: GREEN, color: GREEN } : {}) }}
                onClick={() => { setVoiceNote(null); setVoice((on) => !on); }}
              >Voice</button>
            )}
            <button type="button" style={{ ...promptStyles.button, opacity: timed ? 1 : 0.4 }} disabled={!timed} aria-label="Slower" onClick={() => setSpeed((v) => Math.max(1, v - 1))}>−</button>
            <span style={{ ...promptStyles.speed, opacity: timed ? 1 : 0.4 }}>Speed {speed}</span>
            <button type="button" style={{ ...promptStyles.button, opacity: timed ? 1 : 0.4 }} disabled={!timed} aria-label="Faster" onClick={() => setSpeed((v) => Math.min(15, v + 1))}>+</button>
            <button type="button" style={promptStyles.button} aria-label="Smaller text" onClick={() => setFontSize((v) => Math.max(14, v - 2))}>A−</button>
            <button type="button" style={promptStyles.button} aria-label="Larger text" onClick={() => setFontSize((v) => Math.min(64, v + 2))}>A+</button>
            <button type="button" style={promptStyles.button} onClick={() => jumpTo(0)}>Restart</button>
            <button type="button" style={{ ...promptStyles.button, ...(mirrored ? { borderColor: GREEN, color: GREEN } : {}) }} aria-pressed={mirrored} onClick={() => setMirrored((on) => !on)}>Mirror</button>
            <button type="button" style={promptStyles.button} onClick={() => void copyText()}>{copied ? "Copied" : "Copy text"}</button>
          </>
        )}
      </div>
      {voiceNote && <p role="status" style={{ margin: 0, padding: "4px 10px", fontSize: 11, color: AMBER, background: "#111214" }}>{voiceNote}</p>}
      <div ref={boxRef} style={{ position: "relative", flex: 1, minHeight: 0, overflowY: "auto", scrollbarWidth: "none", containerType: "size" }}>
        {hasScript ? (
          // Space above starts the first line at the focus line; space below lets the last line reach it.
          <div style={{ maxWidth: 760, margin: "0 auto", padding: "0 24px", paddingTop: FOCUS_LINE * 100 + "cqh", paddingBottom: "100cqh", transform: mirrored ? "scaleX(-1)" : undefined }}>
            {blocks.map((block, i) => block.kind === "heading" ? (
              <p key={i} style={{ margin: "18px 0 6px", fontSize: small, fontWeight: 700, color: GREEN, ...markStyle(block.at) }}>
                {block.text}{block.time && <span style={{ marginLeft: 10, fontWeight: 500, color: "#6b7280", fontVariantNumeric: "tabular-nums" }}>{block.time}</span>}
              </p>
            ) : block.kind === "cue" ? (
              <p key={i} style={{ margin: "10px 0", paddingLeft: 12, borderLeft: "2px solid " + AMBER, fontSize: small, fontStyle: "italic", color: AMBER, ...markStyle(block.at) }}>{block.text}</p>
            ) : (
              <p key={i} style={{ margin: "0 0 14px", fontSize, lineHeight: 1.5, fontWeight: 500, letterSpacing: "0.005em" }}>
                {block.words.map((word, j) => (
                  <span key={j} data-word={block.at + j} style={wordStyle(block.at + j)} onClick={() => jumpTo(block.at + j)}>{word}{" "}</span>
                ))}
              </p>
            ))}
          </div>
        ) : (
          <p style={{ margin: 0, padding: "16px", fontSize: 13, color: "#8b8f98", textAlign: "center" }}>
            No script. Add one in the recorder before you start if you want a teleprompter; this window still works as your recording controls.
          </p>
        )}
      </div>
    </div>
  );
}
