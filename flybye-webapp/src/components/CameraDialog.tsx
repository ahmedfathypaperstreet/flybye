import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Takes a photo with the computer's camera. Phones use their own camera app. */
const CameraDialog = ({ onPhoto, onClose }: { onPhoto: (photo: File) => void; onClose: () => void }) => {
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);

  // The camera is on only while there's no photo to look at.
  useEffect(() => {
    if (photo) return;
    let stream: MediaStream | null = null;
    let closed = false;
    const stop = () => stream?.getTracks().forEach((t) => t.stop());
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera support");
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (closed) return stop();
        if (video.current) video.current.srcObject = stream;
      } catch (error) {
        if (closed) return;
        setProblem(
          (error as Error).name === "NotAllowedError"
            ? "FlyBye isn't allowed to use your camera. Allow it in your browser's settings for this site, or choose a file instead."
            : "We couldn't start a camera. Check that it's connected and not in use, or choose a file instead.",
        );
      }
    })();
    return () => {
      closed = true;
      stop();
    };
  }, [photo]);

  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo.url);
  }, [photo]);

  const take = () => {
    const from = video.current!;
    const canvas = document.createElement("canvas");
    canvas.width = from.videoWidth;
    canvas.height = from.videoHeight;
    canvas.getContext("2d")!.drawImage(from, 0, 0);
    canvas.toBlob((blob) => {
      if (!blob) return;
      setReady(false);
      setPhoto({ file: new File([blob], "id-photo.jpg", { type: "image/jpeg" }), url: URL.createObjectURL(blob) });
    }, "image/jpeg", 0.92);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[95vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Take a photo of your ID</DialogTitle>
          <DialogDescription>
            {photo ? "Is every word easy to read?" : "Hold it flat and close, with good light and no glare."}
          </DialogDescription>
        </DialogHeader>

        {problem ? (
          <p role="alert" className="rounded-xl bg-secondary p-6 text-sm text-center">{problem}</p>
        ) : photo ? (
          <img src={photo.url} alt="Your ID, as photographed" className="w-full rounded-xl" />
        ) : (
          <div className="relative overflow-hidden rounded-xl bg-secondary">
            <video
              ref={video}
              autoPlay
              playsInline
              muted
              aria-label="Camera"
              onLoadedData={() => setReady(true)}
              className="aspect-video w-full object-contain"
            />
            {!ready && (
              <Loader2 className="absolute inset-0 m-auto h-6 w-6 animate-spin text-primary" aria-label="Starting the camera" />
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          {problem ? (
            <Button variant="outline" onClick={onClose}>Close</Button>
          ) : photo ? (
            <>
              <Button variant="outline" onClick={() => setPhoto(null)}>Retake</Button>
              <Button onClick={() => onPhoto(photo.file)}>Use this photo</Button>
            </>
          ) : (
            <Button disabled={!ready} onClick={take}>Take photo</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default CameraDialog;
