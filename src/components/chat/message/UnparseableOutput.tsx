/** A reply that was a tool call SHIELD could not read: its raw text */
export function UnparseableOutput({ rawContent }: { rawContent: string }) {
  return (
    <div className="flex justify-start">
      <div className="max-w-[85%] rounded-md border border-dashed border-border/70 bg-muted/20 px-3 py-2">
        <p className="mb-1 text-xs text-muted-foreground">
          The model replied with a tool call SHIELD could not read, so nothing
          ran. Raw output:
        </p>
        <pre className="max-h-48 overflow-auto text-xs whitespace-pre-wrap text-muted-foreground/80">
          {rawContent.trim()}
        </pre>
      </div>
    </div>
  );
}
