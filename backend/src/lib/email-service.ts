import { env } from "../env";
import { readEnvFileKey, type EnvFileKeyReport } from "./env-file-key";
import { isUploadUrl, loadImage } from "./file-storage";

export interface SendPledgeEmailParams {
  to: string;
  photoUrl?: string;
  eventName?: string;
  /**
   * Resend sends one email per key, however many times it is asked (for 24
   * hours). Repeating a send that timed out with the same key is safe: if the
   * first one did go out, the guest doesn't get another.
   */
  idempotencyKey?: string;
}

/**
 * Whose fault a failed send is, which decides what happens to the email.
 *
 *   "service"  Nothing wrong with the email. The internet, Resend, the key, the
 *              sending domain or the daily limit is in the way, so every other
 *              email would fail too. It waits, for as long as that takes.
 *   "email"    This one email can't be sent: a bad address, or its photo is
 *              gone. Waiting won't help much.
 */
export type SendFailureKind = "service" | "email";

export interface SendEmailResult {
  success: boolean;
  error?: string;
  failure?: SendFailureKind;
  /**
   * The provider said no, so the email definitely did not go out. Without this
   * (a timeout, an outage) it might have, and the next try has to repeat the
   * same idempotency key.
   */
  refused?: boolean;
  /**
   * True when the participant's photo travelled INSIDE the email (as an
   * attachment), so their copy does not depend on our server keeping the file.
   * Only then is it safe to delete the photo immediately after sending.
   * False means the email links to the photo and the file must be kept until
   * the end-of-event purge.
   */
  photoEmbedded: boolean;
}

export interface EmailServiceStatus {
  configured: boolean;
  provider: Provider;
  fromAddress: string;
  fromName: string;
  /** Opening characters of the configured key, e.g. "re_AbCdEfGh". */
  keyPreview: string | null;
  /** Character count of the configured key. */
  keyLength: number;
  /**
   * What the settings file on disk says right now, versus what this process is
   * using. When those disagree, editing the file has had no effect and no
   * amount of correcting the key will help until the reason is fixed.
   */
  envFile: EnvFileKeyReport;
}

/**
 * How much of an API key may be shown.
 *
 * Enough to match against the key list on the provider's dashboard, which
 * displays a similar prefix, and far too little to authenticate with. Paired
 * with the length, this answers the two questions a rejected key raises: is it
 * the same key I think it is, and did the whole thing make it into the file?
 */
const KEY_PREVIEW_CHARS = 11;

class SendError extends Error {
  constructor(
    message: string,
    readonly failure: SendFailureKind,
    readonly refused: boolean
  ) {
    super(message);
  }
}

/** Longest one send may take. The photo makes it a few MB on a slow uplink. */
const SEND_TIMEOUT_MS = 90_000;

/**
 * Turn a failed provider response into an error that says WHO refused.
 *
 * Resend and SendGrid answer every error with JSON carrying a message. A
 * plain-text or HTML body means something between this computer and the
 * provider replied instead — a filtering proxy, a security suite inspecting
 * HTTPS, or a captive portal. Resend's own wording for a bad key is "API key
 * is invalid"; a bare "unauthorized" is somebody else's.
 *
 * Worth separating because the two have opposite fixes and look identical in
 * raw form. Reading it as a rejected key sends you to re-copy a key that was
 * never the problem, which is exactly what happened here.
 */
