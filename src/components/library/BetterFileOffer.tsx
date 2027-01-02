import { formatModelSize } from "@/config/models";
import type { BetterFile } from "@/config/betterFile";

interface BetterFileOfferProps {
  better: BetterFile;
  downloading: boolean;
  onDownload: () => void;
  onCancel: () => void;
}

/** Under an installed model: the file made for this GPU, when it is not here */
export function BetterFileOffer({
  better,
  downloading,
  onDownload,
  onCancel,
}: BetterFileOfferProps) {
  return (
    <p className="mt-2 text-[12px] leading-snug text-muted-foreground">
      {better.faster
        ? "There is a faster version for your graphics card."
        : "There is a version that suits your graphics card better."}{" "}
      {downloading ? (
        <>
          Downloading. You can keep using the one you have.{" "}
          <button onClick={onCancel} className="text-signal hover:underline">
            Cancel
          </button>
        </>
      ) : (
        <button
          onClick={onDownload}
          title="The file you have stays. SHIELD uses the new one the next time the model loads."
          className="text-signal hover:underline"
        >
          Download ({formatModelSize(better.file.sizeBytes)})
        </button>
      )}
    </p>
  );
}
