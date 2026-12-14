import { formatTokens } from "@/lib/format";
import { costTitle, formatCost } from "@/services/remote/cost";
import type { GenerationStats } from "@/types/electron";
import { ServedBadge } from "../ServedBadge";

/** Speed, length, time and cost of a reply, under it */
export function ReplyStats({ stats }: { stats: GenerationStats }) {
  return (
    <span
      className="ml-1 flex items-center gap-1"
      title={`${stats.outputTokens} tokens in ${(stats.durationMs / 1000).toFixed(1)}s, generated at ${stats.tokensPerSecond.toFixed(1)} tokens per second`}
    >
      {stats.servedBy && <ServedBadge servedBy={stats.servedBy} />}
      {stats.tokensPerSecond.toFixed(1)} tok/s ·{" "}
      {formatTokens(stats.outputTokens)} tok ·{" "}
      {(stats.durationMs / 1000).toFixed(1)}s
      {stats.cost !== undefined && (
        <span title={costTitle("This reply", stats.cost, stats.listedCost)}>
          · {formatCost(stats.cost)}
        </span>
      )}
    </span>
  );
}
