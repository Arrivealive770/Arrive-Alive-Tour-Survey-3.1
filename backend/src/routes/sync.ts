import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { prisma } from "../prisma";
import { emailQueueProcessor } from "../lib/email-queue-processor";
import { cleanEmailAddress, isCompleteEmailAddress } from "../lib/email-address";
import {
  checkEach,
  findOrRestoreDevice,
  placeFinder,
  recordMissingPhoto,
  type ItemError,
} from "../lib/device-intake";
import { getDeletablePhoneOriginals } from "../lib/photo-cleanup";

const syncRouter = new Hono();

// The surveys and pledges in a batch are checked one by one in the handlers
// (checkEach), never in these batch schemas: a check here refuses the whole
// batch, and the tablet then keeps re-sending that same batch for good.
const batchSurveySchema = z.object({
  deviceId: z.string().min(1, "Device ID is required"),
  teamId: z.string().nullish(),
  surveys: z.array(z.unknown()),
});

const surveySchema = z.object({
  localId: z.string(),
  teamId: z.string(),
  eventId: z.string(),
  surveyTypeSlug: z.string(),
  responses: z.union([z.string(), z.record(z.string(), z.any())]), // Accept string OR object
  ageRange: z.string().nullish(),
  completedAt: z.string().nullish(),
  durationSeconds: z.number().nullish(),
});

