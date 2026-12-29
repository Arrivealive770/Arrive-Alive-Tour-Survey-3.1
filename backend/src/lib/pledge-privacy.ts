import { unlink } from "fs/promises";
import { join } from "path";
import { prisma } from "../prisma";
import { deleteStoredFile, isUploadUrl } from "./file-storage";

/**
 * Participant-data deletion.
 *
 * Everything that erases a participant's email address or photo lives here so
 * there is exactly one implementation, used by:
 *   - the email queue processor, right after a photo is delivered
 *   - DELETE /api/photos/purge/:eventId and DELETE /api/pledges/purge/:eventId
 *   - the scheduled end-of-event purge (src/lib/event-purge.ts)
 *
 * Survey responses are never touched by anything in this file. They are
 * anonymous by construction (no link to a pledge exists) and are the one thing
 * the tour keeps.
 */

const UPLOADS_DIR = join(process.cwd(), "uploads");

/**
 * Delete a previously-uploaded file from storage.vibecodeapp.com.
 * Best-effort: logs but never throws, so a purge always runs to completion.
 */
export async function deleteFromRemoteStorage(fileUrl: string): Promise<void> {
  try {
    // storage.vibecodeapp.com URLs look like
    // https://storage.vibecodeapp.com/.../<fileId>/<filename>
    const match = fileUrl.match(/storage\.vibecodeapp\.com\/.*?\/([^/]+)\/[^/]+$/);
    const fileId = match?.[1];
    if (!fileId) return;
    await fetch(`https://storage.vibecodeapp.com/v1/files/${fileId}`, {
      method: "DELETE",
    });
  } catch (error) {
    console.error("[Privacy] Failed to delete remote file:", fileUrl, error);
  }
}

/**
 * Remove the image bytes for one photo: the original and the finished
 * (overlaid) copy. Never throws.
 *
 * Finished photos are written to local disk now, but events collected before
 * that change have a storage.vibecodeapp.com URL on file, so both are handled.
 * A purge that silently skipped either one would leave a participant's face on
 * the server after they had been told it was erased.
 */
export async function deletePhotoFiles(photo: {
  storageKey: string | null;
  finishedPhotoUrl: string | null;
}): Promise<void> {
  if (photo.storageKey) {
    try {
      await unlink(join(UPLOADS_DIR, photo.storageKey));
    } catch {
      // Already gone — that is the desired end state anyway.
    }
  }
  if (photo.finishedPhotoUrl) {
    await deleteStoredFile(photo.finishedPhotoUrl);
    await deleteFromRemoteStorage(photo.finishedPhotoUrl);
  }
}

/**
 * Delete every photo belonging to an event.
 *
 * The rows are kept but marked "deleted" with a `deletedAt` stamp: that is what
 * GET /api/photos/deleted/:teamId/:eventId serves, and it is how the phone and
 * both tablets learn to drop their local copies. `storageKey` is kept for the
 * same reason — it is the filename each device stored locally. The image bytes
 * themselves are gone from the server by the time this returns.
 */
export async function purgeEventPhotos(eventId: string): Promise<{ purgedCount: number }> {
  const photos = await prisma.photo.findMany({
    where: { eventId, status: { not: "deleted" } },
    select: { id: true, storageKey: true, finishedPhotoUrl: true },
  });

  for (const photo of photos) {
    await deletePhotoFiles(photo);
  }

  const result = await prisma.photo.updateMany({
    where: { eventId, status: { not: "deleted" } },
    data: {
      status: "deleted",
      deletedAt: new Date(),
      // Drop the URLs: nothing should be able to fetch the image again.
      storageUrl: null,
      finishedPhotoUrl: null,
    },
  });

  return { purgedCount: result.count };
}

/**
 * Erase who took these pledges, and keep that they were taken.
 *
 * The rows stay, without an address, because they are what the pledge tracker
 * counts (src/lib/pledge-tracker.ts). Deleting them took an event's numbers
 * away the moment it was cleared.
 */