function providerFailure(provider: "Resend" | "SendGrid", status: number, raw: string): SendError {
  const body = raw.trim();

  let message: string | null = null;
  let name: unknown;
  if (body.startsWith("{")) {
    try {
      const parsed = JSON.parse(body) as {
        name?: unknown;
        message?: unknown;
        error?: unknown;
        errors?: unknown;
      };
      name = parsed.name;
      if (typeof parsed.message === "string") {
        message = parsed.message;
      } else if (typeof parsed.error === "string") {
        message = parsed.error;
      } else if (Array.isArray(parsed.errors)) {
        const first = parsed.errors[0] as { message?: unknown } | undefined;
        if (first && typeof first.message === "string") {
          message = first.message;
        }
      }
    } catch {
      // A body that opens like JSON and does not parse is no more the
      // provider's than one that never claimed to be.
    }
  }

  if (message !== null) {
    // Refused over what this email contains, as opposed to the API key, the
    // domain, the sending limit or an outage. The named 409 is an idempotency
    // key reused for changed contents; the next try gets a new one.
    const aboutThisEmail =
      name === "invalid_idempotent_request" ||
      ([400, 413, 422].includes(status) && !/api key/i.test(message));
    // An earlier try of this same email is still going through at Resend.
    const stillSending = name === "concurrent_idempotent_requests";
    return new SendError(
      `${provider} API error (HTTP ${status}): ${message}`,
      aboutThisEmail ? "email" : "service",
      status < 500 && !stillSending
    );
  }

  const snippet = body.length > 200 ? `${body.slice(0, 200)}…` : body || "(empty response)";
  return new SendError(
    `Blocked before reaching ${provider} (HTTP ${status}). The reply did not come from ` +
      `${provider}, which always answers with JSON. Something on this network answered ` +
      `instead: ${snippet}`,
    "service",
    false
  );
}

/** POST to an email provider. Returns the reply body; throws a SendError. */
async function postToProvider(
  provider: "Resend" | "SendGrid",
  url: string,
  headers: Record<string, string>,
  body: unknown
): Promise<string> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown network error";
    throw new SendError(`Could not reach ${provider}: ${reason}`, "service", false);
  }
  if (!response.ok) throw providerFailure(provider, response.status, text);
  return text;
}

interface PhotoAttachment {
  filename: string;
  contentType: string;
  base64: string;
}

/** Inline reference used in the HTML body when the image is attached. */
const PHOTO_CONTENT_ID = "pledgephoto";

/** Refuse to inline anything absurd; email providers reject large payloads. */
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

type Provider = "resend" | "sendgrid" | null;

class EmailService {
  private provider: Provider = null;
  private initialized = false;

  /**
   * Detect which email provider is configured.
   * Prefers Resend, falls back to SendGrid. Either one works with just an API key.
   */
  initialize(): void {
    if (this.initialized) {
      return;
    }
    this.initialized = true;

    if (env.RESEND_API_KEY) {
      this.provider = "resend";
      console.log("EmailService initialized with Resend");
    } else if (env.SENDGRID_API_KEY) {
      this.provider = "sendgrid";
      console.log("EmailService initialized with SendGrid");
    } else {
      this.provider = null;
      console.warn(
        "No email API key configured (RESEND_API_KEY or SENDGRID_API_KEY) - email sending disabled"
      );
    }
  }

  /**
   * Check if email service is configured and ready
   */
  isConfigured(): boolean {
    if (!this.initialized) {
      this.initialize();
    }
    return this.provider !== null;
  }

  /**
   * What the admin portal shows on the Email tab.
   *
   * Never includes the API key itself — only its opening characters and its
   * length, plus the address it sends from, which is the other half of why
   * mail silently fails (providers reject a from-address on a domain you have
   * not verified).
   */
  getStatus(): EmailServiceStatus {
    if (!this.initialized) {
      this.initialize();
    }

    const key =
      this.provider === "resend"
        ? env.RESEND_API_KEY
        : this.provider === "sendgrid"
          ? env.SENDGRID_API_KEY
          : undefined;

    // Read the file back rather than trusting that it is the source of what we
    // are holding. On the kiosk it usually is; when it is not, that fact is the
    // whole answer.
    const variableName = this.provider === "sendgrid" ? "SENDGRID_API_KEY" : "RESEND_API_KEY";

    return {
      configured: this.provider !== null,
      provider: this.provider,
      fromAddress: env.EMAIL_FROM_ADDRESS,
      fromName: env.EMAIL_FROM_NAME,
      keyPreview: key ? key.slice(0, KEY_PREVIEW_CHARS) : null,
      keyLength: key ? key.length : 0,
      envFile: readEnvFileKey(variableName, key, KEY_PREVIEW_CHARS),
    };
  }

