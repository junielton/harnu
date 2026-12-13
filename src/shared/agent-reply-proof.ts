/**
 * How a hook script that talks to the bridge's `/agent/` route proves a reply came from Harnu
 * (T545 E4). The script sends a fresh random nonce in {@link AGENT_REPLY_NONCE_HEADER}; the bridge
 * echoes it in {@link AGENT_REPLY_PROOF_HEADER}, only after the request's token checked out. A server
 * that is not Harnu's bridge (one that took the port after Harnu quit) does not echo it, so a gate
 * that gets no proof, or the wrong one, denies.
 *
 * What it does not do: the token travels in the URL, so a process that deliberately listens on the
 * port and reads the request could echo the nonce. Such a process runs as the same user and could read
 * the endpoint file anyway; this proof is about mistakes, not a same-user attacker.
 *
 * Header names are lowercase: Node writes them as given, and the script matches them exactly.
 */
export const AGENT_REPLY_NONCE_HEADER = 'x-harnu-nonce'
export const AGENT_REPLY_PROOF_HEADER = 'x-harnu-reply'

/** A nonce the bridge echoes: 32 lowercase hex characters, nothing else (no header injection). */
export const AGENT_REPLY_NONCE_RE = /^[0-9a-f]{32}$/
