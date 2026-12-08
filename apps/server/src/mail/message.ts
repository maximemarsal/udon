import { randomBytes, randomUUID } from "node:crypto";
import { MAIL_ADDRESS } from "./smtp";

/** A message as the application writes it: one recipient, a subject, and its text in two forms. */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Sender {
  name: string | null;
  address: string;
}

/** `Udon <udon@example.com>` or `udon@example.com`, as `SMTP_FROM` gives it. */
export function parseSender(value: string): Sender {
  const match = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(value);
  const name = match ? match[1]!.replace(/^"(.*)"$/, "$1").trim() || null : null;
  const address = (match ? match[2]! : value).trim();
  if (!MAIL_ADDRESS.test(address)) throw new Error(`SMTP_FROM n'est pas une adresse valide : ${value}`);
  return { name, address };
}

const ASCII_PRINTABLE = /^[\x20-\x7e]*$/;

/**
 * A header value outside of ASCII, as RFC 2047 words of UTF-8 in base64, each short enough for its
 * line, never cutting a character in two. Lines are folded between words.
 */
function encodedWords(value: string): string {
  const words: string[] = [];
  let chunk = "";
  for (const character of value) {
    if (Buffer.byteLength(chunk + character) > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += character;
  }
  if (chunk) words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString("base64")}?=`).join("\r\n ");
}

/** Line breaks never reach a header: they would start another one. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

function headerText(value: string): string {
  const line = oneLine(value);
  return ASCII_PRINTABLE.test(line) && line.length <= 900 ? line : encodedWords(line);
}

function mailbox(name: string | null, address: string): string {
  if (!name) return address;
  const line = oneLine(name);
  const display = ASCII_PRINTABLE.test(line) ? `"${line.replace(/(["\\])/g, "\\$1")}"` : encodedWords(line);
  return `${display} <${address}>`;
}

/** Base64 in lines of 76 characters: any text passes through any server untouched. */
const base64Lines = (text: string) => (Buffer.from(text).toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");

/** RFC 5322 date: `Tue, 08 Dec 2026 21:41:56 +0000`. */
const mailDate = (date: Date) => date.toUTCString().replace(/GMT$/, "+0000");

/** The whole message, headers and both versions of the body, with CRLF line ends. */
export function buildMessage(mail: Mail, from: Sender, date = new Date()): string {
  const boundary = `udon-${randomBytes(12).toString("hex")}`;
  const domain = from.address.split("@")[1]!;
  const part = (type: string, content: string) =>
    [`--${boundary}`, `Content-Type: ${type}; charset=utf-8`, "Content-Transfer-Encoding: base64", "", base64Lines(content)].join("\r\n");
  return [
    `From: ${mailbox(from.name, from.address)}`,
    `To: ${mail.to}`,
    `Subject: ${headerText(mail.subject)}`,
    `Date: ${mailDate(date)}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    // Tells mail servers and assistants not to answer it automatically (out-of-office replies).
    "Auto-Submitted: auto-generated",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    part("text/plain", mail.text.replace(/\r?\n/g, "\r\n")),
    part("text/html", mail.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}
