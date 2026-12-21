import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Mic, Square, X } from "lucide-react";
import { MAX_MESSAGE_CHARS } from "@requena-bots/shared";
import type { Workspace } from "./useWorkspace.js";
import { useDictation } from "./voice/useVoice.js";

export async function voiceHint(api: Pick<NonNullable<Workspace["api"]>, "voiceStatus"> | null, call: boolean) {
  if (!api) return "Connect to your Mac in Settings to use voice.";
  const status = await api.voiceStatus().catch(() => null);
  if (!status) return "Check the connection to your Mac and try again.";
  const missing = [];
  if (!status.transcription.ready) missing.push("Whisper");
  if (call && !status.speech.ready) missing.push("VOICEVOX");
  return missing.length ? "Set up " + missing.join(" and ") + " on your Mac to use " + (call ? "calls." : "dictation.") : "";
}

export function VoiceMeter({ level }: { level: number }) {
  const volume = Math.min(1, Math.sqrt(level / 0.25));
  return (
    <span className="voice-meter" aria-hidden="true">
      {[8, 14, 20, 12, 17, 10, 6].map((height) => (
        <i key={height} style={{ height: 3 + volume * height }} />
      ))}
    </span>
  );
}

function RecordingMeter({ mic }: { mic: ReturnType<typeof useDictation> }) {
  const [level, setLevel] = useState(mic.level);
  useEffect(() => {
    const timer = window.setInterval(() => setLevel(mic.level), 80);
    return () => window.clearInterval(timer);
  }, [mic]);
  return <VoiceMeter level={level} />;
}

export function insertTranscript(draft: string, text: string, start: number, end: number) {
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const prefix = before && !/\s$/.test(before) ? " " : "";
  const suffix = after && !/^[\s.,!?;:]/.test(after) ? " " : "";
  const value = before + prefix + text + suffix + after;
  return value.length > MAX_MESSAGE_CHARS ? null : { value, caret: value.length - after.length };
}

export function Dictation({
  workspace, disabled, inert, onActive, insert
}: {
  workspace: Workspace;
  inert: boolean;
  disabled: boolean;
  onActive: (active: boolean) => void;
  insert: (text: string) => boolean;
}) {
  const mic = useDictation(workspace);
  const [opening, setOpening] = useState(false);
  const [hint, setHint] = useState("");
  const [dismissed, dismiss] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      onActive(false);
    };
  }, [onActive]);
  async function toggle() {
    dismiss(false);
    setHint("");
    if (mic.recording) {
      const text = await mic.stop();
      if (!alive.current) return;
      if (!text) setHint("No speech detected. Try again.");
      else if (!insert(text)) setHint("Your draft is too long. Shorten it and try again.");
      onActive(false);
      return;
    }
    onActive(true);
    setOpening(true);
    const problem = await voiceHint(workspace.api, false);
    if (!alive.current) return;
    if (problem) {
      setHint(problem);
      onActive(false);
    } else {
      await mic.start();
      if (!alive.current) mic.cancel();
    }
    setOpening(false);
  }
  useEffect(() => {
    if (!opening && mic.error) onActive(false);
  }, [opening, mic.error, onActive]);
  useEffect(() => {
    if (inert) dismiss(true);
  }, [inert]);
  const pending = opening || mic.transcribing;
  const label = opening ? "Opening microphone…" : mic.transcribing ? "Transcribing…" :
    mic.recording ? "Stop dictation" : "Dictate message";
  const issue = !dismissed && !pending && !mic.recording && (mic.error || hint);
  return (
    <>
      {(mic.recording || pending || issue) && (
        <div className="dictation-status">
          {mic.recording && <RecordingMeter mic={mic} />}
          <span role={issue ? "alert" : "status"}>{issue || (mic.recording ? "Recording" : label)}</span>
          {!pending && (
            <button type="button" className="icon" aria-label={issue ? "Dismiss" : "Cancel dictation"}
              onClick={() => {
                if (mic.recording) mic.cancel();
                onActive(false);
                dismiss(true);
              }}>
              <X />
            </button>
          )}
        </div>
      )}
      <button type="button" className="icon dictate" aria-label={label} title={label} inert={inert}
        aria-pressed={mic.recording} disabled={disabled || pending} onClick={toggle}>
        {pending ? <LoaderCircle /> : mic.recording ? <Square fill="currentColor" /> : <Mic />}
      </button>
    </>
  );
}
