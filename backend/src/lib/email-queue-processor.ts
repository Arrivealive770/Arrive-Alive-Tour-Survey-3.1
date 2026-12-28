import { prisma } from "../prisma";
import { emailService, type SendEmailResult } from "./email-service";
import { scrubPledgeAfterSend } from "./pledge-privacy";
import { holdPledgeEmails } from "./failover/status";
import type { EmailQueue } from "@prisma/client";

export interface ProcessResult {
  processed: number;
  sent: number;
  failed: number;
  errors: string[];
}

/** Something that stops every email, not just one. Shown on the Email tab. */
export interface SendingProblem {
  message: string;
  since: string;
  nextTryAt: string;
}

const SWEEP_EVERY_MS = 30_000;
const BATCH_SIZE = 10;

// While sending is down for everybody: wait this long before trying again,
// twice as long each time after that, up to the maximum.
const PAUSE_FIRST_MS = 30_000;
const PAUSE_MAX_MS = 5 * 60_000;

/** Between tries of a single email that was itself refused. */
const RETRY_EMAIL_AFTER_MS = 60_000;

/**
 * Sends the queued pledge emails.
 *
 * Two kinds of failure are treated very differently (see SendFailureKind):
 *
 *   - Sending is down for everyone. No try is used up, and everything waits
 *     and goes out by itself once it clears. Counting these as tries gave up on
 *     every guest after 90 seconds without internet.
 *   - One email is refused. It gets `maxAttempts` tries and is then marked
 *     failed, with the reason, for the office to see. The rest carry on.
 *
 * The least recently tried goes first (`processedAt`), so an email that keeps
 * failing never holds up the ones behind it.
 */
class EmailQueueProcessor {
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private sweep: Promise<ProcessResult> | null = null;

  private lastSentAt = 0;
  private problem: { message: string; since: Date } | null = null;
  private pauseMs = 0;
  private pausedUntil = 0;

  /**
   * True when the 30-second sweep is actually running. False means queued
   * pledge emails are sitting still — which is what happens when the server
   * booted without an email key.
   */
  get running(): boolean {
    return this.intervalId !== null;
  }

  /** What is holding all email up right now, or null when nothing is. */
  get sendingProblem(): SendingProblem | null {
    if (!this.problem) return null;
    return {
      message: this.problem.message,
      since: this.problem.since.toISOString(),
      nextTryAt: new Date(this.pausedUntil).toISOString(),
    };
  }

  /**
   * Start the queue processor
   */
  start(): void {
    if (this.running) {
      console.log("EmailQueueProcessor is already running");
      return;
    }

    if (!emailService.isConfigured()) {
      console.log("EmailQueueProcessor not started - email service not configured");
      return;
    }

    console.log(`EmailQueueProcessor started (processing every ${SWEEP_EVERY_MS / 1000}s)`);
    void this.processQueue();
    this.intervalId = setInterval(() => void this.processQueue(), SWEEP_EVERY_MS);
  }

  /**
   * Stop the queue processor
   */
  stop(): void {
    if (!this.intervalId) return;
    clearInterval(this.intervalId);
    this.intervalId = null;
    console.log("EmailQueueProcessor stopped");
  }

  /**
   * Send everything that is due. Never throws.
   *
   * Only one sweep runs at a time and a second call joins it. Overlapping
   * sweeps picked up the same waiting emails, so whenever sending was slow
   * guests got their photo twice.
   *
   * `ignorePause` is for a person pressing a button: they may have just fixed
   * whatever was wrong.
   */
  processQueue(options: { ignorePause?: boolean } = {}): Promise<ProcessResult> {
    if (this.sweep) return this.sweep;
    if (!options.ignorePause && Date.now() < this.pausedUntil) {
      return Promise.resolve({ processed: 0, sent: 0, failed: 0, errors: [] });
    }
    this.sweep = this.runSweep().finally(() => {
      this.sweep = null;
    });
    return this.sweep;
  }

