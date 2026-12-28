import { useSyncStore } from '@/lib/state/sync-store';
import type { SyncResult } from './sync-types';

function count(n: number, noun: string): string | null {
  return n > 0 ? `${n} ${noun}${n === 1 ? '' : 's'}` : null;
}

function list(surveys: number, pledges: number, photos: number): string {
  return [count(surveys, 'survey'), count(pledges, 'pledge'), count(photos, 'photo')]
    .filter((part): part is string => part !== null)
    .join(', ');
}

/** The last thing that went wrong, in words a crew can act on or read out. */
function reasonFor(message: string): string {
  if (/abort|network|timed? ?out|unable to connect/i.test(message)) {
    return "The office server didn't answer. Check that Tailscale is on.";
  }
  const refused = message.match(/^(?:Server error|Upload failed): (\d+)$/);
  if (refused) return `The office server refused them (error ${refused[1]}).`;
  // Database errors arrive as several lines with the point in the last one.
  return message.trim().split('\n').pop() ?? message;
}

/**
 * What to tell the crew after "Send Photos Now": what was sent, what is still on
 * this device, and why. It used to say only "Something went wrong", and after a
 * partly failed send even "Everything on this device is already sent".
 */
export function describeSendResult(
  result: SyncResult,
  startedAt: string
): { title: string; message: string } {
  if (result.status === 'skipped') {
    return result.skippedBecause === 'offline'
      ? {
          title: 'No Connection',
          message:
            'This device is offline right now. Everything is saved and will send by itself once it reconnects.',
        }
      : {
          title: 'Already Sending',
          message: 'This device is sending right now. Give it a minute, then check again.',
        };
  }

  const { pendingSurveys, pendingPledges, pendingPhotos, syncErrors } = useSyncStore.getState();
  const sent = list(
    result.surveys?.synced ?? 0,
    result.pledges?.synced ?? 0,
    result.photos?.synced ?? 0
  );
  const left = list(pendingSurveys, pendingPledges, pendingPhotos);

  if (!left) {
    return {
      title: 'Sent',
      message: sent ? `Sent ${sent}. Nothing is left on this device.` : 'Everything on this device is already sent.',
    };
  }

  const problem = syncErrors.filter((e) => e.timestamp >= startedAt).pop();
  return {
    title: sent ? 'Still Sending' : 'Could Not Send',
    message:
      (sent ? `Sent ${sent}. ` : '') +
      `Still on this device: ${left}. They are saved and keep trying by themselves.` +
      (problem ? `\n\nReason: ${reasonFor(problem.message)}` : ''),
  };
}
