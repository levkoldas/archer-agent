"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";

function errorMessage(body: unknown): string {
  if (!body || typeof body !== "object") return "The filing content request could not be queued.";
  const record = body as Record<string, unknown>;
  if (typeof record["message"] === "string") return record["message"];
  const error = record["error"];
  if (typeof error === "string") return error;
  return error && typeof error === "object" && typeof (error as Record<string, unknown>)["message"] === "string"
    ? String((error as Record<string, unknown>)["message"])
    : "The filing content request could not be queued.";
}

export function ResearchFilingContentRequest({
  securityId,
  accession,
  contentState,
  supported,
}: {
  securityId: string;
  accession: string;
  contentState: "metadata_only" | "queued" | "available" | "failed" | "too_large";
  supported: boolean;
}) {
  const router = useRouter();
  const [requesting, setRequesting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pendingJob, setPendingJob] = useState<string | null | undefined>(undefined);
  const path = `/api/equity-research/securities/${encodeURIComponent(securityId)}/filings/${encodeURIComponent(accession)}/content`;
  const pending = contentState === "queued" || (contentState === "metadata_only" && pendingJob !== undefined);

  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    let jobId = pendingJob;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const url = jobId ? `${path}?jobId=${encodeURIComponent(jobId)}` : path;
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        const body: unknown = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || !body || typeof body !== "object" || !("status" in body)) {
          throw new Error("Filing content status request failed");
        }
        if (body.status === "queued") {
          if ("jobId" in body && typeof body.jobId === "string") jobId = body.jobId;
          const seconds = Number(response.headers.get("retry-after"));
          timer = setTimeout(() => void poll(), Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : 15_000);
          return;
        }
        setPendingJob(undefined);
        setMessage(
          body.status === "available" ? null
            : body.status === "paused" ? "SEC ingestion was paused before the request ran."
            : body.status === "too_large" ? "The filing exceeded the configured extraction limit."
            : body.status === "failed" ? "Filing content processing failed. Contact an operator if the issue persists."
            : "No filing content job is running.",
        );
        router.refresh();
      } catch (error) {
        if (controller.signal.aborted) return;
        setMessage(error instanceof Error && error.message === "Filing content status request failed"
          ? "Could not check filing content status. Still waiting for an update."
          : "The filing content status service is unavailable. Still waiting for an update.");
        timer = setTimeout(() => void poll(), 15_000);
      }
    }
    timer = setTimeout(() => void poll(), 15_000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, pending, pendingJob, router]);

  if (contentState === "available") return null;

  const disabledReason = !supported
    ? "This filing form is metadata-only under the document policy."
    : contentState === "too_large"
      ? "This document exceeded the configured extraction limit."
      : contentState === "failed"
        ? "A terminal extraction error requires operator review."
        : null;

  async function requestContent(): Promise<void> {
    setRequesting(true);
    setMessage(null);
    try {
      const response = await fetch(path, { method: "POST" });
      const body: unknown = await response.json();
      if (!response.ok) {
        setMessage(errorMessage(body));
        return;
      }
      if (!body || typeof body !== "object" || !("status" in body)) {
        throw new Error("Filing content response did not include a status");
      }
      if (body.status === "available") {
        router.refresh();
      } else if (body.status === "queued") {
        setPendingJob("jobId" in body && typeof body.jobId === "string" ? body.jobId : null);
        setMessage("Sanitized filing content is queued.");
      } else {
        throw new Error("Filing content response had an unexpected status");
      }
    } catch {
      setMessage("The filing content request service is unavailable.");
    } finally {
      setRequesting(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={requesting || pending || Boolean(disabledReason)}
        title={disabledReason ?? undefined}
        onClick={() => void requestContent()}
      >
        {requesting || pending ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : (
          <Download className="size-3.5" />
        )}
        {pending ? "Content processing" : "Request sanitized content"}
      </Button>
      {disabledReason ? <span className="max-w-sm text-[0.65rem] text-muted-foreground">{disabledReason}</span> : null}
      {message ? (
        <span role="status" aria-live="polite" className="max-w-md text-[0.65rem] text-muted-foreground">
          {message}
        </span>
      ) : null}
    </div>
  );
}