  /**
   * Send a one-off test email so the office can prove delivery works without
   * running a pledge through a tablet.
   *
   * Deliberately returns the provider's raw error text rather than a friendly
   * message: "domain is not verified" is the single most common cause of
   * pledge emails vanishing, and only the provider knows to say it.
   */
  async sendTestEmail(to: string): Promise<{ success: boolean; error?: string }> {
    if (!this.isConfigured()) {
      return {
        success: false,
        error: "No email key is set on this server (RESEND_API_KEY or SENDGRID_API_KEY).",
      };
    }

    const subject = "Arrive Alive test email";
    const html = `<!DOCTYPE html>
<html>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <p>This is a test from your Arrive Alive survey server.</p>
  <p>If you are reading this, pledge photo emails will reach participants.</p>
</body>
</html>`;

    try {
      if (this.provider === "resend") {
        await this.sendViaResend({ to, subject, html, attachment: null });
      } else {
        await this.sendViaSendGrid({ to, subject, html, attachment: null });
      }
      console.log(`[EmailService] Test email sent to ${to} via ${this.provider}`);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error(`[EmailService] Test email to ${to} failed:`, message);
      return { success: false, error: message };
    }
  }

  /**
   * Send a pledge confirmation email
   */
  async sendPledgeEmail(params: SendPledgeEmailParams): Promise<SendEmailResult> {
    if (!this.isConfigured()) {
      return {
        success: false,
        error: "Email service not configured - set RESEND_API_KEY or SENDGRID_API_KEY",
        failure: "service",
        refused: true,
        photoEmbedded: false,
      };
    }

    const { to, photoUrl, idempotencyKey } = params;
    const subject = "Your S.A.F.E. Pledge Photo";

    // Attach the photo rather than linking it. The tour deletes its copy as
    // soon as this email is delivered, so a linked image would turn into a
    // broken image in the participant's inbox.
    let attachment: PhotoAttachment | null = null;
    if (photoUrl) {
      try {
        attachment = await this.loadPhotoAttachment(photoUrl);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Unknown error";
        console.error(`[EmailService] Could not attach pledge photo ${photoUrl}: ${reason}`);
        // Our own photos sit at a private Tailscale address no guest can open.
        // Linking one used to put a broken picture in their inbox, count it as
        // delivered and erase their address, with no way to send it again.
        if (isUploadUrl(photoUrl)) {
          return {
            success: false,
            error: `The pledge photo could not be attached: ${reason}`,
            failure: "email",
            refused: true,
            photoEmbedded: false,
          };
        }
      }
    }
    const html = this.generatePledgeEmailHtml({
      photoUrl,
      attached: attachment !== null,
    });

    try {
      if (this.provider === "resend") {
        await this.sendViaResend({ to, subject, html, attachment, idempotencyKey });
      } else {
        await this.sendViaSendGrid({ to, subject, html, attachment });
      }

      // No address in the log: it is about to be erased everywhere else.
      console.log(
        `Pledge email sent via ${this.provider}` +
          (attachment ? " (photo attached)" : " (no photo attached)")
      );
      return { success: true, photoEmbedded: attachment !== null };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to send pledge email:", errorMessage);
      return {
        success: false,
        error: errorMessage,
        failure: error instanceof SendError ? error.failure : "email",
        refused: error instanceof SendError && error.refused,
        photoEmbedded: false,
      };
    }
  }

  /** Read the pledge photo so it can be attached. Throws with a readable reason. */
  private async loadPhotoAttachment(photoUrl: string): Promise<PhotoAttachment> {
    const { buffer, contentType } = await loadImage(photoUrl);
    if (buffer.length === 0) throw new Error("The photo file is empty");
    if (!contentType.startsWith("image/")) {
      throw new Error(`Got ${contentType} instead of a photo`);
    }
    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      throw new Error(`The photo is too large to email (${Math.round(buffer.length / 1024 / 1024)} MB)`);
    }