async function erasePledgeAddresses(
  pledges: { eventId: string } | { id: string }
): Promise<{ addresses: number; unsentEmails: number }> {
  const [unsent, , erased] = await prisma.$transaction([
    // Each of these holds a copy of the address.
    prisma.emailQueue.deleteMany({ where: { pledge: pledges } }),
    // Still waiting to be sent, and now they never can be.
    prisma.pledge.updateMany({
      where: { ...pledges, emailStatus: { in: ["pending", "queued"] } },
      data: { emailStatus: "failed" },
    }),
    // The provider's reason for refusing one can quote the address.
    prisma.pledge.updateMany({
      where: { ...pledges, email: { not: "" } },
      data: { email: "", emailPurgedAt: new Date(), emailError: null },
    }),
  ]);
  return { addresses: erased.count, unsentEmails: unsent.count };
}

export interface PledgeEmailPurgeResult {
  /** Addresses erased just now. Pledges already emailed lost theirs back then. */
  purgedPledgeCount: number;
  purgedQueuedEmailCount: number;
  survivingSurveyResponseCount: number;
}

/**
 * Erase every participant email address recorded for an event.
 *
 * Survey responses cannot be reached from here — there is no foreign key
 * between the two — so the answers survive; the count is returned as proof.
 */
export async function purgeEventPledgeEmails(
  eventId: string
): Promise<PledgeEmailPurgeResult> {
  const erased = await erasePledgeAddresses({ eventId });

  const survivingSurveyResponseCount = await prisma.surveyResponse.count({
    where: { eventId },
  });

  return {
    purgedPledgeCount: erased.addresses,
    purgedQueuedEmailCount: erased.unsentEmails,
    survivingSurveyResponseCount,
  };
}

/**
 * Finished photos the tablets already marked "deleted".
 *
 * The tablet marks a photo's row the moment its pledge is saved, so
 * purgeEventPhotos leaves it alone — but the framed copy stays on disk, waiting
 * to be emailed. Only call this once the event's addresses are erased and
 * nothing needs those copies any more.
 */
async function deleteLeftoverFinishedPhotos(eventId: string): Promise<void> {
  const leftovers = { eventId, status: "deleted", finishedPhotoUrl: { not: null } };
  const photos = await prisma.photo.findMany({
    where: leftovers,
    select: { storageKey: true, finishedPhotoUrl: true },
  });
  for (const photo of photos) {
    await deletePhotoFiles(photo);
  }
  await prisma.photo.updateMany({ where: leftovers, data: { finishedPhotoUrl: null } });
}

/**
 * Pledges that reached the server after their event was purged, from a tablet
 * that was switched off or stuck until then. An event is only purged once, so
 * an address here that never managed to be emailed would otherwise stay for
 * good, and so would its photo. Returns how many were erased.
 */
export async function purgeLatePledges(receivedBefore: Date): Promise<number> {
  const late = await prisma.pledge.findMany({
    where: {
      email: { not: "" },
      syncedAt: { lt: receivedBefore },
      event: { photosPurgedAt: { not: null } },
    },
    select: {
      id: true,
      photo: { select: { id: true, storageKey: true, finishedPhotoUrl: true } },
    },
  });
  for (const pledge of late) {
    if (pledge.photo) {
      await deletePhotoFiles(pledge.photo);
      await prisma.photo.updateMany({
        where: { id: pledge.photo.id },
        data: { finishedPhotoUrl: null },
      });
    }
    await erasePledgeAddresses({ id: pledge.id });
  }
  return late.length;
}

export interface EventPurgeResult {
  eventId: string;
  purgedPhotoCount: number;
  purgedPledgeCount: number;
  purgedQueuedEmailCount: number;
  survivingSurveyResponseCount: number;
}