  private async runSweep(): Promise<ProcessResult> {
    const result: ProcessResult = { processed: 0, sent: 0, failed: 0, errors: [] };

    // Without a key nothing can go out, so leave everything waiting for one.
    if (!emailService.isConfigured()) return result;

    try {
      // The backup computer only sends while it is in charge, and the main
      // server waits while the backup is handing back. Otherwise both would
      // send the same queued email. See lib/failover/status.ts.
      if (await holdPledgeEmails()) return result;

      // Nothing else is sending, so a row still marked "processing" was cut
      // off by a restart. It used to stay that way for good.
      await prisma.emailQueue.updateMany({
        where: { status: "processing" },
        data: { status: "pending" },
      });

      while (!(await holdPledgeEmails())) {
        const due = await prisma.emailQueue.findMany({
          where: { status: "pending", scheduledAt: { lte: new Date() } },
          // Never tried (null) sorts first.
          orderBy: [{ processedAt: "asc" }, { scheduledAt: "asc" }],
          take: BATCH_SIZE,
        });
        if (due.length === 0) {
          this.clearProblem(); // Nothing is being held up.
          break;
        }

        console.log(`Processing ${due.length} pending emails`);
        for (const queueItem of due) {
          const outcome = await this.processEmail(queueItem);
          if (outcome === "gone") continue;
          result.processed++;
          if (outcome === "sent") {
            result.sent++;
          } else {
            result.failed++;
          }
          // The rest would only run into the same wall.
          if (outcome === "sending-down") return result;
        }
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      result.errors.push(errorMessage);
      console.error("Queue processing error:", errorMessage);
    } finally {
      if (result.processed > 0) {
        console.log(`Queue processing complete: ${result.sent} sent, ${result.failed} not sent`);
      }
    }

    return result;
  }

  private async processEmail(
    queueItem: EmailQueue
  ): Promise<"sent" | "refused" | "sending-down" | "gone"> {
    const claimed = await prisma.emailQueue.updateMany({
      where: { id: queueItem.id, status: "pending" },
      data: { status: "processing", processedAt: new Date() },
    });
    // Purged since the batch was read.
    if (claimed.count === 0) return "gone";

    const sendResult = await emailService.sendPledgeEmail({
      to: queueItem.toEmail,
      photoUrl: queueItem.photoUrl ?? undefined,
      // Changes when `scheduledAt` does, which is after every try the provider
      // turned down. A try cut off by a timeout or a restart keeps it.
      idempotencyKey: `pledge-${queueItem.id}-${queueItem.scheduledAt.getTime()}`,
    });

    if (sendResult.success) {
      this.lastSentAt = Date.now();
      this.clearProblem();
      await this.eraseDelivered(queueItem, sendResult.photoEmbedded);
      return "sent";
    }

    // A timeout or server error looks like an outage. If other emails have gone
    // out since this one last failed, it isn't one: it's this email.
    const othersGotThrough =
      !sendResult.refused &&
      queueItem.processedAt !== null &&
      this.lastSentAt > queueItem.processedAt.getTime();

    if (sendResult.failure === "service" && !othersGotThrough) {
      await this.pauseSending(queueItem, sendResult);
      return "sending-down";
    }
    await this.handleRefusal(queueItem, sendResult.error || "Unknown send error");
    return "refused";
  }

  /**
   * Delivered. Erase the participant's data straight away: the queue row
   * (holds a copy of the address), the address on the pledge, and the photo
   * itself when it was attached to the email rather than linked.
   */
  private async eraseDelivered(queueItem: EmailQueue, photoEmbedded: boolean): Promise<void> {
    try {
      const scrub = await scrubPledgeAfterSend({
        pledgeId: queueItem.pledgeId,
        emailQueueId: queueItem.id,
        photoUrl: queueItem.photoUrl,
        photoWasEmbedded: photoEmbedded,
      });
      console.log(
        `[EmailQueue] Delivered pledge ${queueItem.pledgeId}: address erased` +
          (scrub.photoDeleted ? ", photo deleted" : ", no photo to delete")
      );
    } catch (error) {
      // It has been delivered, so whatever went wrong while tidying up must not
      // put it back in the queue.
      console.error(`[EmailQueue] Delivered pledge ${queueItem.pledgeId}, but tidying up failed:`, error);
      await prisma.emailQueue.deleteMany({ where: { id: queueItem.id } });
    }
  }

  private clearProblem(): void {
    this.problem = null;
    this.pauseMs = 0;
    this.pausedUntil = 0;
  }

  /** Sending is down for everybody. Put this one back and wait. */
  private async pauseSending(queueItem: EmailQueue, sendResult: SendEmailResult): Promise<void> {
    const error = sendResult.error || "Unknown send error";
    this.pauseMs = Math.min(this.pauseMs ? this.pauseMs * 2 : PAUSE_FIRST_MS, PAUSE_MAX_MS);
    this.pausedUntil = Date.now() + this.pauseMs;
    this.problem = { message: error, since: this.problem?.since ?? new Date() };

    await prisma.emailQueue.updateMany({
      where: { id: queueItem.id },
      data: {
        status: "pending",
        lastError: error,
        ...(sendResult.refused && { scheduledAt: new Date() }),
      },
    });
    console.warn(
      `[EmailQueue] Emails can't go out right now, trying again in ${this.pauseMs / 1000}s: ${error}`
    );
  }

  /** This one email was refused. Try again shortly, then give up on it. */
  private async handleRefusal(queueItem: EmailQueue, error: string): Promise<void> {
    const attempts = queueItem.attempts + 1;
    const givingUp = attempts >= queueItem.maxAttempts;

    // updateMany: the event may have been purged while this was being sent.
    await prisma.emailQueue.updateMany({
      where: { id: queueItem.id },
      data: {
        attempts,
        lastError: error,
        status: givingUp ? "failed" : "pending",
        scheduledAt: new Date(Date.now() + RETRY_EMAIL_AFTER_MS),
      },
    });

    if (givingUp) {
      await prisma.pledge.updateMany({
        where: { id: queueItem.pledgeId },
        data: { emailStatus: "failed", emailError: error },
      });
      console.error(`[EmailQueue] Gave up on pledge ${queueItem.pledgeId} after ${attempts} tries: ${error}`);
    } else {
      console.warn(
        `[EmailQueue] Pledge ${queueItem.pledgeId} refused (try ${attempts} of ${queueItem.maxAttempts}): ${error}`
      );
    }
  }

  /** Put failed emails back in the queue: one, or all of them. Returns how many. */
  async retryFailed(queueId?: string): Promise<number> {
    const failed = { status: "failed", ...(queueId && { id: queueId }) };
    const [, requeued] = await prisma.$transaction([
      prisma.pledge.updateMany({
        where: { emailQueue: { some: failed } },
        data: { emailStatus: "queued", emailError: null },
      }),
      prisma.emailQueue.updateMany({
        where: failed,
        data: { status: "pending", attempts: 0, lastError: null, scheduledAt: new Date() },
      }),
    ]);
    return requeued.count;
  }
}

// Singleton instance
export const emailQueueProcessor = new EmailQueueProcessor();
