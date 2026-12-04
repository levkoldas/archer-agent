"use client";

import { RefreshCw, Trash2 } from "lucide-react";
import { useRef } from "react";
import { apiErrorMessage, useQueryKeys, useApiMutation, useApiQuery } from "@/lib/api";
import { formatDateTime } from "@/lib/datetime";

type SessionRow = {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  expiresAt: string;
  current: boolean;
};

function deviceLabel(userAgent?: string | null): string {
  if (!userAgent) return "Unknown device";

  const device = /iPhone/i.test(userAgent)
    ? "iPhone"
    : /iPad/i.test(userAgent)
      ? "iPad"
      : /Android/i.test(userAgent)
        ? "Android device"
        : /Windows/i.test(userAgent)
          ? "Windows"
          : /Macintosh|Mac OS X/i.test(userAgent)
            ? "Mac"
            : /Linux/i.test(userAgent)
              ? "Linux device"
              : "Device";
  const browser = /Edg\//i.test(userAgent)
    ? "Edge"
    : /Firefox\//i.test(userAgent)
      ? "Firefox"
      : /Chrome\//i.test(userAgent)
        ? "Chrome"
        : /Safari\//i.test(userAgent)
          ? "Safari"
          : null;

  return browser ? `${browser} on ${device}` : device;
}

export function SecuritySessions() {
  const queryKeys = useQueryKeys();
  const revoking = useRef(false);
  const sessionsQuery = useApiQuery<{ sessions: SessionRow[] }>(
    queryKeys.sessions,
    "/api/settings/security/sessions",
    { staleTime: 30_000 },
  );
  const sessions = sessionsQuery.data?.sessions ?? [];

  const revokeMutation = useApiMutation<{ revoked: boolean }, string>(
    (sessionId) => `/api/settings/security/sessions/${encodeURIComponent(sessionId)}`,
    "DELETE",
    {
      invalidates: [],
      onSuccess: async () => { await sessionsQuery.refetch(); },
      onSettled: () => { revoking.current = false; },
    },
  );

  function revoke(sessionId: string) {
    if (revoking.current || sessionsQuery.isError) return;
    if (!window.confirm("Revoke this session? The signed-in device will be signed out.")) return;
    revoking.current = true;
    revokeMutation.mutate(sessionId);
  }

  return (
    <article className="data-panel" id="security-sessions">
      <div className="panel-heading">
        <span>Active sessions</span>
        <button className="text-button" onClick={() => void sessionsQuery.refetch()} type="button"
          disabled={sessionsQuery.isFetching || revokeMutation.isPending}>
          <RefreshCw size={13} />
          Refresh
        </button>
      </div>
      {sessionsQuery.isError && (
        <p role="alert" className="inline-notice">{apiErrorMessage(sessionsQuery.error, "Unable to load active sessions.")}</p>
      )}
      {revokeMutation.isError && <p role="alert" className="inline-notice">{apiErrorMessage(revokeMutation.error, "Unable to revoke this session.")}</p>}
      <div className="table-scroll">
        <table className="financial-table">
          <thead>
            <tr>
              <th>Device</th>
              <th>IP</th>
              <th>Signed in</th>
              <th>Expires</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sessions.map((session) => (
              <tr key={session.id}>
                <td>{deviceLabel(session.userAgent)}</td>
                <td>{session.ipAddress ?? "—"}</td>
                <td>{formatDateTime(session.createdAt)}</td>
                <td>{formatDateTime(session.expiresAt)}</td>
                <td>
                  {session.current ? "This device" : (
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => revoke(session.id)}
                      disabled={revokeMutation.isPending || sessionsQuery.isError}
                    >
                      <Trash2 size={13} />
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {sessionsQuery.isPending ? (
              <tr><td colSpan={5} role="status">Loading active sessions…</td></tr>
            ) : sessionsQuery.isSuccess && sessions.length === 0 ? (
              <tr><td colSpan={5}>No active sessions.</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <p className="metric-detail">Use passkeys and two-factor authentication to protect access to your account.</p>
    </article>
  );
}