// POST /api/sync/surveys - Batch upload survey responses (array of surveys, deviceId)
syncRouter.post(
  "/surveys",
  zValidator("json", batchSurveySchema),
  async (c) => {
    const { deviceId, teamId: deviceTeamId, surveys } = c.req.valid("json");

    const device = await findOrRestoreDevice(deviceId, deviceTeamId);
    if (!device) {
      return c.json({ error: { message: "Device not found", code: "DEVICE_NOT_FOUND" } }, 404);
    }

    const results = {
      synced: [] as string[],
      skipped: [] as string[],
      errors: [] as ItemError[],
    };
    const placeFor = placeFinder(device);

    for (const survey of checkEach(surveys, surveySchema, results.errors)) {
      try {
        // Check for existing
        const existing = await prisma.surveyResponse.findUnique({
          where: { localId: survey.localId },
        });

        if (existing) {
          results.skipped.push(survey.localId);
          continue;
        }

        const { teamId, eventId } = await placeFor(survey);

        await prisma.surveyResponse.create({
          data: {
            localId: survey.localId,
            teamId,
            eventId,
            surveyTypeSlug: survey.surveyTypeSlug,
            // Handle responses as either string or object
            responses: typeof survey.responses === 'string'
              ? survey.responses
              : JSON.stringify(survey.responses),
            ageRange: survey.ageRange,
            deviceId: deviceId,
            completedAt: survey.completedAt ? new Date(survey.completedAt) : new Date(),
            durationSeconds:
              survey.durationSeconds == null ? null : Math.round(survey.durationSeconds),
            syncedAt: new Date(),
          },
        });

        results.synced.push(survey.localId);
      } catch (error) {
        results.errors.push({
          localId: survey.localId,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    // Update device lastSyncAt
    await prisma.device.update({
      where: { id: deviceId },
      data: { lastSyncAt: new Date() },
    });

    // Log sync
    await prisma.syncLog.create({
      data: {
        deviceId,
        teamId: device.teamId,
        syncType: "surveys",
        itemCount: results.synced.length,
        status: results.errors.length === 0 ? "success" : results.synced.length > 0 ? "partial" : "failed",
        errorDetail: results.errors.length > 0 ? JSON.stringify(results.errors) : null,
      },
    });

    return c.json({ data: results });
  }
);

const batchPledgesSchema = z.object({
  deviceId: z.string().min(1, "Device ID is required"),
  teamId: z.string().nullish(),
  pledges: z.array(z.unknown()),
});

const pledgeSchema = z.object({
  localId: z.string(),
  teamId: z.string(),
  eventId: z.string(),
  // Any text: guests mistype these, and the handler deals with it.
  email: z.string().nullish(),
  photoLocalId: z.string().nullish(),
  photoId: z.string().nullish(),
  compositedPhotoUrl: z.string().nullish(), // The framed photo
  createdAt: z.string().nullish(),
});

// POST /api/sync/pledges - Batch upload pledges (array of pledges, deviceId)
syncRouter.post(
  "/pledges",
  zValidator("json", batchPledgesSchema),
  async (c) => {
    const { deviceId, teamId: deviceTeamId, pledges } = c.req.valid("json");

    const device = await findOrRestoreDevice(deviceId, deviceTeamId);
    if (!device) {
      return c.json({ error: { message: "Device not found", code: "DEVICE_NOT_FOUND" } }, 404);
    }

    const results = {
      synced: [] as string[],
      skipped: [] as string[],
      errors: [] as ItemError[],
    };
    const placeFor = placeFinder(device);

    for (const pledge of checkEach(pledges, pledgeSchema, results.errors)) {
      try {
        // Check for existing
        const existing = await prisma.pledge.findUnique({
          where: { localId: pledge.localId },
        });

        if (existing) {
          results.skipped.push(pledge.localId);
          continue;
        }

        // Find the photo by either id. The tablet's `photoId` can be one this
        // server never had (the photo reached the backup computer first), and
        // linking to a row that isn't here would fail the whole pledge. With
        // no link the photo couldn't be deleted once its email is delivered.
        const photo =
          pledge.photoId || pledge.photoLocalId
            ? await prisma.photo.findFirst({
                where: {
                  OR: [
                    ...(pledge.photoId ? [{ id: pledge.photoId }] : []),
                    ...(pledge.photoLocalId ? [{ localId: pledge.photoLocalId }] : []),
                  ],
                },
                select: { id: true, storageUrl: true, finishedPhotoUrl: true },
              })
            : null;

        const email = cleanEmailAddress(pledge.email ?? "");
        const problem =
          email && !isCompleteEmailAddress(email)
            ? "This is not a complete email address, so nothing could be sent to it."
            : null;

        const { teamId, eventId } = await placeFor(pledge);
        const takenAt = pledge.createdAt ? new Date(pledge.createdAt) : new Date();

        const photoId =
          photo?.id ??
          (email && pledge.compositedPhotoUrl
            ? await recordMissingPhoto({
                id: pledge.photoId,
                localId: pledge.photoLocalId ?? `pledge-${pledge.localId}`,
                teamId,
                eventId,
                finishedPhotoUrl: pledge.compositedPhotoUrl,
                takenAt,
              })
            : null);

        await prisma.pledge.create({
          data: {
            localId: pledge.localId,
            teamId,
            eventId,
            email,
            // Tablets also send surveyLocalId. It is deliberately NOT stored: a
            // pledge holds an email address, so linking it to a survey would
            // de-anonymise the survey. See the note on SurveyResponse.
            photoId,
            emailStatus: problem ? "failed" : email ? "queued" : "skipped",
            emailError: problem,
            createdAt: takenAt,
            syncedAt: new Date(),
            // The email is queued in the same step, so a restart can't leave a
            // pledge that is saved but never emailed. An address that can't
            // work is queued as failed, which lists it on the Email tab.
            ...(email && {
              emailQueue: {
                create: {
                  toEmail: email,
                  subject: "Your S.A.F.E. Pledge Photo",
                  htmlBody: "", // Generated at send time
                  photoUrl:
                    pledge.compositedPhotoUrl || photo?.finishedPhotoUrl || photo?.storageUrl || null,
                  ...(problem && { status: "failed", lastError: problem }),
                },
              },
            }),
          },
        });

        results.synced.push(pledge.localId);
      } catch (error) {
        results.errors.push({
          localId: pledge.localId,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    // Update device lastSyncAt
    await prisma.device.update({
      where: { id: deviceId },
      data: { lastSyncAt: new Date() },
    });

    // Log sync
    await prisma.syncLog.create({
      data: {
        deviceId,
        teamId: device.teamId,
        syncType: "pledges",
        itemCount: results.synced.length,
        status: results.errors.length === 0 ? "success" : results.synced.length > 0 ? "partial" : "failed",
        errorDetail: results.errors.length > 0 ? JSON.stringify(results.errors) : null,
      },
    });

    // Send now rather than at the next 30-second check.
    if (results.synced.length > 0) void emailQueueProcessor.processQueue();

    return c.json({ data: results });
  }
);

// POST /api/sync/photos - Batch upload photo metadata
const batchPhotosSchema = z.object({
  deviceId: z.string().min(1, "Device ID is required"),
  photos: z.array(
    z.object({
      localId: z.string(),
      teamId: z.string(),
      eventId: z.string(),
      overlayType: z.string(),
      storageKey: z.string().optional(),
      storageUrl: z.string().optional(),
      createdAt: z.string().optional(),
    })
  ),
});

syncRouter.post(
  "/photos",
  zValidator("json", batchPhotosSchema),
  async (c) => {
    const { deviceId, photos } = c.req.valid("json");

    // Verify device exists
    const device = await prisma.device.findUnique({
      where: { id: deviceId },
    });

    if (!device) {
      return c.json({ error: { message: "Device not found", code: "DEVICE_NOT_FOUND" } }, 404);
    }

    const results = {
      synced: [] as string[],
      skipped: [] as string[],
      errors: [] as { localId: string; error: string }[],
    };

    for (const photo of photos) {
      try {
        // Check for existing
        const existing = await prisma.photo.findUnique({
          where: { localId: photo.localId },
        });

        if (existing) {
          results.skipped.push(photo.localId);
          continue;
        }

        await prisma.photo.create({
          data: {
            localId: photo.localId,
            teamId: photo.teamId,
            eventId: photo.eventId,
            overlayType: photo.overlayType,
            storageKey: photo.storageKey,
            storageUrl: photo.storageUrl,
            status: "available",
            captureDeviceId: deviceId, // phone that captured/synced this photo
            createdAt: photo.createdAt ? new Date(photo.createdAt) : new Date(),
            syncedAt: new Date(),
          },
        });

        results.synced.push(photo.localId);
      } catch (error) {
        results.errors.push({
          localId: photo.localId,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    // Update device lastSyncAt
    await prisma.device.update({
      where: { id: deviceId },
      data: { lastSyncAt: new Date() },
    });

    // Log sync
    await prisma.syncLog.create({
      data: {
        deviceId,
        teamId: device.teamId,
        syncType: "photos",
        itemCount: results.synced.length,
        status: results.errors.length === 0 ? "success" : results.synced.length > 0 ? "partial" : "failed",
        errorDetail: results.errors.length > 0 ? JSON.stringify(results.errors) : null,
      },
    });

    return c.json({ data: results });
  }
);

// GET /api/sync/photos/:teamId/:eventId - Participant selection grid for BOTH
// tablets. Photos belong to team+event (not a single tablet), so both tablets
// polling this see the same set. Returns ONLY status="available" so selected/
// processing/sent/deleted photos never appear in the grid.
syncRouter.get("/photos/:teamId/:eventId", async (c) => {
  const teamId = c.req.param("teamId");
  const eventId = c.req.param("eventId");

  const photos = await prisma.photo.findMany({
    where: {
      teamId,
      eventId,
      status: "available",
    },
    select: {
      id: true,
      localId: true,
      storageKey: true,
      storageUrl: true,
      overlayType: true,
      status: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });

  return c.json({ data: photos });
});

// POST /api/sync/status - Device reports sync status, gets pending work
const syncStatusSchema = z.object({
  deviceId: z.string().min(1, "Device ID is required"),
  lastSyncedSurveyAt: z.string().optional(),
  lastSyncedPledgeAt: z.string().optional(),
  lastSyncedPhotoAt: z.string().optional(),
});

syncRouter.post(
  "/status",
  zValidator("json", syncStatusSchema),
  async (c) => {
    const data = c.req.valid("json");

    // Verify device exists and get team
    const device = await prisma.device.findUnique({
      where: { id: data.deviceId },
      include: { team: true },
    });

    if (!device) {
      return c.json({ error: { message: "Device not found", code: "DEVICE_NOT_FOUND" } }, 404);
    }

    // Get active event for team
    const activeEvent = await prisma.event.findFirst({
      where: {
        teamId: device.teamId,
        status: "active",
      },
    });

    // Count available photos (selection grid) for tablets to download.
    const pendingPhotosCount = activeEvent
      ? await prisma.photo.count({
          where: {
            teamId: device.teamId,
            eventId: activeEvent.id,
            status: "available",
          },
        })
      : 0;

    // Deletion propagation: photos marked "deleted" that this device (phone or
    // either tablet) should remove locally. Includes localId + storageKey so a
    // device can locate its local copy.
    const deletedPhotos = activeEvent
      ? await prisma.photo.findMany({
          where: {
            teamId: device.teamId,
            eventId: activeEvent.id,
            status: "deleted",
          },
          select: {
            id: true,
            localId: true,
            storageKey: true,
            status: true,
            deletedAt: true,
          },
          orderBy: { deletedAt: "desc" },
        })
      : [];

    // Phone-side cleanup: for a phone device, which of ITS captured originals
    // are now safe to delete locally (received by ALL active tablets). Empty for
    // tablets / when there is no active event.
    const phoneCleanup =
      activeEvent && device.deviceType === "phone"
        ? await getDeletablePhoneOriginals({
            teamId: device.teamId,
            eventId: activeEvent.id,
            phoneDeviceId: device.id,
          })
        : [];

    // Get recent sync logs
    const recentLogs = await prisma.syncLog.findMany({
      where: { deviceId: data.deviceId },
      orderBy: { syncedAt: "desc" },
      take: 5,
    });

    // Update heartbeat
    await prisma.device.update({
      where: { id: data.deviceId },
      data: { lastSyncAt: new Date() },
    });

    return c.json({
      data: {
        device: {
          id: device.id,
          deviceType: device.deviceType,
          deviceName: device.deviceName,
          isActive: device.isActive,
        },
        team: {
          id: device.team.id,
          name: device.team.name,
          code: device.team.code,
        },
        activeEvent: activeEvent
          ? {
              id: activeEvent.id,
              venueName: activeEvent.venueName,
              venueCity: activeEvent.venueCity,
              venueState: activeEvent.venueState,
              eventDate: activeEvent.eventDate,
              surveyTypes: JSON.parse(activeEvent.surveyTypes),
              overlayType: activeEvent.overlayType,
              picturePledgeEnabled: activeEvent.picturePledgeEnabled,
            }
          : null,
        pendingWork: {
          photosToDownload: pendingPhotosCount,
        },
        deletedPhotos,
        phoneCleanup,
        recentLogs,
      },
    });
  }
);

export { syncRouter };
