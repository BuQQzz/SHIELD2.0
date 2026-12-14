import {
  Blocks,
  Code2,
  Library,
  MessageSquare,
  type LucideIcon,
} from "lucide-react";
import { motion } from "framer-motion";
import type { AppView } from "@/stores/chat-store";
import { cn } from "@/lib/utils";

interface NavItem {
  view: AppView;
  label: string;
  icon: LucideIcon;
  soon?: boolean;
}

const NAV: NavItem[] = [
  { view: "chat", label: "Chat", icon: MessageSquare },
  { view: "code", label: "Code", icon: Code2 },
  { view: "library", label: "Model library", icon: Library },
  { view: "plugins", label: "Plugins", icon: Blocks },
];

/** The sidebar's views: Chat, Code, Model library, Plugins */
export function SidebarNav({
  collapsed,
  activeView,
  setActiveView,
}: {
  collapsed: boolean;
  activeView: AppView;
  setActiveView: (view: AppView) => void;
}) {
  return (
    <nav className="px-3 pb-3">
      <ul className="space-y-0.5">
        {NAV.map(({ view, label, icon: Icon, soon }) => {
          const active = activeView === view;
          return (
            <li key={view}>
              <button
                disabled={soon}
                onClick={() => setActiveView(view)}
                title={collapsed ? label : soon ? "Coming soon" : ""}
                className={cn(
                  "relative flex h-9 w-full items-center gap-3 rounded-lg text-sm transition-colors",
                  collapsed ? "justify-center" : "px-2.5",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
                  soon &&
                    "cursor-default opacity-50 hover:bg-transparent hover:text-muted-foreground"
                )}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-nav-active"
                    className="absolute inset-0 rounded-lg bg-panel shadow-raise"
                    transition={{
                      type: "spring",
                      stiffness: 500,
                      damping: 38,
                    }}
                  />
                )}
                <Icon
                  className={cn(
                    "relative h-4 w-4 shrink-0",
                    active && "text-signal"
                  )}
                />
                {!collapsed && (
                  <>
                    <span className="relative flex-1 text-left">{label}</span>
                    {soon && (
                      <span className="relative rounded border border-border/80 px-1 font-instrument text-[9px] uppercase tracking-wider">
                        Soon
                      </span>
                    )}
                  </>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