/**
 * Full end-of-event purge: photos first, then email addresses.
 *
 * Photos go first on purpose. Pledge.photoId is onDelete: SetNull, so if the
 * second step failed we would be left with addresses but no photos (recoverable
 * by re-running) rather than photos nobody can account for.
 */
export async function purgeEventParticipantData(
  eventId: string
): Promise<EventPurgeResult> {
  const photos = await purgeEventPhotos(eventId);
  const pledges = await purgeEventPledgeEmails(eventId);
  await deleteLeftoverFinishedPhotos(eventId);

  await prisma.event.update({
    where: { id: eventId },
    data: { photosPurgedAt: new Date() },
  });

  return {
    eventId,
    purgedPhotoCount: photos.purgedCount,
    purgedPledgeCount: pledges.purgedPledgeCount,
    purgedQueuedEmailCount: pledges.purgedQueuedEmailCount,
    survivingSurveyResponseCount: pledges.survivingSurveyResponseCount,
  };
}

/**
 * Called the instant a pledge photo has been delivered to the participant.
 *
 * Deletes, in this order:
 *   1. the EmailQueue row  — it holds a copy of the address and the photo URL
 *   2. the address on the Pledge row — blanked, row kept so counts still work
 *   3. the photo itself — only when the participant's copy is self-contained
 *
 * Step 3 is conditional: `photoWasEmbedded` is true only when the image was
 * attached to the email rather than linked. If the send fell back to a link,
 * deleting the file now would leave the participant with a broken image, so the
 * photo waits for the end-of-event purge instead.
 *
 * `photoUrl` is the finished photo that was attached. It is deleted by its own
 * address, not through the photo's row: the tablet marks that row "deleted" as
 * soon as the pledge is saved, so going by the row skipped this file every time
 * and left every guest's framed photo on the server.
 */
export async function scrubPledgeAfterSend(params: {
  pledgeId: string;
  emailQueueId: string;
  photoUrl: string | null;
  photoWasEmbedded: boolean;
}): Promise<{ emailErased: boolean; photoDeleted: boolean }> {
  const { pledgeId, emailQueueId, photoUrl, photoWasEmbedded } = params;

  const pledge = await prisma.pledge.findUnique({
    where: { id: pledgeId },
    select: { photoId: true },
  });

  // The queue row carries toEmail + photoUrl; nothing needs it after a send.
  await prisma.emailQueue.delete({ where: { id: emailQueueId } }).catch(() => {
    // Already deleted (e.g. a retry raced us). Nothing to clean up.
  });

  // updateMany: the event may have been purged while the email was going out.
  await prisma.pledge.updateMany({
    where: { id: pledgeId },
    data: {
      email: "",
      emailPurgedAt: new Date(),
      emailStatus: "sent",
      emailSentAt: new Date(),
      emailError: null,
    },
  });

  let photoDeleted = false;

  // A guest who pressed Send twice has two emails waiting for one photo. The
  // last one out deletes it.
  const stillWaitedOn = photoUrl
    ? await prisma.emailQueue.count({ where: { photoUrl } })
    : 0;
  if (!photoWasEmbedded || stillWaitedOn > 0) return { emailErased: true, photoDeleted };

  if (photoUrl && isUploadUrl(photoUrl)) {
    await deleteStoredFile(photoUrl);
    photoDeleted = true;
  }

  if (pledge?.photoId) {
    const photo = await prisma.photo.findUnique({
      where: { id: pledge.photoId },
      select: { id: true, storageKey: true, finishedPhotoUrl: true, status: true },
    });

    if (photo && photo.status !== "deleted") {
      await deletePhotoFiles(photo);
      await prisma.photo.update({
        where: { id: photo.id },
        data: {
          status: "deleted",
          deletedAt: new Date(),
          sentAt: new Date(),
          usedAt: new Date(),
          storageUrl: null,
          finishedPhotoUrl: null,
        },
      });
      photoDeleted = true;
    }
  }

  return { emailErased: true, photoDeleted };
}
