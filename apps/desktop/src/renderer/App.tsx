import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { AppState, LogLine, ViewFrame, ViewMarker } from "../main/controller.ts";
import type { JumpmasterApi } from "../preload/index.ts";
import { Recorder, Speaker } from "./audio.ts";

declare global {
  interface Window {
    jumpmaster: JumpmasterApi;
  }
}

const api = () => window.jumpmaster;

const STATUS_TEXT: Record<AppState["status"], string> = {
  starting: "Starting",
  idle: "Ready",
  running: "Working",
  paused: "You have control",
  stopping: "Stopping",
  error: "Needs setup",
};

const LOG_ICON: Record<LogLine["kind"], string> = { you: "›", model: "“", action: "•", problem: "!", info: "i", done: "✓" };

interface Ask {
  id: number;
  kind: "confirm" | "ask";
  text: string;
  reasons?: string[];
  countdownMs?: number;
}

export function App() {
  const [state, setState] = useState<AppState | undefined>();
  const [frame, setFrame] = useState<ViewFrame | undefined>();
  const [marker, setMarker] = useState<ViewMarker | undefined>();
  const [text, setText] = useState("");
  const [ask, setAsk] = useState<Ask | undefined>();
  const [answer, setAnswer] = useState("");
  const [recording, setRecording] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [level, setLevel] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const recorder = useRef(new Recorder());
  const speaker = useRef(new Speaker());

  useEffect(() => {
    void api().getState().then(setState);
    const offs = [
      api().on("state", (s) => setState(s as AppState)),
      api().on("frame", (f) => setFrame(f as ViewFrame)),
      api().on("marker", (m) => setMarker(m as ViewMarker)),
      api().on("speech", (p) => {
        const { data, mime } = p as { data: string; mime: string };
        speaker.current.play(data, mime);
      }),
      api().on("confirm", (p) => {
        const c = p as { id: number; description: string; reasons: string[]; countdownMs?: number };
        setAsk({ id: c.id, kind: "confirm", text: c.description, reasons: c.reasons, countdownMs: c.countdownMs });
      }),
      api().on("ask", (p) => {
        const c = p as { id: number; question: string };
        setAnswer("");
        setAsk({ id: c.id, kind: "ask", text: c.question });
      }),
      api().on("confirm-cancel", (id) => setAsk((a) => (a?.id === id ? undefined : a))),
      api().on("focus-input", () => input.current?.focus()),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  // Braces matter: newer Chromium returns a promise from scrollIntoView, and an effect must not return one.
  useEffect(() => {
    void logEnd.current?.scrollIntoView({ block: "end" });
  }, [state?.log.length]);

  // Fade the marker out after a moment.
  useEffect(() => {
    if (!marker) return;
    const t = setTimeout(() => setMarker(undefined), 1600);
    return () => clearTimeout(t);
  }, [marker]);

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setLevel(recorder.current.level), 80);
    return () => clearInterval(t);
  }, [recording]);

  const status = state?.status ?? "starting";
  const busy = status === "running" || status === "paused" || status === "stopping";

  const send = () => {
    const t = text.trim();
    if (!t) return;
    setText("");
    void api().submit(t);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  const startTalk = async () => {
    if (recording || hearing) return;
    try {
      await recorder.current.start();
      setRecording(true);
    } catch {
      setRecording(false);
    }
  };

  const endTalk = async () => {
    if (!recording) return;
    setRecording(false);
    const clip = await recorder.current.stop();
    if (!clip) return;
    setHearing(true);
    try {
      await api().transcribe(clip);
    } finally {
      setHearing(false);
    }
  };

  const stop = () => {
    speaker.current.stop();
    void api().stop();
  };

  const answerConfirm = (ok: boolean) => {
    if (!ask) return;
    if (ask.kind === "confirm") void api().answerConfirm(ask.id, ok);
    else void api().answerAsk(ask.id, ok ? answer : undefined);
    setAsk(undefined);
  };

  return (
    <div className={`app status-${status}`}>
      <header>
        <div className="brand">
          <span className="logo" aria-hidden>
            ◎
          </span>
          Jumpmaster
        </div>
        <div className={`pill pill-${status}`}>{STATUS_TEXT[status]}</div>
        {state?.model && (
          <div className="model" title={state.fallback.length ? `Falls back to ${state.fallback.join(", ")}` : undefined}>
            {state.model.name}
            {state.demo ? " · replay" : state.model.streaming ? " · live" : ""}
          </div>
        )}
        <button
          className={`icon ${state?.voiceReplies ? "on" : ""}`}
          title={state?.voiceReplies ? "Voice replies on" : "Voice replies off"}
          onClick={() => {
            if (state?.voiceReplies) speaker.current.stop();
            void api().setVoiceReplies(!state?.voiceReplies);
          }}
        >
          {state?.voiceReplies ? "🔊" : "🔇"}
        </button>
      </header>

      {state?.problem && <div className="problem">{state.problem}</div>}

      <section className="view" onClick={() => void api().refreshView()} title="Live view: what the model sees">
        {frame ? (
          <div className="frame">
            <img src={`data:${frame.mime};base64,${frame.data}`} alt="Your screen" />
            {marker && <Marker frame={frame} marker={marker} />}
          </div>
        ) : (
          <div className="empty">The live view appears here.</div>
        )}
        {busy && <div className="live-dot">LIVE</div>}
      </section>

      {busy && state?.subtitle && <div className="subtitle">{state.subtitle}</div>}

      {ask && (
        <div className="confirm">
          <div className="confirm-title">{ask.kind === "confirm" ? "Allow this?" : "Jumpmaster asks"}</div>
          <div className="confirm-text">{ask.text}</div>
          {ask.reasons?.length ? <div className="confirm-reasons">{ask.reasons.join(" · ")}</div> : null}
          {ask.kind === "ask" && <input value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Your answer" autoFocus />}
          <div className="confirm-buttons">
            <button className="primary" onClick={() => answerConfirm(true)}>
              {ask.kind === "confirm" ? "Allow" : "Answer"}
            </button>
            <button onClick={() => answerConfirm(false)}>{ask.kind === "confirm" ? "Don't allow" : "Skip"}</button>
          </div>
        </div>
      )}

      <section className="log">
        {state?.log.length ? (
          state.log.map((l, i) => (
            <div key={i} className={`line line-${l.kind}`}>
              <span className="mark">{LOG_ICON[l.kind]}</span>
              <span>{l.text}</span>
            </div>
          ))
        ) : (
          <div className="hint">
            Say or type what you want done on this Mac. Jumpmaster looks at the screen and does it.
            <br />
            Move the mouse to take over. Press Esc twice to stop everything.
          </div>
        )}
        {state?.lastOutcome && !busy && (
          <div className="outcome">
            {(state.lastOutcome.durationMs / 1000).toFixed(1)} s · {state.lastOutcome.steps} actions
            {state.lastOutcome.costUsd > 0 ? ` · $${state.lastOutcome.costUsd.toFixed(3)}` : ""}
          </div>
        )}
        <div ref={logEnd} />
      </section>

      <footer>
        <textarea
          ref={input}
          rows={1}
          value={text}
          placeholder={busy ? "Tell it something new…" : hearing ? "Listening…" : "What should I do?"}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          disabled={status === "starting"}
          autoFocus
        />
        <button
          className={`mic ${recording ? "rec" : ""} ${hearing ? "hearing" : ""}`}
          title="Hold to talk"
          disabled={status === "error" || status === "starting"}
          onPointerDown={() => void startTalk()}
          onPointerUp={() => void endTalk()}
          onPointerLeave={() => void endTalk()}
          style={recording ? { boxShadow: `0 0 0 ${2 + Math.round(level * 14)}px rgba(255, 92, 92, 0.35)` } : undefined}
        >
          {hearing ? "…" : "🎙"}
        </button>
        {status === "paused" ? (
          // Paused for the user: they can hand control back, or end the run (review S2).
          <>
            <button className="primary" onClick={() => void api().resume()}>
              Resume
            </button>
            <button className="stop" onClick={stop}>
              Stop
            </button>
          </>
        ) : busy ? (
          <button className="stop" onClick={stop}>
            Stop
          </button>
        ) : (
          <button className="primary" onClick={send} disabled={!text.trim() || status === "error"}>
            Go
          </button>
        )}
      </footer>
    </div>
  );
}

function Marker({ frame, marker }: { frame: ViewFrame; marker: ViewMarker }) {
  const r = frame.region;
  const pos = (p: { x: number; y: number }) => ({ left: `${((p.x - r.x) / r.width) * 100}%`, top: `${((p.y - r.y) / r.height) * 100}%` });
  return (
    <>
      <div className="marker" style={pos(marker)} />
      {marker.to && <div className="marker to" style={pos(marker.to)} />}
    </>
  );
}
