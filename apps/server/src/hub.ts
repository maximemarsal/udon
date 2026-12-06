import type { Change, ServerMessage } from "@app/shared";

export interface Subscriber {
  send(message: ServerMessage): void;
}

/**
 * In-process fan-out of committed changes to live connections.
 * To run several server instances, replace this with Postgres LISTEN/NOTIFY or Redis
 * behind the same three methods.
 */
export class Hub {
  private channels = new Map<string, Set<Subscriber>>();
  private subscriptions = new Map<Subscriber, Set<string>>();

  subscribe(channel: string, subscriber: Subscriber): void {
    let set = this.channels.get(channel);
    if (!set) this.channels.set(channel, (set = new Set()));
    set.add(subscriber);
    let own = this.subscriptions.get(subscriber);
    if (!own) this.subscriptions.set(subscriber, (own = new Set()));
    own.add(channel);
  }

  unsubscribe(channel: string, subscriber: Subscriber): void {
    const set = this.channels.get(channel);
    if (set) {
      set.delete(subscriber);
      if (set.size === 0) this.channels.delete(channel);
    }
    this.subscriptions.get(subscriber)?.delete(channel);
  }

  unsubscribeAll(subscriber: Subscriber): void {
    for (const channel of [...(this.subscriptions.get(subscriber) ?? [])]) this.unsubscribe(channel, subscriber);
    this.subscriptions.delete(subscriber);
  }

  publish(changes: Change[]): void {
    const byChannel = new Map<string, Change[]>();
    for (const change of changes) {
      const list = byChannel.get(change.channel);
      if (list) list.push(change);
      else byChannel.set(change.channel, [change]);
    }
    for (const [channel, list] of byChannel) {
      for (const subscriber of this.channels.get(channel) ?? []) {
        subscriber.send({ t: "changes", changes: list });
      }
    }
  }
}
