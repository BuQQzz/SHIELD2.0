import { ShieldAlert } from "lucide-react";

/**
 * SHIELD's record under a reply (workLedger.recordNoteFor): a heading line,
 * then one line per edit. Small amber text in one block was hard to read.
 */
export function RecordNote({ note }: { note: string }) {
  const [heading, ...items] = note.split("\n");
  return (
    <div className="mt-2 rounded-md border border-amber-500/40 border-l-4 border-l-amber-500 bg-amber-500/10 px-3 py-2 text-sm text-foreground">
      <div className="flex items-start gap-2">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <p className="leading-snug">
          {heading?.replace(/^SHIELD's record:\s*/, "") ? (
            <>
              <span className="font-medium">SHIELD's record: </span>
              {heading.replace(/^SHIELD's record:\s*/, "")}
            </>
          ) : (
            heading
          )}
        </p>
      </div>
      {items.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 pl-6 text-[13px] text-muted-foreground">
          {items.map((item) => (
            <li key={item} className="break-words">
              {item.replace(/^-\s*/, "")}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
