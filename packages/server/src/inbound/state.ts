/*
 * Whether this process's SMTP receiver is listening — ADR-0020. Set by boot
 * once the socket is bound, and read wherever a Reply-To is chosen: a token
 * address is only handed out while something is there to receive it.
 */
let receiving = false

export function setReceiving(value: boolean): void {
  receiving = value
}

export function isReceiving(): boolean {
  return receiving
}
