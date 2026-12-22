/**
 * How a hook script that talks to the bridge's `/agent/` route proves a reply came from Harnu
 * (T545 E4). The script sends a fresh random nonce in {@link AGENT_REPLY_NONCE_HEADER}; the bridge
 * answers in {@link AGENT_REPLY_PROOF_HEADER}, only after the request's token checked out. A reply
 * with no proof, or the wrong one, is refused: a gate denies.
 *
 * Two forms, and what each one proves:
 *
 *  - **Keyed** (Antigravity, T545 E8; a `HookSource` with `keyedReplyProof`): HMAC-SHA256 of the
 *    nonce's ASCII with the proof key (`main/hook-endpoint-file.ts`), as 64 hex characters. The key is
 *    never sent, so a program that took the port and reads a request cannot make the answer. It proves
 *    the answerer can read the key file; a program running as the same user can.
 *  - **Echo** (Copilot): the nonce, sent back. The token travels in the URL, so a program that listens
 *    on the port and reads the request can send the nonce back. This form only tells Harnu's bridge
 *    from a server that reused the port and does not try to imitate it.
 *
 * Header names are lowercase: Node writes them as given, and the script matches them exactly.
 */
export const AGENT_REPLY_NONCE_HEADER = 'x-harnu-nonce'
export const AGENT_REPLY_PROOF_HEADER = 'x-harnu-reply'

/** A nonce the bridge echoes: 32 lowercase hex characters, nothing else (no header injection). */
export const AGENT_REPLY_NONCE_RE = /^[0-9a-f]{32}$/
