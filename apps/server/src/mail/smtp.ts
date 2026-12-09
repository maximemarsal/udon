import net from "node:net";
import tls from "node:tls";

/** How to reach the mail server the instance sends through: the operator's own, or a sending service. */
export interface SmtpSettings {
  host: string;
  port: number;
  /** TLS from the first byte (`smtps://`, port 465). Otherwise the connection is encrypted with STARTTLS when offered. */
  secure: boolean;
  user: string | null;
  password: string | null;
  /** Certificates to trust in place of the system's: for a test server, never set by configuration. */
  ca?: string;
}

/** Something the mail server refused, or a connection that failed. */
export class SmtpError extends Error {
  constructor(
    message: string,
    /** The reply code, or null when the server did not answer. */
    readonly code: number | null = null,
    /** The refusal is about this message or its recipient, not about the server, the account or the sender. */
    readonly ofMessage = false,
  ) {
    super(message);
    this.name = "SmtpError";
  }

  /**
   * Sending again will not change the answer: the server refused this recipient or this message
   * (5xx). A refusal of the connection, of the credentials or of the sender says the instance is
   * set up wrong: every message would get it, and each is kept for when it is set up right.
   */
  get permanent(): boolean {
    return this.ofMessage && this.code !== null && this.code >= 500;
  }
}

/** `smtp://user:password@host:587` or `smtps://user:password@host:465`; the user and password URL-encoded. */
export function parseSmtpUrl(value: string): SmtpSettings {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("SMTP_URL n'est pas une adresse valide (exemple : smtps://identifiant:motdepasse@smtp.exemple.fr:465).");
  }
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:") throw new Error("SMTP_URL doit commencer par smtp:// ou smtps://.");
  if (!url.hostname) throw new Error("SMTP_URL ne nomme pas de serveur.");
  const secure = url.protocol === "smtps:";
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port ? Number(url.port) : secure ? 465 : 587,
    secure,
    user: url.username ? decodeURIComponent(url.username) : null,
    password: url.password ? decodeURIComponent(url.password) : null,
  };
}

/** An address a command may carry: no space, no angle bracket, no line break that would start another command. */
export const MAIL_ADDRESS = /^[^\s<>@",;]+@[^\s<>@",;]+$/;

interface Reply {
  code: number;
  lines: string[];
}

const TIMEOUT_MS = 30_000;

/**
 * One conversation with the server: replies are read line by line, a reply of several lines
 * (`250-…` then `250 …`) coming as one. The socket may be replaced by its encrypted self after STARTTLS.
 */
class Conversation {
  private buffer = "";
  private lines: string[] = [];
  private replies: Reply[] = [];
  private waiting: { resolve(reply: Reply): void; reject(error: Error): void } | null = null;
  private failure: Error | null = null;
  private socket!: net.Socket;

  constructor(socket: net.Socket) {
    this.attach(socket);
  }

  attach(socket: net.Socket): void {
    // Anything read before the connection was encrypted is dropped: a man in the middle could have
    // slipped replies in there, to be taken for the encrypted server's.
    this.buffer = "";
    this.lines = [];
    this.replies = [];
    this.socket = socket;
    socket.setTimeout(TIMEOUT_MS);
    socket.on("data", (chunk: Buffer) => this.receive(chunk.toString("utf8")));
    socket.on("timeout", () => this.fail(new SmtpError("Le serveur SMTP ne répond plus.")));
    socket.on("error", (error) => this.fail(new SmtpError(`Connexion au serveur SMTP impossible : ${error.message}`)));
    socket.on("close", () => this.fail(new SmtpError("Le serveur SMTP a fermé la connexion.")));
  }

  /** Stops listening to the current socket, which STARTTLS hands over to TLS. */
  detach(): net.Socket {
    this.socket.removeAllListeners("data");
    this.socket.removeAllListeners("timeout");
    this.socket.removeAllListeners("error");
    this.socket.removeAllListeners("close");
    this.socket.setTimeout(0);
    return this.socket;
  }

  private receive(text: string): void {
    this.buffer += text;
    // A server that never ends its lines is not one.
    if (this.buffer.length > 64 * 1024) return this.fail(new SmtpError("Réponse du serveur SMTP illisible."));
    let end: number;
    while ((end = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, end).replace(/\r$/, "");
      this.buffer = this.buffer.slice(end + 1);
      const match = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!match) return this.fail(new SmtpError("Réponse du serveur SMTP illisible."));
      this.lines.push(match[3]!);
      if (match[2] === " ") {
        this.replies.push({ code: Number(match[1]), lines: this.lines });
        this.lines = [];
      }
    }
    this.deliver();
  }

  private deliver(): void {
    if (!this.waiting) return;
    const reply = this.replies.shift();
    if (reply) {
      const { resolve } = this.waiting;
      this.waiting = null;
      resolve(reply);
    } else if (this.failure) {
      const { reject } = this.waiting;
      this.waiting = null;
      reject(this.failure);
    }
  }

  private fail(error: Error): void {
    this.failure ??= error;
    this.deliver();
  }

  read(): Promise<Reply> {
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      this.deliver();
    });
  }

  /** Sends a command and reads its reply, which must have one of the `expected` codes. */
  async command(line: string, expected: number[], shown = line, ofMessage = false): Promise<Reply> {
    this.socket.write(`${line}\r\n`);
    return this.expect(expected, shown, ofMessage);
  }

  async expect(expected: number[], what: string, ofMessage = false): Promise<Reply> {
    const reply = await this.read();
    if (!expected.includes(reply.code)) {
      throw new SmtpError(`Le serveur SMTP a refusé ${what} : ${reply.code} ${reply.lines.join(" ")}`.trim(), reply.code, ofMessage);
    }
    return reply;
  }

  write(data: string): void {
    this.socket.write(data);
  }

  close(): void {
    this.socket.destroy();
  }
}

