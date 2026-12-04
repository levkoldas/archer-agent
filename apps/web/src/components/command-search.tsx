"use client";

import { lazy, Suspense, useEffect, useState } from "react";
import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

const CommandSearchDialog = lazy(() =>
  import("./command-search-dialog").then((module) => ({ default: module.CommandSearchDialog })),
);

/** Global conversation and command search, available from the shell or ⌘K/Ctrl+K. */
export function CommandSearch({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <Button
        variant="ghost"
        size={compact ? "icon" : "sm"}
        className={compact ? "shell-icon-button" : "text-muted-foreground gap-2"}
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Search conversations"
        title={compact ? "Search conversations (⌘K)" : undefined}
      >
        <SearchIcon className="size-4" />
        {compact ? (
          <span className="sr-only">Search conversations</span>
        ) : (
          <>
            Search conversations{" "}
            <kbd className="rounded-md border border-border/60 bg-card/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.03)]">
              ⌘K
            </kbd>
          </>
        )}
      </Button>
      <Suspense fallback={null}>{open && <CommandSearchDialog open={open} onOpenChange={setOpen} />}</Suspense>
    </>
  );
}
