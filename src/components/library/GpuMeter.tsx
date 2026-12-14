/** How much of the GPU a model fills */

import { formatModelSize } from "@/config/models";
import { cn } from "@/lib/utils";

/**
 * How much of the GPU the model file takes. Past 100% the rest runs from
 * system RAM - fine for mixture-of-experts models, slower for dense ones.
 */
export function GpuMeter({
  sizeBytes,
  vramGB,
}: {
  sizeBytes: number;
  vramGB: number | null;
}) {
  if (vramGB == null) {
    return (
      <span className="font-instrument text-xs text-muted-foreground">
        {formatModelSize(sizeBytes)}
      </span>
    );
  }
  const ratio = sizeBytes / (vramGB * 2 ** 30);
  const tone =
    ratio <= 0.8
      ? "fits"
      : ratio <= 1
        ? "tight"
        : ratio <= 1.8
          ? "split"
          : "over";
  const label = {
    fits: "Fits on GPU",
    tight: "Just fits",
    split: "Part in RAM",
    over: "Mostly in RAM",
  }[tone];

  return (
    <div className="w-36" title={`${Math.round(ratio * 100)}% of GPU memory`}>
      <div className="flex items-baseline justify-between">
        <span className="font-instrument text-xs">
          {formatModelSize(sizeBytes)}
        </span>
        <span
          className={cn(
            "text-[10px]",
            tone === "fits" && "text-signal",
            tone === "tight" && "text-muted-foreground",
            (tone === "split" || tone === "over") && "text-amber-500"
          )}
        >
          {label}
        </span>
      </div>
      <div className="relative mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full",
            tone === "fits" && "bg-signal",
            tone === "tight" && "bg-muted-foreground",
            (tone === "split" || tone === "over") && "bg-amber-500"
          )}
          style={{ width: `${Math.min(ratio, 1) * 100}%` }}
        />
      </div>
    </div>
  );
}
