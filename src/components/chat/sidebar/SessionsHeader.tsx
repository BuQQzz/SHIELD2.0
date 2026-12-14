import type { RefObject } from "react";
import { FolderPlus, Search, X } from "lucide-react";

/**
 * The row above the sidebar's sessions: their heading, or the search box
 * while searching, and the New project and Search buttons
 */
export function SessionsHeader({
  code,
  sessionCount,
  searchOpen,
  searchInput,
  searchRef,
  onSearch,
  onOpen,
  onClose,
  onNewProject,
}: {
  /** Code sessions, not chats */
  code: boolean;
  sessionCount: number;
  searchOpen: boolean;
  searchInput: string;
  searchRef: RefObject<HTMLInputElement | null>;
  onSearch: (value: string) => void;
  onOpen: () => void;
  onClose: () => void;
  onNewProject: () => void;
}) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-1 pl-5 pr-3">
      {searchOpen ? (
        <div className="relative flex-1">
          <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={searchRef}
            type="text"
            placeholder={code ? "Search sessions" : "Search chats"}
            value={searchInput}
            onChange={(e) => onSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && onClose()}
            className="h-7 w-full rounded-md bg-foreground/5 pl-7 pr-2 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-signal/60"
          />
        </div>
      ) : (
        <span
          className="flex-1 text-xs text-muted-foreground"
          title={`${sessionCount}`}
        >
          {code ? "Sessions" : "Chats"}
        </span>
      )}
      {!searchOpen && (
        <button
          onClick={onNewProject}
          title={
            code ? "New project: pick its folder" : "New project for chats"
          }
          className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </button>
      )}
      <button
        onClick={() => (searchOpen ? onClose() : onOpen())}
        title={
          searchOpen
            ? "Close search"
            : code
              ? "Search sessions"
              : "Search chats"
        }
        className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
      >
        {searchOpen ? (
          <X className="h-3.5 w-3.5" />
        ) : (
          <Search className="h-3.5 w-3.5" />
        )}
      </button>
    </div>
  );
}
