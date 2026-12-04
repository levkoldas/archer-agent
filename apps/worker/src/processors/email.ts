import { UnrecoverableError, type Job } from "bullmq";
import nodemailer, { type NodemailerError, type SMTPSentMessageInfo, type SMTPTransportOptions, type Transporter } from "nodemailer";
import { getEnv } from "@robinhood-agent/config";
import { deliverEmailJobSchema, jobNames, type DeliverEmailJob } from "@robinhood-agent/queue";
import { EMAIL_DELIVERY_MAX_ATTEMPTS, claimEmailMessageForDelivery, finishEmailDelivery } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "processor-email" });

type SmtpTransporter = Transporter<SMTPSentMessageInfo, SMTPTransportOptions>;
let transporter: SmtpTransporter | undefined;

function getTransporter(env: ReturnType<typeof getEnv>): SmtpTransporter {
  if (transporter) return transporter;
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    requireTLS: !env.SMTP_SECURE && (env.NODE_ENV === "production" || Boolean(env.SMTP_USER)),
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    socketCloseTimeout: 0,
    disableFileAccess: true,
    disableUrlAccess: true,
    maxRecipients: 1,
    ...(env.SMTP_USER && env.SMTP_PASSWORD ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } } : {}),
  });
  return transporter;
}

const deliveryTimeoutMs = 60_000;

type SmtpFailure = { status: "pending" | "failed" | "delivery_unknown"; error: string };

// Nodemailer normalizes the wire line endings; every continuation must carry
// the same code, and the final line must not be a continuation.
const completeReply = /^([245]\d{2})(?:-[^\r\n]*\n\1)*(?: [^\r\n]*)?$/;

function classifySmtpFailure(error: unknown): SmtpFailure {
  const smtp = error instanceof Error ? error as NodemailerError : undefined;
  const command = smtp?.command;
  const reply = smtp?.responseCode;
  const beforeData = command === "MAIL FROM" || command === "RCPT TO"
    || command === "EHLO" || command === "HELO" || command === "STARTTLS"
    || command?.startsWith("AUTH ") || smtp?.syscall === "connect" || smtp?.code === "EDNS"
    || smtp?.timeoutType === "CONNECT_TIMEOUT" || smtp?.timeoutType === "GREETING_TIMEOUT"
    || smtp?.timeoutType === "UPGRADE_TIMEOUT"
    || (command === "CONN" && (smtp?.code === "ETLS"
      || (smtp?.code === "EPROTOCOL" && smtp.message.startsWith("Invalid greeting. response="))))
    || (command === "DATA" && smtp?.code === "EENVELOPE");
  // An unterminated failure reply on disconnect is reported as CONN, not DATA.
  const negativeReply = reply !== undefined && reply >= 400 && reply <= 599
    && completeReply.test(smtp?.response ?? "");
  const dataRejected = command === "DATA" && smtp?.code === "EMESSAGE" && negativeReply;
  const localRejection = smtp?.code === "EMAXRECIPIENTS"
    || (command === "API" && smtp?.code === "EENVELOPE")
    || (command === "MAIL FROM" && smtp?.code === "EMESSAGE" && reply === undefined);
  const safeToRetry = beforeData || dataRejected;
  const status = localRejection || (safeToRetry && negativeReply && smtp?.permanent)
    ? "failed" : safeToRetry ? "pending" : "delivery_unknown";
  // Neither the raw reply nor the transport error message is safe to log.
  const detail = reply !== undefined && reply >= 100 && reply <= 599
    ? `reply ${reply}`
    : smtp?.code && /^[A-Z0-9_]{1,32}$/.test(smtp.code) ? smtp.code : "transport error";
  return {
    status,
    error: status === "delivery_unknown" ? `SMTP acceptance unknown: ${detail}` : `SMTP delivery failed: ${detail}`,
  };
}

/** Retry only when SMTP explicitly rejected the message or could not have received it. */
export async function processDeliverEmail(job: Job<DeliverEmailJob>): Promise<void> {
  const input = deliverEmailJobSchema.safeParse(job.data);
  if (job.name !== jobNames.deliverEmail || !input.success) {
    throw new UnrecoverableError("Invalid email delivery job; expected an ID-only payload");
  }
  const { messageId } = input.data;
  const env = getEnv();
  const transport = getTransporter(env);
  const smtpMessageId = `${messageId}@${new URL(env.APP_ORIGIN).hostname}`;
  const startedAt = Date.now();
  const monotonicStart = performance.now();
  const message = await claimEmailMessageForDelivery(messageId);
  if (!message) return;
  const { to, subject, text, attempt, remainingLifetimeMs } = message;
  // PostgreSQL owns the expiry clock. Subtract all time since requesting the
  // claim (including time before the database sampled it) as a conservative
  // allowance for response delays, worker pauses and clock skew.
  const elapsed = Math.max(Date.now() - startedAt, performance.now() - monotonicStart);
  const timeLeft = Math.floor(Math.min(remainingLifetimeMs, deliveryTimeoutMs) - elapsed);
  let failure: SmtpFailure | undefined;
  if (timeLeft <= 0) {
    failure = { status: "pending", error: "Email claim deadline elapsed before SMTP started" };
  } else {
    try {
      const info = await transport.sendMail({
        from: env.SMTP_FROM,
        to: [{ name: "", address: to }],
        subject,
        text,
        messageId: smtpMessageId,
        signal: AbortSignal.timeout(timeLeft),
      });
      // Nodemailer resolves on any final line starting with '2', including
      // malformed SMTP responses. Do not retry those or report them as sent.
      if (info.accepted.length !== 1 || info.rejected.length !== 0
        || !info.response.startsWith("2") || !completeReply.test(info.response)) {
        failure = { status: "delivery_unknown", error: "SMTP acceptance unknown: invalid acknowledgement" };
      }
    } catch (error) {
      failure = classifySmtpFailure(error);
    }
  }
  if (failure) {
    // Queue failures before a claim do not spend the durable delivery budget.
    const status = failure.status === "pending" && attempt >= EMAIL_DELIVERY_MAX_ATTEMPTS
      ? "failed" : failure.status;
    const recorded = await finishEmailDelivery(messageId, attempt, { ...failure, status }).catch((error: unknown) => {
      if (status === "pending") throw error;
      throw new UnrecoverableError(`Could not record ${status} email delivery outcome`);
    });
    if (recorded === "expired") return;
    if (!recorded) throw new UnrecoverableError("Email delivery claim is no longer current");
    if (recorded !== "pending") throw new UnrecoverableError(failure.error);
    throw new Error(failure.error);
  }
  // If this write fails, a sending/unknown row must never be retransmitted.
  const recorded = await finishEmailDelivery(messageId, attempt, { status: "sent" }).catch(() => {
    throw new UnrecoverableError("SMTP accepted email but delivery outcome could not be recorded");
  });
  if (recorded !== "sent") throw new UnrecoverableError("SMTP accepted email but its delivery claim is no longer current");
  log.info({ jobId: job.id, messageId }, "email delivered");
}
