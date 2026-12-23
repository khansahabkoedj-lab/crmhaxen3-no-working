import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square, Upload, CloudUpload, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { SkeletonListRows, Spinner, TopLoadingBar } from '../ui/LoadingState';
import type { MediaFile } from '../../types/crm';

export function VoiceMediaView() {
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('Founder Personal Intro Voice Note');
  const [uploading, setUploading] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  // Browser MediaRecorder state for original admin voice recording
  const [recording, setRecording] = useState(false);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadMedia() {
    setLoading(true);
    try {
      const list = await apiFetch<MediaFile[]>('/api/media');
      setMediaFiles(list);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadMedia();
  }, []);

  async function startRecording() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      const mr = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: 'audio/ogg' });
        setRecordedBlob(blob);
        setRecordedUrl(URL.createObjectURL(blob));
      };
      mr.start();
      recorderRef.current = mr;
      setRecording(true);
      setDurationSec(0);
      timerRef.current = window.setInterval(() => setDurationSec((s) => s + 1), 1000);
    } catch {
      setError('Microphone permission denied or unavailable in browser.');
    }
  }

  function stopRecording() {
    recorderRef.current?.stop();
    setRecording(false);
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  async function uploadAudioBlob(fileOrBlob: File | Blob, fileName: string, dur?: number) {
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.append('audio', fileOrBlob, fileName);
      fd.append('title', title || fileName);
      if (dur !== undefined) fd.append('duration_seconds', String(dur));

      const saved = await apiFetch<MediaFile>('/api/media/upload', {
        method: 'POST',
        body: fd,
      });
      setRecordedBlob(null);
      setRecordedUrl(null);
      setNotice(
        saved.meta_media_id
          ? `Original voice saved and uploaded to Meta Media API (ID: ${saved.meta_media_id}).`
          : 'Original voice recording saved. Connect Meta WhatsApp credentials to sync Media ID.'
      );
      await loadMedia();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audio upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadAudioBlob(file, file.name);
  }

  async function handleSyncToMeta(id: string) {
    setError(null);
    setNotice(null);
    setSyncingId(id);
    try {
      const updated = await apiFetch<MediaFile>(`/api/media/${id}/upload-meta`, {
        method: 'POST',
      });
      setNotice(`Synced to Meta Media API (ID: ${updated.meta_media_id}).`);
      await loadMedia();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload to Meta Media API.');
    } finally {
      setSyncingId(null);
    }
  }

  return (
    <div className="space-y-7">
      <TopLoadingBar active={uploading || (loading && mediaFiles.length > 0)} />

      {notice && (
        <div className="px-4 py-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="px-4 py-2.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 pb-7 border-b border-slate-200/80 dark:border-slate-800/80">
        {/* Record Original Admin Voice */}
        <div className="lg:pr-8 lg:border-r border-slate-200/80 dark:border-slate-800/80 space-y-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">
              Record Original Administrator Voice
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Your original voice recording is preserved unmodified—never cloned or altered. Recorded audio can be attached to WhatsApp campaigns and live replies.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Recording Title
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-colors"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {!recording ? (
              <button
                type="button"
                onClick={() => void startRecording()}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium transition-colors"
              >
                <Mic className="w-4 h-4" />
                <span>Start Recording</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={stopRecording}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium transition-colors"
              >
                <Square className="w-4 h-4" />
                <span>Stop Recording ({durationSec}s)</span>
              </button>
            )}

            {recordedBlob && recordedUrl && (
              <button
                type="button"
                disabled={uploading}
                onClick={() => void uploadAudioBlob(recordedBlob, 'admin-voice.ogg', durationSec)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium disabled:opacity-60 transition-opacity"
              >
                {uploading ? <Spinner className="w-4 h-4" /> : <CloudUpload className="w-4 h-4" />}
                <span>{uploading ? 'Uploading...' : 'Save & Upload to Meta'}</span>
              </button>
            )}
          </div>

          {recordedUrl && (
            <div className="pt-2">
              <audio controls src={recordedUrl} className="w-full h-10" />
            </div>
          )}
        </div>

        {/* Upload Pre-recorded Audio */}
        <div className="space-y-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">
              Upload Audio File (.ogg, .mp3, .m4a, .aac)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Uploads directly to server / Supabase Storage and registers with Meta&apos;s official WhatsApp Media API.
            </p>
          </div>

          <label className="flex flex-col items-center justify-center border border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-8 cursor-pointer hover:bg-slate-50/80 dark:hover:bg-slate-900/50 transition-colors">
            {uploading ? (
              <Spinner className="w-6 h-6 text-emerald-600 mb-2" />
            ) : (
              <Upload className="w-6 h-6 text-slate-400 mb-2" />
            )}
            <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
              {uploading ? 'Uploading audio...' : 'Choose an audio file from your computer'}
            </span>
            <span className="text-[11px] text-slate-400 mt-1">
              Max 16 MB · WhatsApp supported audio formats
            </span>
            <input
              type="file"
              accept="audio/*"
              disabled={uploading}
              onChange={(e) => void handleFileSelect(e)}
              className="hidden"
            />
          </label>
        </div>
      </div>

      {/* Library */}
      <div>
        <div className="pb-3 border-b border-slate-200/80 dark:border-slate-800/80">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-50">
            Saved Voice &amp; Audio Library
          </h3>
        </div>
        {loading && mediaFiles.length === 0 ? (
          <SkeletonListRows rows={3} />
        ) : mediaFiles.length === 0 ? (
          <div className="py-8 text-xs text-slate-500 dark:text-slate-400">
            No voice recordings uploaded yet. Record or upload an audio file above.
          </div>
        ) : (
          <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
            {mediaFiles.map((m) => (
              <div
                key={m.id}
                className="py-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {m.title}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                    {m.file_name} · {(m.file_size_bytes / 1024).toFixed(1)} KB ·{' '}
                    {m.meta_media_id ? `Meta Media ID: ${m.meta_media_id}` : 'Not synced to Meta yet'}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <audio controls src={m.public_url} className="h-9" />
                  {m.meta_media_id ? (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="w-4 h-4" /> Meta Ready
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={syncingId === m.id}
                      onClick={() => void handleSyncToMeta(m.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200/80 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 disabled:opacity-60 transition-colors"
                    >
                      {syncingId === m.id && <Spinner className="w-3.5 h-3.5" />}
                      <span>{syncingId === m.id ? 'Syncing...' : 'Upload to Meta Media API'}</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
