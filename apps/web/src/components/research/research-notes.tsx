"use client";

import { useState } from "react";
import type { EquityNote, ResearchSourceRef } from "@robinhood-agent/shared";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type NoteDraft = { id?: string; title: string; body: string; sourceIds: string[]; chunkIds: string[] };
const emptyDraft: NoteDraft = { title: "", body: "", sourceIds: [], chunkIds: [] };

export function ResearchNotes({
  securityId,
  initialNotes,
  sources,
  initialCitation,
}: {
  securityId: string;
  initialNotes: EquityNote[];
  sources: ResearchSourceRef[];
  initialCitation?: { sourceId?: string; chunkId?: string };
}) {
  const [notes, setNotes] = useState(initialNotes);
  const [draft, setDraft] = useState<NoteDraft>({
    ...emptyDraft,
    sourceIds: initialCitation?.sourceId ? [initialCitation.sourceId] : [],
    chunkIds: initialCitation?.chunkId ? [initialCitation.chunkId] : [],
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function edit(note: EquityNote) {
    setDraft({ id: note.id, title: note.title, body: note.body, sourceIds: note.sourceIds, chunkIds: note.chunkIds });
  }
  async function save() {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(draft.id ? `/api/equity-research/notes/${draft.id}` : "/api/equity-research/notes", {
        method: draft.id ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          securityId,
          title: draft.title,
          body: draft.body,
          sourceIds: draft.sourceIds,
          chunkIds: draft.chunkIds,
        }),
      });
      if (!response.ok) throw new Error("The note could not be saved.");
      const result = (await response.json()) as { id: string };
      const next: EquityNote = {
        id: result.id,
        securityId,
        title: draft.title.trim(),
        body: draft.body.trim(),
        sourceIds: draft.sourceIds,
        chunkIds: draft.chunkIds,
        updatedAt: new Date().toISOString(),
      };
      setNotes((current) => [next, ...current.filter((note) => note.id !== next.id)]);
      setDraft(emptyDraft);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The note could not be saved.");
    } finally {
      setSaving(false);
    }
  }
  async function remove(id: string) {
    const response = await fetch(`/api/equity-research/notes/${id}`, { method: "DELETE" });
    if (response.ok) {
      setNotes((current) => current.filter((note) => note.id !== id));
      if (draft.id === id) setDraft(emptyDraft);
    } else setError("The note could not be deleted.");
  }
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)]">
      <section className="border-border/55 bg-card/40 rounded-xl border p-4">
        <h2 className="text-sm font-semibold">{draft.id ? "Edit research note" : "New research note"}</h2>
        <p className="text-muted-foreground mt-1 text-xs">
          Notes are private to your account. Text is rendered as plain text; source versions remain attached after
          restatements.
        </p>
        <div className="mt-4 space-y-3">
          <label className="block">
            <span className="text-xs font-medium">Title</span>
            <input
              value={draft.title}
              maxLength={200}
              onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
              className="border-input bg-background mt-1 h-9 w-full rounded-lg border px-3 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium">Note</span>
            <Textarea
              value={draft.body}
              maxLength={50_000}
              rows={10}
              onChange={(event) => setDraft((current) => ({ ...current, body: event.target.value }))}
              className="mt-1"
            />
          </label>
          {sources.length ? (
            <fieldset>
              <legend className="text-xs font-medium">Attach citations</legend>
              <div className="border-border/45 mt-2 max-h-36 space-y-1 overflow-y-auto rounded-lg border p-2">
                {sources.map((source) => (
                  <label key={source.id} className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={draft.sourceIds.includes(source.id)}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          sourceIds: event.target.checked
                            ? [...current.sourceIds, source.id]
                            : current.sourceIds.filter((id) => id !== source.id),
                        }))
                      }
                    />
                    <span>
                      {source.label}
                      <span className="text-muted-foreground block text-[0.65rem]">
                        {source.provider} · {source.asOf ?? source.retrievedAt}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          {draft.chunkIds.length ? (
            <div className="border-primary/25 bg-primary/5 rounded-lg border p-2 text-[0.68rem]">
              <span className="font-medium">Attached filing section</span>
              <span className="text-muted-foreground ml-2 break-all">{draft.chunkIds.join(", ")}</span>
              <button
                type="button"
                className="text-primary ml-2 hover:underline"
                onClick={() => setDraft((current) => ({ ...current, chunkIds: [] }))}
              >
                Remove
              </button>
            </div>
          ) : null}
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={saving || !draft.title.trim()} onClick={() => void save()}>
              {saving ? "Saving…" : "Save note"}
            </Button>
            {draft.id ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => setDraft(emptyDraft)}>
                Cancel
              </Button>
            ) : null}
          </div>
          {error ? (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          ) : null}
        </div>
      </section>
      <section aria-labelledby="saved-notes-heading">
        <h2 id="saved-notes-heading" className="mb-2 px-1 text-sm font-semibold">
          Saved notes
        </h2>
        {notes.length === 0 ? (
          <div className="border-border/55 text-muted-foreground rounded-xl border border-dashed p-10 text-center text-sm">
            No notes for this security yet.
          </div>
        ) : (
          <div className="space-y-3">
            {notes.map((note) => (
              <article key={note.id} className="border-border/55 bg-card/40 rounded-xl border p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold">{note.title}</h3>
                    <p className="text-muted-foreground mt-1 text-[0.68rem]">
                      Updated {new Date(note.updatedAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className="text-primary text-xs hover:underline" onClick={() => edit(note)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="text-destructive text-xs hover:underline"
                      onClick={() => void remove(note.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
                <p className="text-muted-foreground mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed">
                  {note.body}
                </p>
                {note.sourceIds.length ? (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {note.sourceIds.map((sourceId) => {
                      const source = sources.find((candidate) => candidate.id === sourceId);
                      return source?.url ? (
                        <a
                          key={sourceId}
                          href={source.url}
                          target="_blank"
                          rel="noreferrer"
                          className="border-primary/25 text-primary rounded border px-2 py-1 text-[0.65rem] hover:underline"
                        >
                          {source.label}
                        </a>
                      ) : (
                        <span
                          key={sourceId}
                          className="border-border/45 text-muted-foreground rounded border px-2 py-1 text-[0.65rem]"
                        >
                          Archived source {sourceId}
                        </span>
                      );
                    })}
                  </div>
                ) : null}
                {note.chunkIds.length ? (
                  <p className="text-primary/80 mt-2 break-all text-[0.65rem]">
                    Pinned filing sections: {note.chunkIds.join(", ")}
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
