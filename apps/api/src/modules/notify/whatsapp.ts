// WhatsApp delivery behind one small interface, like SMS (D-194). Only the development sender exists for now:
// a WhatsApp Business provider (with its approved message templates) is connected before going live.
import { Injectable, Logger } from '@nestjs/common';
import type { SmsResult } from './sms.js';

export interface WhatsAppSender {
  send(toE164: string, text: string): Promise<SmsResult>;
}

export const WHATSAPP_SENDER = Symbol('WHATSAPP_SENDER');

/** Development/test sender: keeps messages in memory and logs them. */
@Injectable()
export class ConsoleWhatsAppSender implements WhatsAppSender {
  private readonly log = new Logger('WhatsApp');
  private readonly inbox: { to: string; text: string; at: Date }[] = [];

  async send(to: string, text: string): Promise<SmsResult> {
    this.inbox.push({ to, text, at: new Date() });
    if (this.inbox.length > 500) this.inbox.shift();
    this.log.log(`(dev) WhatsApp to ${to.slice(0, 7)}…: ${text}`);
    return { provider: 'console', ok: true, providerMessageId: `console-wa-${this.inbox.length}` };
  }

  /** Latest message to a number (dev/test only). */
  latest(to: string): string | undefined {
    return [...this.inbox].reverse().find((m) => m.to === to)?.text;
  }
}