    return {
      filename: `arrive-alive-pledge.${contentType.includes("png") ? "png" : "jpg"}`,
      contentType,
      base64: buffer.toString("base64"),
    };
  }

  /**
   * Send via Resend REST API (https://resend.com)
   */
  private async sendViaResend(params: {
    to: string;
    subject: string;
    html: string;
    attachment: PhotoAttachment | null;
    idempotencyKey?: string;
  }): Promise<void> {
    const reply = await postToProvider(
      "Resend",
      "https://api.resend.com/emails",
      {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        ...(params.idempotencyKey && { "Idempotency-Key": params.idempotencyKey }),
      },
      {
        from: `${env.EMAIL_FROM_NAME} <${env.EMAIL_FROM_ADDRESS}>`,
        to: [params.to],
        subject: params.subject,
        html: params.html,
        ...(params.attachment && {
          attachments: [
            {
              filename: params.attachment.filename,
              content: params.attachment.base64,
              content_type: params.attachment.contentType,
              content_id: PHOTO_CONTENT_ID,
            },
          ],
        }),
      }
    );

    // The guest's photo and address are erased on the strength of this answer,
    // so make sure it is Resend's. A Wi-Fi login page says "200 OK" too.
    if (!/"id"\s*:\s*"/.test(reply)) throw providerFailure("Resend", 200, reply);
  }

  /**
   * Send via SendGrid REST API (https://sendgrid.com)
   */
  private async sendViaSendGrid(params: {
    to: string;
    subject: string;
    html: string;
    attachment: PhotoAttachment | null;
  }): Promise<void> {
    await postToProvider(
      "SendGrid",
      "https://api.sendgrid.com/v3/mail/send",
      { Authorization: `Bearer ${env.SENDGRID_API_KEY}` },
      {
        personalizations: [{ to: [{ email: params.to }] }],
        from: { email: env.EMAIL_FROM_ADDRESS, name: env.EMAIL_FROM_NAME },
        subject: params.subject,
        content: [{ type: "text/html", value: params.html }],
        ...(params.attachment && {
          attachments: [
            {
              content: params.attachment.base64,
              filename: params.attachment.filename,
              type: params.attachment.contentType,
              disposition: "inline",
              content_id: PHOTO_CONTENT_ID,
            },
          ],
        }),
      }
    );
  }

  /**
   * Generate the HTML body for the pledge email
   */
  generatePledgeEmailHtml(params: { photoUrl?: string; attached?: boolean }): string {
    const { photoUrl, attached = false } = params;

    // When the photo travels with the email we point at the attachment, so the
    // image keeps working after the tour deletes its copy. A link is only ever
    // used for photos from before the server stored its own, which are public.
    const photoSection = attached
      ? `<p><img src="cid:${PHOTO_CONTENT_ID}" alt="Your Pledge Photo" style="max-width: 100%; height: auto;" /></p>
  <p style="color: #666; font-size: 13px;">Your pledge photo is attached to this email — save it now, we do not keep a copy.</p>`
      : photoUrl
        ? `<p><img src="${photoUrl}" alt="Your Pledge Photo" style="max-width: 100%; height: auto;" /></p>`
        : "";

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <p>Thank you for taking the Arrive Alive pledge to drive S.A.F.E. — Sober And Free of Electronics. Your decision to take this pledge can make a real difference beyond just you.</p>

  <p>We encourage you to share your pledge photo on social media to help spread the message of safe driving. One post can start conversations, influence friends, and remind others that every decision behind the wheel matters.</p>

  <p>When you share, consider tagging Arrive Alive and using #ArriveAlive to help amplify the impact on your community.</p>

  ${photoSection}

  <p>Be part of the Arrive Alive community — follow along:</p>
  <p>
    <a href="https://www.facebook.com/arrivealivetourgr/">Arrive Alive Tour Facebook</a><br/>
    <a href="https://x.com/arrivealivetour">Arrive Alive on X</a>
  </p>
</body>
</html>`;
  }
}

// Singleton instance
export const emailService = new EmailService();
