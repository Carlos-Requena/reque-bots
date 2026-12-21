import {
  MAX_NOTIFICATION_BODY_CHARS,
  MAX_NOTIFICATION_TITLE_CHARS,
  type NotificationRecord
} from "@requena-bots/shared";
import { newId, type GovernanceContext } from "./context.js";
import { ControlPlaneError } from "./errors.js";
import { redactSecrets } from "./observability.js";
import { cutChars } from "./text.js";

/** Older notifications are deleted when a new one arrives. */
export const MAX_STORED_NOTIFICATIONS = 500;

export type NewNotification = Omit<NotificationRecord, "id" | "read" | "createdAtIso">;

/**
 * The inbox of the daily view. Titles and bodies are redacted before they are cut and stored. Marking
 * them as read is not audited, because it changes nothing outside this inbox.
 */
export class NotificationCenter {
  constructor(private readonly context: GovernanceContext) {}

  list({
    unreadOnly = false,
    limit = 100
  }: { readonly unreadOnly?: boolean; readonly limit?: number } = {}): readonly NotificationRecord[] {
    return this.context.store.listNotifications(unreadOnly, limit);
  }

  countUnread(): number {
    return this.context.store.countUnreadNotifications();
  }

  publish(input: NewNotification): NotificationRecord {
    const { store, now } = this.context;
    const notification = this.scrub(input, now().toISOString());
    return store.transaction(() => {
      store.insertNotification(notification);
      store.pruneNotifications(MAX_STORED_NOTIFICATIONS);
      return notification;
    });
  }

  publishOnce(input: NewNotification): NotificationRecord | undefined {
    return this.context.store.transaction(() => {
      const { kind, botId, title, body } = this.scrub(input, this.context.now().toISOString());
      const isKnown = this.list({ unreadOnly: true, limit: MAX_STORED_NOTIFICATIONS }).some(
        (known) =>
          known.kind === kind &&
          known.botId === botId &&
          known.title === title &&
          known.body === body
      );
      return isKnown ? undefined : this.publish(input);
    });
  }

  markRead(id: string): NotificationRecord {
    return this.context.store.transaction(() => {
      const notification = this.context.store.getNotification(id);
      if (notification === undefined) {
        throw new ControlPlaneError("not_found", `Unknown notification: ${id}`);
      }
      this.context.store.markNotificationRead(id);
      return { ...notification, read: true };
    });
  }

  markAllRead(): number {
    return this.context.store.markAllNotificationsRead();
  }

  private scrub(input: NewNotification, createdAtIso: string): NotificationRecord {
    return {
      ...input,
      title: cutChars(redactSecrets(input.title), MAX_NOTIFICATION_TITLE_CHARS),
      body: cutChars(redactSecrets(input.body), MAX_NOTIFICATION_BODY_CHARS),
      id: newId("notification"),
      read: false,
      createdAtIso
    };
  }
}
