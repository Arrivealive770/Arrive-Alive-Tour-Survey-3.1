import { Prisma } from "@prisma/client";
import { prisma } from "../prisma";
import { isHoldingEventId } from "./no-event";

/**
 * How many guests took a picture pledge, and what became of the email.
 *
 * Counted from photos rather than pledges. A photo can only be picked once, so
 * one used photo is one guest, even one who pressed Send twice. It also reaches
 * back to events cleared before blank pledges were kept for counting: those
 * pledges are gone, but each photo is still stamped with `sentAt`, the moment
 * its guest finished.
 */

export interface PledgeCounts {
  /** Guests who picked a photo and gave an address. The next five add up to it. */
  taken: number;
  emailed: number;
  /** On this server, not sent yet. */
  waiting: number;
  /** Finished on a tablet that hasn't sent it to this server yet. */
  onTablet: number;
  /** Refused, or erased with its event before it could go out. */
  failed: number;
  /** The event has been cleared, and nothing says whether the email went out. */
  notRecorded: number;
  /** Not part of `taken`: pledged with no photo (tablet offline) or no address. */
  withoutPicture: number;
}

export interface PledgeTrackerEvent extends PledgeCounts {
  eventId: string;
  venueName: string;
  venueCity: string;
  venueState: string;
  eventDate: Date;
  timeZone: string | null;
  status: string;
  teamName: string;
}

export interface PledgeTracker {
  totals: PledgeCounts;
  /** Newest first. */
  events: PledgeTrackerEvent[];
}

export interface PledgeTrackerFilter {
  teamId?: string;
  since?: Date;
  /** Not including this moment itself. */
  until?: Date;
}

interface PhotoCountRow {
  eventId: string;
  taken: bigint;
  emailed: bigint;
  waiting: bigint;
  failed: bigint;
}

/**
 * Written out in SQL because Prisma's own way of asking (photos with "some"
 * pledge like this) searches all pledges again for every photo. On two years of
 * data that took over 20 seconds; this takes a quarter of one.
 */
function countPhotosByEvent(since?: Date, until?: Date): Promise<PhotoCountRow[]> {
  const takenAt = Prisma.sql`COALESCE(p."sentAt", a."pledgedAt")`;
  return prisma.$queryRaw<PhotoCountRow[]>`
    WITH "addressed" AS (
      SELECT "photoId",
             MIN("createdAt") AS "pledgedAt",
             MAX("emailStatus" = 'sent') AS "sent",
             MAX("emailStatus" IN ('queued', 'pending')) AS "waiting"
      FROM "Pledge"
      WHERE "photoId" IS NOT NULL AND "emailStatus" <> 'skipped'
      GROUP BY "photoId"
    )
    SELECT p."eventId" AS "eventId",
           COUNT(*) AS "taken",
           SUM(CASE WHEN a."sent" = 1 THEN 1 ELSE 0 END) AS "emailed",
           SUM(CASE WHEN a."sent" = 0 AND a."waiting" = 1 THEN 1 ELSE 0 END) AS "waiting",
           SUM(CASE WHEN a."sent" = 0 AND a."waiting" = 0 THEN 1 ELSE 0 END) AS "failed"
    FROM "Photo" p
    LEFT JOIN "addressed" a ON a."photoId" = p."id"
    WHERE (p."sentAt" IS NOT NULL OR a."photoId" IS NOT NULL)
      ${since ? Prisma.sql`AND ${takenAt} >= ${since}` : Prisma.empty}
      ${until ? Prisma.sql`AND ${takenAt} < ${until}` : Prisma.empty}
    GROUP BY p."eventId"
  `;
}

export async function getPledgeTracker(filter: PledgeTrackerFilter = {}): Promise<PledgeTracker> {
  const { teamId, since, until } = filter;
  const now = new Date();

  const [photoRows, pictureless, events] = await Promise.all([
    countPhotosByEvent(since, until),
    prisma.pledge.groupBy({
      by: ["eventId"],
      where: {
        OR: [{ photoId: null }, { emailStatus: "skipped" }],
        createdAt: { gte: since, lt: until },
      },
      _count: { _all: true },
    }),
    prisma.event.findMany({
      where: { teamId },
      select: {
        id: true,
        venueName: true,
        venueCity: true,
        venueState: true,
        eventDate: true,
        timeZone: true,
        status: true,
        picturePledgeEnabled: true,
        photosPurgedAt: true,
        team: { select: { name: true } },
      },
      orderBy: { eventDate: "desc" },
    }),
  ]);

  const photosFor = new Map(photoRows.map((row) => [row.eventId, row]));
  const picturelessFor = new Map(pictureless.map((row) => [row.eventId, row._count._all]));

  const rows: PledgeTrackerEvent[] = [];
  for (const event of events) {
    const photos = photosFor.get(event.id);
    const withoutPicture = picturelessFor.get(event.id) ?? 0;

    // An event that offered picture pledges and got none is worth seeing too,
    // once it has started.
    const offeredInPeriod =
      event.picturePledgeEnabled &&
      event.eventDate <= now &&
      (!since || event.eventDate >= since) &&
      (!until || event.eventDate < until);
    if (!photos && withoutPicture === 0 && !offeredInPeriod) continue;

    const taken = Number(photos?.taken ?? 0);
    const emailed = Number(photos?.emailed ?? 0);
    const waiting = Number(photos?.waiting ?? 0);
    const failed = Number(photos?.failed ?? 0);
    // The guest finished, but there is no pledge here to go with the photo.
    const missing = taken - emailed - waiting - failed;

    rows.push({
      eventId: event.id,
      venueName: event.venueName,
      venueCity: event.venueCity,
      venueState: event.venueState,
      eventDate: event.eventDate,
      timeZone: event.timeZone,
      status: event.status,
      teamName: event.team.name,
      taken,
      emailed,
      waiting,
      onTablet: event.photosPurgedAt ? 0 : missing,
      failed,
      notRecorded: event.photosPurgedAt ? missing : 0,
      withoutPicture,
    });
  }

  // The "No Event" entries are dated the day they were first needed, which
  // means nothing here. They go last.
  rows.sort((a, b) => Number(isHoldingEventId(a.eventId)) - Number(isHoldingEventId(b.eventId)));

  const totals: PledgeCounts = {
    taken: 0,
    emailed: 0,
    waiting: 0,
    onTablet: 0,
    failed: 0,
    notRecorded: 0,
    withoutPicture: 0,
  };
  for (const row of rows) {
    for (const key of Object.keys(totals) as (keyof PledgeCounts)[]) totals[key] += row[key];
  }

  return { totals, events: rows };
}