function connect(settings: SmtpSettings): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = settings.secure
      ? tls.connect({ host: settings.host, port: settings.port, servername: net.isIP(settings.host) ? undefined : settings.host, ca: settings.ca })
      : net.connect({ host: settings.host, port: settings.port });
    const fail = (error: Error) => reject(new SmtpError(`Connexion au serveur SMTP impossible : ${error.message}`));
    socket.once("error", fail);
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("délai dépassé")));
    socket.once(settings.secure ? "secureConnect" : "connect", () => {
      socket.off("error", fail);
      socket.setTimeout(0);
      resolve(socket);
    });
  });
}

function upgrade(socket: net.Socket, settings: SmtpSettings): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const secured = tls.connect({ socket, servername: net.isIP(settings.host) ? undefined : settings.host, ca: settings.ca });
    // A server that accepts STARTTLS and then says nothing does not hold the sending up for ever.
    secured.setTimeout(TIMEOUT_MS, () => secured.destroy(new Error("délai dépassé")));
    secured.once("error", (error) => reject(new SmtpError(`Chiffrement de la connexion SMTP impossible : ${error.message}`)));
    secured.once("secureConnect", () => {
      secured.setTimeout(0);
      resolve(secured);
    });
  });
}

/** What the server says it can do, from its reply to EHLO: `STARTTLS`, `AUTH PLAIN LOGIN`… */
function extensions(reply: Reply): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of reply.lines.slice(1)) {
    const [name = "", ...rest] = line.trim().split(/\s+/);
    found.set(name.toUpperCase(), rest.join(" ").toUpperCase());
  }
  return found;
}

/** Puts a dot before every line that starts with one: a line holding a dot alone ends the message. */
const dotStuffed = (message: string) => message.replace(/(^|\r\n)\./g, "$1..");

/**
 * Sends one message: `from` and `to` are bare addresses, `message` the whole of it, headers included,
 * with CRLF line ends. Credentials are never sent over a connection left unencrypted.
 */
export async function sendSmtp(settings: SmtpSettings, envelope: { from: string; to: string; clientName: string }, message: string): Promise<void> {
  for (const address of [envelope.from, envelope.to]) {
    if (!MAIL_ADDRESS.test(address)) throw new SmtpError(`Adresse e-mail invalide : ${address}`, 553, true);
  }
  const conversation = new Conversation(await connect(settings));
  try {
    await conversation.expect([220], "la connexion");
    const hello = `EHLO ${envelope.clientName}`;
    let features = extensions(await conversation.command(hello, [250]));
    if (!settings.secure) {
      if (features.has("STARTTLS")) {
        await conversation.command("STARTTLS", [220]);
        conversation.attach(await upgrade(conversation.detach(), settings));
        features = extensions(await conversation.command(hello, [250]));
      } else if (settings.user) {
        throw new SmtpError("Le serveur SMTP ne propose pas de connexion chiffrée : les identifiants ne lui sont pas envoyés. Utilisez smtps:// ou un autre port.");
      }
    }
    if (settings.user) {
      const methods = (features.get("AUTH") ?? "").split(" ");
      const password = settings.password ?? "";
      if (methods.includes("PLAIN")) {
        const token = Buffer.from(`\0${settings.user}\0${password}`).toString("base64");
        await conversation.command(`AUTH PLAIN ${token}`, [235], "l'identification");
      } else if (methods.includes("LOGIN")) {
        await conversation.command("AUTH LOGIN", [334], "l'identification");
        await conversation.command(Buffer.from(settings.user).toString("base64"), [334], "l'identification");
        await conversation.command(Buffer.from(password).toString("base64"), [235], "l'identification");
      } else {
        throw new SmtpError("Le serveur SMTP ne propose aucune méthode d'identification connue (PLAIN ou LOGIN).");
      }
    }
    await conversation.command(`MAIL FROM:<${envelope.from}>`, [250], "l'expéditeur");
    await conversation.command(`RCPT TO:<${envelope.to}>`, [250, 251], "le destinataire", true);
    await conversation.command("DATA", [354], "l'envoi");
    conversation.write(`${dotStuffed(message.endsWith("\r\n") ? message : `${message}\r\n`)}.\r\n`);
    await conversation.expect([250], "le message", true);
    // The message is accepted: whatever QUIT answers changes nothing.
    await conversation.command("QUIT", [221]).catch(() => undefined);
  } finally {
    conversation.close();
  }
}
