import type { Device } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../prisma";
import { holdPledgeEmails, isBackup } from "./failover/status";
import { NO_EVENT_ID, ensureHoldingEvent } from "./no-event";

/**
 * Taking in what the tablets and phones have collected.
 *
 * A device keeps everything until the server accepts it, and always re-sends
 * the oldest first. So refusing one item for good doesn't lose just that item:
 * everything behind it is stuck too, and all the crew sees is "Could Not Send".
 * One tablet had 340 items waiting like that. The rule here is therefore to
 * keep whatever can be kept, and to refuse one item at a time, never a batch.
 */

export interface ItemError {
  localId: string;
  error: string;
}

/**
 * Check a batch item by item. The ones that don't fit are added to `errors`
 * and the rest are returned.
 */
export function checkEach<T>(items: unknown[], schema: z.ZodType<T>, errors: ItemError[]): T[] {
  const good: T[] = [];
  for (const item of items) {
    const parsed = schema.safeParse(item);
    if (parsed.success) {
      good.push(parsed.data);
      continue;
    }
    const localId = (item as { localId?: unknown } | null)?.localId;
    const error = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    console.error(`[Sync] Refused item ${String(localId)}: ${error}`);
    if (typeof localId === "string") errors.push({ localId, error });
  }
  return good;
}

/**
 * The device that is sending, registered again if the server has lost track of
 * it (its database was restored from an older backup, say). The app only ever
 * registers once, so turning it away left that tablet stuck for good. Null when
 * its team is gone as well: then it has to be set up again.
 */
export async function findOrRestoreDevice(
  deviceId: string,
  teamId: string | null | undefined
): Promise<Device | null> {
  const known = await prisma.device.findUnique({ where: { id: deviceId } });
  if (known || !teamId || isBackup) return known;

  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
  if (!team) return null;

  console.warn(`[Sync] Device ${deviceId} was not registered here any more - adding it back`);
  // Upsert: its surveys and pledges arrive at the same moment, and both get here.
  return prisma.device.upsert({
    where: { id: deviceId },
    create: { id: deviceId, teamId, deviceType: "tablet", deviceName: "Tablet (added back)" },
    update: {},
  });
}

/**
 * Could an event this server has never heard of still turn up? Yes on the
 * backup computer, which may have copied the main server just before the event
 * was made, and on the main server while the backup is handing over what it
 * collected. At any other time it has been deleted.
 */
export function unknownEventMayStillArrive(): Promise<boolean> {
  return isBackup ? Promise.resolve(true) : holdPledgeEmails();
}

/**
 * Add a photo entry for a picture pledge whose photo this server has no record
 * of: its event was deleted in the office, or the photo reached the backup
 * computer and hasn't been handed over yet. Returns the entry's id.
 *
 * Without one the pledge isn't counted as a picture pledge, and if its email
 * never goes out nothing knows which framed copy has to be deleted. It keeps the
 * photo's own id, so a hand-over from the backup fills this entry in rather than
 * adding a second one.
 */
export async function recordMissingPhoto(photo: {
  id: string | null | undefined;
  localId: string;
  teamId: string;
  eventId: string;
  finishedPhotoUrl: string;
  takenAt: Date;
}): Promise<string> {
  const { id, takenAt, ...rest } = photo;
  const created = await prisma.photo.create({
    data: {
      ...rest,
      ...(id && { id }),
      overlayType: "default",
      status: "deleted", // Used, so no tablet should offer it
      sentAt: takenAt,
      usedAt: takenAt,
      deletedAt: new Date(),
      syncedAt: new Date(),
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * Returns a function that says which team and event an item belongs under.
 *
 * Normally the ones it names. An item for an event the office has since deleted
 * goes under the team's "No Event" entry, where surveys taken without an event
 * already go and can be moved from. Answers are remembered for the batch.
 */
export function placeFinder(device: Device) {
  const teams = new Map<string, string>();
  const events = new Map<string, string>();

  const teamFor = async (teamId: string): Promise<string> => {
    const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
    return team ? team.id : device.teamId;
  };

  const eventFor = async (eventId: string, teamId: string): Promise<string> => {
    if (eventId !== NO_EVENT_ID) {
      const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true } });
      if (event) return event.id;
      if (await unknownEventMayStillArrive()) {
        throw new Error("This server doesn't have that event yet. It is kept on the device for now.");
      }
    }
    return ensureHoldingEvent(teamId);
  };

  return async (item: { teamId: string; eventId: string }) => {
    const teamId = teams.get(item.teamId) ?? (await teamFor(item.teamId));
    teams.set(item.teamId, teamId);

    const key = `${teamId} ${item.eventId}`;
    const eventId = events.get(key) ?? (await eventFor(item.eventId, teamId));
    events.set(key, eventId);

    return { teamId, eventId };
  };
}
