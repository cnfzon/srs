import React, { useEffect, useRef } from 'react';

interface Props {
  stream: MediaStream | null;
  simulated: boolean;
}

export const LiveCamera: React.FC<Props> = ({ stream, simulated }) => {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
      videoRef.current.play().catch((err) => console.warn('自動播放受限:', err));
    }
  }, [stream]);

  return (
    <div className="relative w-full aspect-video bg-slate-900 rounded-xl overflow-hidden border-2 border-slate-700 flex items-center justify-center">
      {stream ? (
        <>
          <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-contain" />
          <div className="absolute top-4 left-4 flex items-center gap-2">
            <span className="h-3 w-3 rounded-full bg-red-500 animate-pulse" />
            <span className="text-xs text-white bg-black/50 px-2 py-1 rounded">即時影像</span>
          </div>
        </>
      ) : (
        <p className="text-slate-500">{simulated ? '模擬模式沒有影像' : '目前沒有影像'}</p>
      )}
    </div>
  );
};
